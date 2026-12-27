import { join } from 'node:path';
import { mapWithConcurrency, runGitBin } from '@conduit/git/git-exec';
import { isBinary } from '../files/content-search';
import {
  buildImageDiff,
  buildImageNotice,
  IMAGE_OVER_CAP,
  MAX_IMAGE_BYTES,
  readWorkImage,
} from '../files/file-service';
import { mediaKindForPath } from '../files/media-kind';
import { type Opener, readRegular } from '../files/open-regular';
import type {
  BlameLine,
  CommitNode,
  DiffTruncation,
  FileDiffDTO,
  GitRef,
  HistoryState,
} from '../protocol';
import { isCommitId } from '../workbench/commit-token';
import { parseBlamePorcelain } from './git-blame';
import { parseLfsPointer, resolveLfsImage } from './git-lfs';
import { dotModeFor, type RefEndpoint } from './git-range';
import { dedupeAndSortCommits } from './git-search';

/**
 * Host-side git history (git-history Slice A — backend half). Mirrors `packages/workspace/source-control/git-info.ts`
 * discipline: every spawn is `execFile('git', [argArray])` (never a shell string — the
 * cwd/sha can't inject), bounded by a hard timeout, NON-throwing (errors resolve to an
 * empty result and log host-side), and gated by a process `gitAvailable` latch so a
 * git-less machine never re-spawns.
 *
 * Two halves:
 *  - PURE, I/O-free, unit-tested: `parseCommits` (git-log text → CommitNode[]) and
 *    `assignLanes` (CommitNode[] → GraphLayout, the lane-assignment algorithm).
 *  - Bounded spawns: `getHistory` (git log → parsed commits + hasMore) and
 *    `getCommitDiff` (a commit's per-file FileDiffDTO, reusing the diff-viewer shape).
 *
 * The renderer never imports this module (it pulls node:child_process); the shared TYPES
 * (`CommitNode`/`GraphLayout`) live in `packages/workspace/protocol.ts` so the renderer imports them
 * type-only without node.
 */

const DEFAULT_TIMEOUT_MS = 4000;
const MAX_BUFFER = 16 * 1024 * 1024;
/** Room for the ids of about 1.6 million commits. */
const MAX_IDS_BUFFER = 64 * 1024 * 1024;
const DEFAULT_LIMIT = 500;
// Multi-file diff bounds (spec 2026-07-07-git-host-robustness): cap the file count so a huge
// commit/comparison can't ship a multi-hundred-MB payload, run the per-file blob reads with bounded
// concurrency instead of thousands of serial spawns, and mark any single file over 2 MB oversize.
const MAX_DIFF_FILES = 1000;
const DIFF_CONCURRENCY = 8;
const MAX_FILE_BYTES = 2 * 1024 * 1024;

/** The result of a multi-file diff producer. `truncated` is set only when the file count was capped. */
interface MultiFileDiff {
  files: FileDiffDTO[];
  truncated?: DiffTruncation;
  /** A read failure, as distinct from a legitimately empty result — see
   *  docs/specs/archive/2026-08-20-commit-review-memory-bounds.md §4. */
  error?: string;
  /** For each renamed or copied file of the commit: its new path → the old one. */
  renamedFrom?: Record<string, string>;
  /**
   * For each file shown, the blob ids of its head and work sides (null for an absent side), so a
   * caller that hides content by name can also hide the same content under another name.
   */
  blobs?: Record<string, { head: string | null; work: string | null }>;
}

type ImageSide = Awaited<ReturnType<typeof readWorkImage>>;

async function readImageBlob(
  gitBin: string,
  spec: string,
  cwd: string,
  timeoutMs: number,
): Promise<ImageSide> {
  const result = await runGitBin(gitBin, ['show', spec], {
    cwd,
    timeoutMs,
    maxBuffer: MAX_IMAGE_BYTES,
  });
  if (result.truncated) return IMAGE_OVER_CAP;
  if (!result.ok) return null;
  return imageFromBlob(result.stdoutBuffer, gitBin, cwd, timeoutMs);
}

async function imageFromBlob(
  raw: Buffer,
  gitBin: string,
  cwd: string,
  timeoutMs: number,
): Promise<ImageSide> {
  const pointer = parseLfsPointer(raw);
  if (!pointer) return raw;
  if (pointer.size > MAX_IMAGE_BYTES) return IMAGE_OVER_CAP;
  const image = await resolveLfsImage(raw, { gitBin, cwd, timeoutMs, maxBytes: MAX_IMAGE_BYTES });
  return image === raw ? null : image;
}

async function historyImageDiff(
  file: ChangedFile,
  before: (path: string) => Promise<ImageSide>,
  after: (path: string) => Promise<ImageSide>,
): Promise<FileDiffDTO> {
  const added = file.status.startsWith('A');
  const deleted = file.status.startsWith('D');
  const head = added ? null : await before(file.oldPath ?? file.rel);
  const work = deleted ? null : await after(file.rel);
  const status = added ? 'added' : deleted ? 'deleted' : 'modified';
  if (head === IMAGE_OVER_CAP || work === IMAGE_OVER_CAP) {
    return buildImageNotice(file.rel, status, true);
  }
  // Git already reported which sides exist. A failed blob read cannot change that status.
  if ((!added && head === null) || (!deleted && work === null)) {
    return buildImageNotice(file.rel, status);
  }
  return buildImageDiff(file.rel, work, head);
}

function buildFileDiff(rel: string, headBuf: Buffer | null, workBuf: Buffer | null): FileDiffDTO {
  const headLen = headBuf?.length ?? 0;
  const workLen = workBuf?.length ?? 0;
  if (headLen > MAX_FILE_BYTES || workLen > MAX_FILE_BYTES) {
    return {
      path: rel,
      head: '',
      work: '',
      binary: false,
      oversize: { bytes: Math.max(headLen, workLen) },
    };
  }
  const binary = (headBuf != null && isBinary(headBuf)) || (workBuf != null && isBinary(workBuf));
  return {
    path: rel,
    head: binary || !headBuf ? '' : headBuf.toString('utf8'),
    work: binary || !workBuf ? '' : workBuf.toString('utf8'),
    binary,
  };
}

/** Record separator + field/unit separator. Both are control chars (\x1e RS, \x1f US)
 *  that never appear in commit content, so they frame a log entry unambiguously even
 *  when a body has blank lines. */
const RS = '\x1e';
const US = '\x1f';

/**
 * The `git log` pretty-format this module parses. Field order (US-separated, after a
 * leading RS per record): %H sha · %P space-separated parents · %D decorate refs ·
 * %an author name · %ae author email · %at author unix SECONDS · %s subject · %b body.
 * `--decorate=full` yields fully-qualified ref names so prefixes are unambiguous to strip.
 */
export const PRETTY_FORMAT = `format:${RS}%H${US}%P${US}%D${US}%an${US}%ae${US}%at${US}%s${US}%b`;

/** Git's well-known id for an empty tree, the base for a root commit. */
const EMPTY_TREE = {
  sha1: '4b825dc642cb6eb9a060e54bf8d69288fbee4904',
  sha256: '6ef19b41225c5369f1c104d45d8d85efa9b057b53b14b4b9b939dd74decc5321',
};
const LOG_BASE_ARGS = ['log', '--parents', '--date-order', '--decorate=full'];
/** Exact names: `own` is the branch HEAD is on. Without it, commits of other branches and their names are left out. */
const namesOf = (own: string | null) =>
  ['HEAD', ...(own ? [`refs/heads/${own}`] : [])].map((name) => `--decorate-refs=${name}`);

let gitAvailable = true;

/** Test-only: reset this module's process-level gitAvailable latch between cases. Named
 *  distinctly from git-info's equivalent so the dead-code gate's duplicate-export check
 *  doesn't conflate the two independent latches. */
export function __resetHistoryGitAvailableForTest(): void {
  gitAvailable = true;
}

interface HistoryOptions {
  /** Only what HEAD reaches, and no name except HEAD and the branch it is on. HEAD has to have a commit. */
  only?: { branch: string | null };
  metadataOnly?: boolean;
  limit?: number;
  /** Only what the list has after this sha. */
  before?: string;
  gitBin?: string;
  timeoutMs?: number;
  log?: (msg: string) => void;
}

type RunResult = { ok: true; stdout: string } | { ok: false; notFound: boolean };

function runGit(
  gitBin: string,
  args: string[],
  cwd: string,
  timeoutMs: number,
): Promise<RunResult> {
  return runGitBin(gitBin, args, { cwd, timeoutMs, maxBuffer: MAX_BUFFER }).then((r) =>
    r.ok ? { ok: true, stdout: r.stdout } : { ok: false, notFound: r.notFound },
  );
}

/** Binary-safe git spawn (raw Buffer) for blob reads, so image bytes aren't utf8-mangled. */
function runGitBuffer(
  gitBin: string,
  args: string[],
  cwd: string,
  timeoutMs: number,
): Promise<Buffer | null> {
  return runGitBin(gitBin, args, { cwd, timeoutMs, maxBuffer: MAX_BUFFER }).then((r) =>
    r.ok ? r.stdoutBuffer : null,
  );
}

/**
 * Parse one `%D` decoration string into structured refs. `--decorate=full` gives e.g.
 * `HEAD -> refs/heads/main, refs/remotes/origin/main, tag: refs/tags/v1`. We split on
 * `, `, peel a leading `HEAD -> ` (emitting a separate `head` ref), peel `tag: `, then
 * strip the `refs/heads/`/`refs/remotes/`/`refs/tags/` prefix to the human name. A bare
 * `HEAD` (detached) becomes a lone `head` ref named `HEAD`.
 */
function parseRefs(decoration: string): GitRef[] {
  const trimmed = decoration.trim();
  if (!trimmed) return [];
  const refs: GitRef[] = [];
  for (const raw of trimmed.split(',')) {
    let token = raw.trim();
    if (!token) continue;
    if (token.startsWith('HEAD -> ')) {
      refs.push({ kind: 'head', name: 'HEAD' });
      token = token.slice('HEAD -> '.length).trim();
    } else if (token === 'HEAD') {
      refs.push({ kind: 'head', name: 'HEAD' });
      continue;
    }
    if (token.startsWith('tag: ')) {
      const name = token.slice('tag: '.length).replace(/^refs\/tags\//, '');
      refs.push({ kind: 'tag', name });
    } else if (token.startsWith('refs/remotes/')) {
      refs.push({ kind: 'remote', name: token.slice('refs/remotes/'.length) });
    } else if (token.startsWith('refs/heads/')) {
      refs.push({ kind: 'branch', name: token.slice('refs/heads/'.length) });
    } else if (token.startsWith('refs/tags/')) {
      refs.push({ kind: 'tag', name: token.slice('refs/tags/'.length) });
    } else if (token) {
      // An unrecognized decoration (e.g. a non-standard ref namespace) — keep it as a
      // branch-kind label rather than dropping it so nothing silently disappears.
      refs.push({ kind: 'branch', name: token });
    }
  }
  return refs;
}

/**
 * PURE. Parse `git log` output produced with `PRETTY_FORMAT` into `CommitNode[]`. Robust
 * to a leading/trailing RS, empty bodies, and multi-line bodies (the RS/US framing makes
 * blank lines in a body harmless). Malformed records (too few fields) are skipped.
 */
export function parseCommits(stdout: string): CommitNode[] {
  const commits: CommitNode[] = [];
  // Records are RS-delimited; the format prepends an RS to every record, so the first
  // split chunk is empty. Filtering empties also tolerates a trailing newline/RS.
  for (const record of stdout.split(RS)) {
    if (!record) continue;
    const fields = record.split(US);
    if (fields.length < 8) continue;
    const [sha, parentsRaw, decoration, author, email, atRaw, subject, ...bodyParts] = fields;
    if (!sha) continue;
    const parents = parentsRaw.trim() ? parentsRaw.trim().split(/\s+/) : [];
    const date = Number.parseInt(atRaw, 10);
    // Body is the last field; rejoin any stray US splits and drop the trailing newline
    // git appends after %b so an empty body collapses to '' (then omitted below).
    const body = bodyParts.join(US).replace(/\n+$/, '');
    const node: CommitNode = {
      sha,
      parents,
      refs: parseRefs(decoration),
      author,
      date: Number.isFinite(date) ? date : 0,
      subject,
    };
    if (email) node.email = email;
    if (body) node.body = body;
    commits.push(node);
  }
  return commits;
}

/**
 * PURE lane assignment. Moved to the node-free `git-graph-render.ts` so the renderer can
 * re-run it over a client-side filtered commit subset (Slice B). Re-exported here so the
 * host call sites + the existing unit tests keep importing it from this module.
 */
export { assignLanes } from './git-graph-render';

/**
 * A `git log` spawn outcome, normalized for {@link classifyHistory}. `exec-error` is any
 * failure to reach a clean exit: git missing (ENOENT), a timeout/kill, OR a non-zero exit —
 * the last being how a not-a-git-repo cwd manifests (`git log` fatals with code 128). `exit-ok`
 * is a clean (exit 0) read, carrying the parsed commit count (an empty valid repo exits 0 with
 * no output when scoped by `--all`).
 */
export type HistoryOutcome = { kind: 'exec-error' } | { kind: 'exit-ok'; commitCount: number };

/**
 * PURE. Map a `git log` outcome to the 3-state status the renderer branches on. A clean exit
 * with zero commits is a genuinely EMPTY (but valid) repo — distinct from a spawn failure
 * (incl. not-a-repo), which is an ERROR the renderer surfaces with a retry rather than a
 * misleading "no history". Unit-tested so this classification is pinned without spawning git.
 */
export function classifyHistory(outcome: HistoryOutcome): HistoryState {
  if (outcome.kind === 'exec-error') return 'error';
  return outcome.commitCount > 0 ? 'ok' : 'empty';
}

/**
 * The ids that the history lists after `before`, at most `want` of them, or null when it doesn't
 * list `before`. Git has no such question: starting at a parent of `before` would leave out other
 * branches and the other side of a merge.
 */
async function listedAfter(
  gitBin: string,
  cwd: string,
  before: string,
  want: number,
  onlyHead: boolean,
  timeoutMs: number,
): Promise<string[] | null> {
  if (!/^[a-f0-9]{7,64}$/i.test(before)) return null;
  const id = before.toLowerCase();
  for (let count = Math.max(1024, want * 2); ; count *= 8) {
    const r = await runGitBin(
      gitBin,
      ['rev-list', '--date-order', `--max-count=${count}`, onlyHead ? 'HEAD' : '--all', '--'],
      { cwd, timeoutMs, maxBuffer: MAX_IDS_BUFFER },
    );
    if (!r.ok) return null;
    const ids = r.stdout.split('\n').filter(isCommitId);
    const at = ids.findIndex((listed) => listed.startsWith(id));
    const whole = ids.length < count;
    if (at >= 0 && (whole || ids.length - at > want)) return ids.slice(at + 1, at + 1 + want);
    if (whole) return null;
  }
}

/**
 * Bounded, non-throwing `git log` for the active repo across all refs. Returns parsed commits,
 * `hasMore` (over-fetching one row: `--max-count=limit+1`), and a 3-state `state` (see
 * {@link classifyHistory}) so the renderer distinguishes an empty repo from a transient
 * failure.
 */
export async function getHistory(
  cwd: string,
  opts: HistoryOptions = {},
): Promise<{ commits: CommitNode[]; hasMore: boolean; state: HistoryState }> {
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const gitBin = opts.gitBin ?? 'git';
  const log = opts.log ?? ((m: string) => console.error(m));
  const limit = opts.limit && opts.limit > 0 ? opts.limit : DEFAULT_LIMIT;

  if (!gitAvailable || !cwd) {
    return { commits: [], hasMore: false, state: classifyHistory({ kind: 'exec-error' }) };
  }

  const args = [
    ...(opts.before ? ['log', '--decorate=full'] : LOG_BASE_ARGS),
    ...(opts.only ? namesOf(opts.only.branch) : []),
    `--pretty=${PRETTY_FORMAT}`,
  ];
  let stdin: string | undefined;
  if (opts.before) {
    const ids = await listedAfter(gitBin, cwd, opts.before, limit + 1, !!opts.only, timeoutMs);
    if (!ids) return { commits: [], hasMore: false, state: 'error' };
    if (!ids.length) return { commits: [], hasMore: false, state: 'empty' };
    args.push('--no-walk=unsorted', '--stdin');
    stdin = `${ids.join('\n')}\n`;
  } else args.push(`--max-count=${limit + 1}`, opts.only ? 'HEAD' : '--all', '--');

  const res = await runGitBin(gitBin, args, { cwd, timeoutMs, maxBuffer: MAX_BUFFER, stdin });
  if (!res.ok) {
    if (res.notFound) {
      gitAvailable = false;
      log('[git-history] git not found on PATH — disabling history for this process');
    } else {
      const { timedOut, code, signal, stderr } = res;
      log(
        `[git-history] git log failed ${JSON.stringify({ timedOut, code, signal, stderr: stderr.slice(0, 2000) })}`,
      );
    }
    return { commits: [], hasMore: false, state: classifyHistory({ kind: 'exec-error' }) };
  }

  const parsed = parseCommits(res.stdout);
  const hasMore = parsed.length > limit;
  const commits = hasMore ? parsed.slice(0, limit) : parsed;
  return {
    commits,
    hasMore,
    state: classifyHistory({ kind: 'exit-ok', commitCount: commits.length }),
  };
}

/** The three history-search criteria, each a distinct `git log` interrogation. git ANDs
 *  multiple match filters WITHIN one invocation (`--grep` + `--author` = both must match), so
 *  OR-semantics — mirroring the client filter's "match subject OR author OR content" — require
 *  one spawn per criterion, merged. */
export type SearchCriterion = 'message' | 'author' | 'content';

/**
 * PURE. Escape a query for `git log -G<regex>` (the diff-content pickaxe). `-G` is the ONLY
 * search criterion with no `--fixed-strings` equivalent — it is always a regex — so a user's
 * literal query must have its regex metacharacters neutralized or a stray `(`/`*`/`[` would
 * error or silently mis-match. Mirrors the client filter's literal-substring intent.
 */
export function escapePickaxeRegex(query: string): string {
  return query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * PURE. Build the full `git log` arg array for ONE search criterion over `query`. INJECTION
 * GUARD: the user's text is always GLUED to its flag (`--grep=<q>`, `--author=<q>`, `-G<q>`) so
 * a query starting with `-` is an option VALUE, never a parsed flag (`--grep=-x` and `-G-x` are
 * single args git reads as the value `-x`, not a flag). message/author use `--fixed-strings` for
 * literal substring match (mirroring the client filter); content uses `-G` over an escaped
 * literal. Every form is `--regexp-ignore-case`. Same base log flags/pretty as {@link getHistory}
 * so the output parses with the shared `parseCommits`.
 */
export function buildSearchArgs(
  criterion: SearchCriterion,
  query: string,
  limit: number,
  only?: HistoryOptions['only'],
): string[] {
  const base = [
    ...LOG_BASE_ARGS,
    ...(only ? ['HEAD', ...namesOf(only.branch)] : ['--all']),
    `--max-count=${limit + 1}`,
    `--pretty=${PRETTY_FORMAT}`,
    '--regexp-ignore-case',
  ];
  switch (criterion) {
    case 'message':
      return [...base, '--fixed-strings', `--grep=${query}`];
    case 'author':
      return [...base, '--fixed-strings', `--author=${query}`];
    case 'content':
      return [...base, `-G${escapePickaxeRegex(query)}`];
  }
}

/**
 * Bounded, non-throwing HOST-side history search across ALL refs and the FULL history — not just
 * the loaded page — so a match from OLD history surfaces directly instead of only once "Load
 * more" pages down to it. OR-merges three `git log` interrogations (message `--grep`, author
 * `--author`, diff-content `-G`; see {@link buildSearchArgs} for why they're separate spawns),
 * deduped + date-sorted by {@link dedupeAndSortCommits}. Same 3-state `state` +`gitAvailable`
 * latch discipline as {@link getHistory}: git-missing (ENOENT) latches off and yields `error`;
 * a blank query yields an empty result (the caller falls back to the normal paged view).
 */
export async function searchHistory(
  cwd: string,
  query: string,
  opts: HistoryOptions = {},
): Promise<{ commits: CommitNode[]; hasMore: boolean; state: HistoryState }> {
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const gitBin = opts.gitBin ?? 'git';
  const log = opts.log ?? ((m: string) => console.error(m));
  const limit = opts.limit && opts.limit > 0 ? opts.limit : DEFAULT_LIMIT;
  const q = query.trim();

  if (!gitAvailable || !cwd) {
    return { commits: [], hasMore: false, state: classifyHistory({ kind: 'exec-error' }) };
  }
  if (!q) {
    return {
      commits: [],
      hasMore: false,
      state: classifyHistory({ kind: 'exit-ok', commitCount: 0 }),
    };
  }

  const criteria: SearchCriterion[] = opts.metadataOnly
    ? ['message', 'author']
    : ['message', 'author', 'content'];
  const results = await Promise.all(
    criteria.map((cr) => runGit(gitBin, buildSearchArgs(cr, q, limit, opts.only), cwd, timeoutMs)),
  );

  // ENOENT on any run means git is gone (same binary for all) — latch off so we stop re-spawning.
  if (results.some((r) => !r.ok && r.notFound)) {
    gitAvailable = false;
    log('[git-history] git not found on PATH — disabling history for this process');
    return { commits: [], hasMore: false, state: classifyHistory({ kind: 'exec-error' }) };
  }
  const oks = results.filter((r): r is { ok: true; stdout: string } => r.ok);
  // Every run failed (e.g. not-a-repo → exit 128, or all timed out) → the retry state. A PARTIAL
  // success still surfaces its matches rather than blanking the whole search.
  if (oks.length === 0) {
    return { commits: [], hasMore: false, state: classifyHistory({ kind: 'exec-error' }) };
  }

  const merged = dedupeAndSortCommits(oks.flatMap((r) => parseCommits(r.stdout)));
  const hasMore = merged.length > limit;
  const commits = hasMore ? merged.slice(0, limit) : merged;
  return {
    commits,
    hasMore,
    state: classifyHistory({ kind: 'exit-ok', commitCount: commits.length }),
  };
}

/** A changed path in a commit, from `git diff-tree --name-status`. */
interface ChangedFile {
  status: string;
  /** New path in the worktree (for media-kind detection + the DTO `path`). */
  rel: string;
  /** For an R (rename) / C (copy) entry: the pre-rename path. The head/base side must be
   *  read from HERE, not `rel`, or the diff reads as a 100% add (the new path is absent at
   *  base → empty head). Undefined for A/M/D. */
  oldPath?: string;
}

/** The changed files a view shows: capped, and none under a path, or from one, it may not read. */
function shownFiles<File extends ChangedFile>(
  changed: readonly File[],
  maxFiles: number,
  allowed: ((relative: string) => boolean) | undefined,
): File[] {
  return changed
    .slice(0, maxFiles)
    .filter((f) => !allowed || (allowed(f.rel) && (!f.oldPath || allowed(f.oldPath))));
}

/** Parse `git diff-tree -r --name-status -z` NUL-delimited output into changed files.
 *  -z emits `STATUS\0PATH\0` for adds/mods/dels and `R100\0OLD\0NEW\0` for renames. */
export function parseNameStatusZ(stdout: string): ChangedFile[] {
  const parts = stdout.split('\0').filter((p) => p.length > 0);
  const files: ChangedFile[] = [];
  let i = 0;
  while (i < parts.length) {
    const status = parts[i++];
    if (status.startsWith('R') || status.startsWith('C')) {
      const oldPath = parts[i++];
      const newPath = parts[i++];
      if (newPath) files.push({ status, rel: newPath, oldPath });
    } else {
      const p = parts[i++];
      if (p) files.push({ status, rel: p });
    }
  }
  return files;
}

/** A changed file from `git diff-tree --raw -z`, with the blob id of each side. */
export interface RawChangedFile extends ChangedFile {
  headBlob: string | null;
  workBlob: string | null;
}

const ZERO_OID = /^0+$/;

/** Parse `git diff-tree -M -r --raw -z`: `:mode mode old new STATUS\0path\0`, two paths for R/C. */
export function parseRawZ(stdout: string): RawChangedFile[] {
  const parts = stdout.split('\0').filter((p) => p.length > 0);
  const files: RawChangedFile[] = [];
  let i = 0;
  while (i < parts.length) {
    const meta = /^:\d+ \d+ ([0-9a-f]+) ([0-9a-f]+) (\S+)$/.exec(parts[i++]);
    if (!meta) continue;
    const [, oldId, newId, status] = meta;
    const headBlob = ZERO_OID.test(oldId) ? null : oldId;
    const workBlob = ZERO_OID.test(newId) ? null : newId;
    if (status.startsWith('R') || status.startsWith('C')) {
      const oldPath = parts[i++];
      const newPath = parts[i++];
      if (newPath) files.push({ status, rel: newPath, oldPath, headBlob, workBlob });
    } else {
      const p = parts[i++];
      if (p) files.push({ status, rel: p, headBlob, workBlob });
    }
  }
  return files;
}

/** Parse `git diff-tree -M --numstat -z` into per-file line counts, keyed by the file's
 *  CURRENT path so it joins against {@link parseNameStatusZ}'s `rel`. -z emits
 *  `ADDED\tREMOVED\tPATH\0` for plain entries and `ADDED\tREMOVED\t\0OLD\0NEW\0` for a
 *  rename. Binary sides report `-` counts and are skipped — absent counts, not zero
 *  counts. See docs/specs/archive/2026-08-20-commit-review-memory-bounds.md §3. */
export function parseNumstatZ(stdout: string): Map<string, { added: number; removed: number }> {
  const counts = new Map<string, { added: number; removed: number }>();
  const parts = stdout.split('\0');
  let i = 0;
  while (i < parts.length) {
    const matched = /^(\d+|-)\t(\d+|-)\t(.*)$/.exec(parts[i++]);
    if (!matched) continue;
    const [, addRaw, delRaw, inlinePath] = matched;
    let rel = inlinePath;
    if (rel === '') {
      i++; // old path
      rel = parts[i++] ?? '';
    }
    if (!rel || addRaw === '-' || delRaw === '-') continue;
    counts.set(rel, { added: Number(addRaw), removed: Number(delRaw) });
  }
  return counts;
}

interface CommitDiffOptions {
  submodules?: boolean;
  allowPath?: (relative: string) => boolean;
  /** Opens a working file for its text. The check by `allowPath` is older by a Git process or more. */
  open?: Opener;
  gitBin?: string;
  timeoutMs?: number;
  log?: (msg: string) => void;
  /** File-count cap (default {@link MAX_DIFF_FILES}); tests override it small. */
  maxFiles?: number;
}

// Size first so a single huge file cannot fill the pipe and hide the rest.
// Request only permitted object ids. Paths may contain newlines and are never batch input.
async function* commitBatches(
  files: RawChangedFile[],
  gitBin: string,
  cwd: string,
  timeoutMs: number,
) {
  const ids = [
    ...new Set(files.flatMap((f) => [f.headBlob, f.workBlob]).filter((id): id is string => !!id)),
  ];
  const sizes = new Map<string, number>();
  if (ids.length) {
    const check = await runGitBin(gitBin, ['cat-file', '--batch-check'], {
      cwd,
      timeoutMs,
      stdin: `${ids.join('\n')}\n`,
    });
    if (!check.ok) throw Error('Cannot read blob sizes');
    const lines = check.stdout.split('\n');
    for (const [i, id] of ids.entries()) {
      const line = lines[i];
      const size = Number(line?.split(' ')[2]);
      if (Number.isSafeInteger(size) && size >= 0 && line === `${id} blob ${size}`)
        sizes.set(id, size);
    }
  }
  // Keep both sides of a file together. Release each batch's buffers as soon
  // as its viewer data has been built, including binary files with no text.
  const budget = 2 * (MAX_IMAGE_BYTES + 128);
  let batch: RawChangedFile[] = [];
  let wanted = new Set<string>();
  let bytes = 0;
  async function load() {
    const blobs = new Map<string, Buffer>();
    if (wanted.size) {
      const result = await runGitBin(gitBin, ['cat-file', '--batch'], {
        cwd,
        timeoutMs,
        maxBuffer: budget,
        stdin: `${[...wanted].join('\n')}\n`,
      });
      if (!result.ok) throw Error('Cannot read blobs');
      const data = result.stdoutBuffer;
      let offset = 0;
      for (const id of wanted) {
        const end = data.indexOf(10, offset);
        if (end === -1) throw Error('Incomplete batch');
        const header = data.toString('ascii', offset, end);
        offset = end + 1;
        if (header === `${id} missing`) continue;
        const size = sizes.get(id);
        if (size === undefined || header !== `${id} blob ${size}` || data[offset + size] !== 10)
          throw Error('Unexpected batch record');
        blobs.set(id, data.subarray(offset, offset + size));
        offset += size + 1;
      }
    }
    return { batch, blobs, sizes };
  }
  for (const file of files) {
    const limit = mediaKindForPath(file.rel) === 'image' ? MAX_IMAGE_BYTES : MAX_FILE_BYTES;
    const eligible = [file.headBlob, file.workBlob].filter(
      (id): id is string => !!id && (sizes.get(id) ?? Infinity) <= limit,
    );
    const length = eligible.reduce((total, id) => total + (sizes.get(id) ?? 0) + 128, 0);
    if (bytes + length > budget) {
      yield await load();
      batch = [];
      wanted = new Set();
      bytes = 0;
    }
    batch.push(file);
    for (const id of eligible) wanted.add(id);
    bytes += length;
  }
  if (batch.length) yield await load();
}

/**
 * Produce the per-file diff for a commit, reusing the diff-viewer's `FileDiffDTO` shape
 * (the same producer the Changes tab uses — `readDiff`/`buildImageDiff` in
 * packages/workspace/files/file-service.ts). `head` is the FIRST-PARENT blob, `work` is the commit's blob (so
 * the viewer's head→work framing reads "before → after this commit"). Semantics:
 *  - normal commit: diff `<sha>^` → `<sha>` (against first parent).
 *  - merge commit (≥2 parents): diff against the FIRST parent (caller labels it).
 *  - root commit (no parent): the empty tree is the base, so every file is an add.
 * Bounded + non-throwing: any failure yields `[]`.
 */
export async function getCommitDiff(
  cwd: string,
  sha: string,
  opts: CommitDiffOptions = {},
): Promise<MultiFileDiff> {
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const gitBin = opts.gitBin ?? 'git';
  const log = opts.log ?? ((m: string) => console.error(m));
  const maxFiles = opts.maxFiles ?? MAX_DIFF_FILES;

  if (!gitAvailable || !cwd || !sha || !/^[a-f0-9]{7,64}$/i.test(sha)) return { files: [] };

  // Resolve parents via `<sha>^@` (lists all parent shas; empty for a root commit). Not
  // `--verify` — that rejects the multi-revision `^@` form. Keep only whole ids so a
  // bad sha (which echoes the literal `<sha>^@`) yields no parents → empty-tree base.
  const parentRes = await runGit(gitBin, ['rev-parse', `${sha}^@`], cwd, timeoutMs);
  if (!parentRes.ok && parentRes.notFound) {
    gitAvailable = false;
    log('[git-history] git not found on PATH — disabling history for this process');
    return { files: [], error: 'git not found' };
  }
  const parents = parentRes.ok
    ? parentRes.stdout
        .split('\n')
        .map((l) => l.trim())
        .filter(isCommitId)
    : [];
  let base = parents[0];
  if (!base) {
    const format = await runGit(gitBin, ['rev-parse', '--show-object-format'], cwd, timeoutMs);
    base = format.ok && format.stdout.trim() === 'sha256' ? EMPTY_TREE.sha256 : EMPTY_TREE.sha1;
  }

  const nameStatus = await runGit(
    gitBin,
    [
      'diff-tree',
      ...(opts.submodules === false ? ['--ignore-submodules=all'] : []),
      '-M',
      '-r',
      '--no-commit-id',
      '--raw',
      '--no-abbrev',
      '-z',
      base,
      sha,
      '--',
    ],
    cwd,
    timeoutMs,
  );
  if (!nameStatus.ok) return { files: [], error: 'git diff-tree failed or timed out' };
  const changed = parseRawZ(nameStatus.stdout);

  // Badge counts from git, so the renderer never has to diff every file in the commit just
  // to show `+N −N` — see docs/specs/archive/2026-08-20-commit-review-memory-bounds.md §3.
  const numstat = await runGit(
    gitBin,
    [
      'diff-tree',
      ...(opts.submodules === false ? ['--ignore-submodules=all'] : []),
      '-M',
      '-r',
      '--no-commit-id',
      '--numstat',
      '-z',
      base,
      sha,
      '--',
    ],
    cwd,
    timeoutMs,
  );
  const counts = numstat.ok
    ? parseNumstatZ(numstat.stdout)
    : new Map<string, { added: number; removed: number }>();

  const capped = shownFiles(changed, maxFiles, opts.allowPath);
  const files: FileDiffDTO[] = [];
  try {
    for await (const { batch, blobs, sizes } of commitBatches(capped, gitBin, cwd, timeoutMs)) {
      const size = (id: string | null) => (id ? (sizes.get(id) ?? 0) : 0);
      const raw = (id: string | null) => (id ? (blobs.get(id) ?? null) : null);
      const image = async (id: string | null): Promise<ImageSide> => {
        if (size(id) > MAX_IMAGE_BYTES) return IMAGE_OVER_CAP;
        const value = raw(id);
        return value && imageFromBlob(value, gitBin, cwd, timeoutMs);
      };
      files.push(
        ...(await mapWithConcurrency(batch, DIFF_CONCURRENCY, async (file) => {
          const bytes = Math.max(size(file.headBlob), size(file.workBlob));
          let dto: FileDiffDTO;
          if (mediaKindForPath(file.rel) === 'image') {
            dto = await historyImageDiff(
              file,
              () => image(file.headBlob),
              () => image(file.workBlob),
            );
          } else if (bytes > MAX_FILE_BYTES) {
            dto = { path: file.rel, head: '', work: '', binary: false, oversize: { bytes } };
          } else dto = buildFileDiff(file.rel, raw(file.headBlob), raw(file.workBlob));
          const c = counts.get(file.rel);
          return c ? { ...dto, counts: c } : dto;
        })),
      );
    }
  } catch {
    return { files: [], error: 'git cat-file failed or timed out' };
  }
  return diffResult(changed, capped, files);
}

function diffResult(
  changed: RawChangedFile[],
  capped: RawChangedFile[],
  files: FileDiffDTO[],
): MultiFileDiff {
  // The head side of a rename is read from its old path, so that path is part of what the commit
  // shows; a caller that filters by name needs it, and FileDiffDTO has no field for it.
  const renamedFrom = Object.fromEntries(
    changed.flatMap((f) => (f.oldPath === undefined ? [] : [[f.rel, f.oldPath] as const])),
  );
  const blobs = Object.fromEntries(
    capped.map((f) => [f.rel, { head: f.headBlob, work: f.workBlob }] as const),
  );
  return changed.length > capped.length
    ? { files, truncated: { shown: capped.length, total: changed.length }, renamedFrom, blobs }
    : { files, renamedFrom, blobs };
}

interface BlameOptions {
  gitBin?: string;
  timeoutMs?: number;
  log?: (msg: string) => void;
}

/**
 * Bounded, non-throwing `git blame --porcelain` for one tracked file (git-blame). `relPath` is
 * relative to `cwd` and passed after `--` so an option-like name can't be misread; the caller
 * (apps/desktop/main/main.ts) has already asserted it is inside the repo root + tracked. Any failure
 * (untracked/binary/new file, timeout, not-a-repo) resolves to `[]` — the UI treats an empty
 * result as a no-op. Mirrors {@link getHistory}'s spawn discipline + `gitAvailable` latch.
 */
export async function getBlame(
  cwd: string,
  relPath: string,
  opts: BlameOptions = {},
): Promise<BlameLine[]> {
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const gitBin = opts.gitBin ?? 'git';
  const log = opts.log ?? ((m: string) => console.error(m));
  if (!gitAvailable || !cwd || !relPath) return [];

  const res = await runGit(gitBin, ['blame', '--porcelain', '--', relPath], cwd, timeoutMs);
  if (!res.ok) {
    if (res.notFound) {
      gitAvailable = false;
      log('[git-history] git not found on PATH — disabling history for this process');
    }
    return [];
  }
  return parseBlamePorcelain(res.stdout);
}

/** A committish endpoint's git rev string (branch/remote/tag ref or sha). Working tree has none.
 *  git resolves a remote ref ("origin/main") or a tag as a committish for merge-base/diff/show. */
function refStr(ep: RefEndpoint): string {
  return ep.kind === 'branch' || ep.kind === 'tag' ? ep.ref : ep.kind === 'commit' ? ep.sha : '';
}

/**
 * Per-file diff for a comparison between two refs (spec 2026-06-29-review-changes-polish item 4).
 * Mirrors {@link getCommitDiff}'s FileDiffDTO production; the only new wrinkle is the two-dot
 * "ref ↔ working tree" mode, whose `work` side is read from disk rather than `git show`.
 *
 * Modes (see pure `dotModeFor`): both committish → three-dot `A...B` (diff merge-base→B; falls
 * back to two-dot `A..B` when there is no common ancestor, Decision D5); committish base +
 * working head → `git diff <base>` (tracked working-tree changes; untracked excluded, D8).
 * Caller (apps/desktop/main/main.ts) validates both endpoints against the host's own ref set first — the
 * renderer's strings never reach git unchecked.
 */
export async function getRangeDiff(
  cwd: string,
  base: RefEndpoint,
  head: RefEndpoint,
  opts: CommitDiffOptions = {},
): Promise<MultiFileDiff> {
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const gitBin = opts.gitBin ?? 'git';
  const maxFiles = opts.maxFiles ?? MAX_DIFF_FILES;
  const mode = dotModeFor(base, head);
  if (!gitAvailable || !cwd || mode === 'working') return { files: [] };

  const baseRef = refStr(base);
  if ([baseRef, refStr(head)].some((ref) => ref.startsWith('-') || ref.includes('\0')))
    return { files: [], error: 'Invalid ref' };
  let baseRev = baseRef;
  let nameStatus: Awaited<ReturnType<typeof runGit>>;

  if (mode === 'three') {
    const headRev = refStr(head);
    const mb = await runGit(gitBin, ['merge-base', baseRef, headRev], cwd, timeoutMs);
    // No common ancestor (unrelated histories) → fall back to a direct two-dot diff (D5).
    baseRev = mb.ok && isCommitId(mb.stdout.trim()) ? mb.stdout.trim() : baseRef;
    nameStatus = await runGit(
      gitBin,
      [
        'diff',
        ...(opts.submodules === false ? ['--ignore-submodules=all'] : []),
        '--raw',
        '--no-abbrev',
        '-M',
        '-z',
        baseRev,
        headRev,
        '--',
      ],
      cwd,
      timeoutMs,
    );
  } else {
    // mode === 'two': committish base ↔ working tree.
    nameStatus = await runGit(
      gitBin,
      [
        'diff',
        ...(opts.submodules === false ? ['--ignore-submodules=all'] : []),
        '--raw',
        '--no-abbrev',
        '-M',
        '-z',
        baseRev,
        '--',
      ],
      cwd,
      timeoutMs,
    );
  }
  if (!nameStatus.ok) return { files: [] };
  const changed = parseRawZ(nameStatus.stdout);

  const showBlob = (rev: string, rel: string) =>
    runGitBuffer(gitBin, ['show', `${rev}:${rel}`], cwd, timeoutMs);
  // Working-tree read (two-dot mode). Stat first: a file over the cap returns its size, NOT its
  // bytes, so buildFileDiff can flag oversize without ever buffering a giant file.
  const readWork = async (rel: string): Promise<{ buf: Buffer | null; oversizeBytes?: number }> => {
    try {
      const data = await readRegular(join(cwd, rel), MAX_FILE_BYTES, opts.open);
      return typeof data === 'number' ? { buf: null, oversizeBytes: data } : { buf: data };
    } catch {
      return { buf: null };
    }
  };

  const capped = shownFiles(changed, maxFiles, opts.allowPath);
  const files = await mapWithConcurrency(capped, DIFF_CONCURRENCY, async (file) => {
    if (mediaKindForPath(file.rel) === 'image') {
      return historyImageDiff(
        file,
        (rel) => readImageBlob(gitBin, `${baseRev}:${rel}`, cwd, timeoutMs),
        (rel) =>
          mode === 'two'
            ? readWorkImage(join(cwd, rel), opts.open)
            : readImageBlob(gitBin, `${refStr(head)}:${rel}`, cwd, timeoutMs),
      );
    }
    const isDeleted = file.status.startsWith('D');
    const isAdded = file.status.startsWith('A');
    const headBuf = isAdded ? null : await showBlob(baseRev, file.oldPath ?? file.rel);
    if (!isDeleted && mode === 'two') {
      const { buf, oversizeBytes } = await readWork(file.rel);
      if (oversizeBytes != null) {
        return {
          path: file.rel,
          head: '',
          work: '',
          binary: false,
          oversize: { bytes: oversizeBytes },
        };
      }
      return buildFileDiff(file.rel, headBuf, buf);
    }
    const workBuf = isDeleted ? null : await showBlob(refStr(head), file.rel);
    return buildFileDiff(file.rel, headBuf, workBuf);
  });
  return diffResult(changed, capped, files);
}
