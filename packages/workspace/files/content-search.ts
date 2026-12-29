/**
 * Pure project-wide find-in-files core (L5). NODE-FREE on purpose: it's imported by
 * BOTH the Electron host (real fs, see apps/desktop/main/workbench/content-search-fs.ts) AND the browser-targeted
 * renderer (the preview mock searches an in-memory tree), so it must NOT statically import
 * `node:fs`/`node:path`. The caller injects the filesystem via {@link ContentSearchDeps}.
 *
 * This module is also the single source of truth for the ignored-directory set and the
 * binary-file sniff: packages/workspace/files/file-search.ts and packages/workspace/files/file-service.ts re-import them from here
 * (so there's one IGNORED set, not three drifting copies).
 *
 * Three matcher modes (literal, whole-word, regex) all honour a case toggle. Caps + a
 * wall-clock budget + a per-line step budget protect against catastrophic regex
 * backtracking and runaway walks: on exhaustion the search returns PARTIAL results
 * flagged `truncated`. An invalid user regex returns a structured `{ error }` (never
 * throws), surfaced inline in the UI.
 */

import { isOnItsWay } from './on-its-way';

/** Directory names never descended into during a content/file walk. */
export const IGNORED: ReadonlySet<string> = new Set([
  'node_modules',
  '.git',
  'out',
  'dist',
  '.cache',
  '.next',
  'build',
  '.cursor',
  '.vscode-test',
  '.playwright',
  '.playwright-cli',
  '.playwright-mcp',
]);

/** A byte buffer the matcher reads bytes/utf8 from (Node Buffer or Uint8Array-like). */
export interface BufferLike {
  length: number;
  [i: number]: number;
  toString(encoding: 'utf8'): string;
}

/** True if `buf`'s first bytes contain a NUL — treated as a binary file (skip). */
export function isBinary(buf: { length: number; [i: number]: number }): boolean {
  const n = Math.min(buf.length, 8000);
  for (let i = 0; i < n; i++) if (buf[i] === 0) return true;
  return false;
}

/** A directory entry; the minimal shape the walker consumes (fs.Dirent-compatible). */
export interface Dirent {
  name: string;
  isDirectory(): boolean;
  isFile(): boolean;
}

export interface ContentSearchDeps {
  readdir: (p: string) => Dirent[];
  /** Reads a file as a byte buffer (so the binary sniff sees raw bytes). */
  readFile: (p: string) => BufferLike;
  /** Clock for the time budget (host/preview pass Date.now; tests inject). */
  now: () => number;
}

export interface ContentSearchCaps {
  /** Per-file match budget; hitting it truncates that file. */
  perFileCap: number;
  /** Total match budget across all files; hitting it truncates the whole search. */
  totalCap: number;
  /** Wall-clock budget (ms); on exhaustion the walk stops with partial results. */
  timeBudgetMs: number;
  /** Match budget of the listed files that share a `place`. */
  placeCap?: number;
}

const DEFAULT_CAPS: ContentSearchCaps = {
  perFileCap: 200,
  totalCap: 2000,
  timeBudgetMs: 2000,
};

/** Files larger than this are skipped (bytes). */
const MAX_FILE_BYTES = 1024 * 1024;
/** A matched line is trimmed for display and capped at this many chars. */
const MAX_LINE_TEXT = 300;
/**
 * Catastrophic-backtracking guard: the maximum number of `RegExp.exec` calls per line.
 * A pathological pattern (e.g. nested quantifiers) can hang a single `exec`, but a line
 * is bounded, and a sane pattern needs at most (line length) execs. This caps the COUNT
 * of advancing execs so a degenerate matcher can't spin a single line forever.
 */
const MAX_EXEC_PER_LINE = 10_000;
/**
 * One `exec` can compare the whole term at every character and can't be interrupted, so a long term is looked for in
 * the start of a very long line only: at least this much of it, and more for a shorter term. A regular expression
 * runs in a worker that can be ended, and is not cut.
 */
const LONG_LINE = 64 * 1024;
const LINE_WORK = 64 * 1024 * 1024;
// A query over several lines reads a whole file as one, and is often a long selection to be found anywhere in it.
const SPANNING_WORK = 8 * LINE_WORK;

export interface SearchQuery {
  text: string;
  matchCase?: boolean;
  wholeWord?: boolean;
  regex?: boolean;
  /** Comma-separated globs (project-relative). Empty = include everything. */
  include?: string;
  /** Comma-separated globs (project-relative). Empty = exclude nothing. */
  exclude?: string;
  /** Characters of each line to keep around its match, with where the match is in them. */
  around?: number;
  /** Only lines that match: a file whose name alone does is left out. */
  linesOnly?: boolean;
}

export interface SearchMatch {
  /** 1-based line number. */
  line: number;
  /** 1-based column of the match start in the original (CR-stripped) line. */
  column: number;
  /** The matched line, trimmed and capped at {@link MAX_LINE_TEXT}. */
  lineText: string;
  /** Where the match is in `lineText`, when the query asked for the text `around` it. */
  at?: [number, number];
}

export interface SearchFileResult {
  rel: string;
  abs: string;
  matches: SearchMatch[];
  /** True when the query matched the file's relative path (a file or folder NAME),
   * not just its contents. A name-only hit has an empty `matches` array. The renderer
   * highlights the match in the header (re-running the matcher over the path) and
   * counts it as a result. */
  nameMatch?: boolean;
}

/** What cut a search short: the wall-clock budget, or a match cap. */
export type TruncatedBy = 'time' | 'limit';

export interface ContentSearchResponse {
  files: SearchFileResult[];
  /** True when a cap/budget cut the search short (results are partial). */
  truncated: boolean;
  /** Set with `truncated` by the host's async search; the preview's sync search leaves it out. */
  truncatedBy?: TruncatedBy;
  /** Set (with no files) when the user's regex was invalid. */
  error?: string;
}

const isWordChar = (ch: string | undefined): boolean => ch !== undefined && /[A-Za-z0-9_]/.test(ch);

/** Escape a literal string for safe embedding in a RegExp. */
export function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Translate a single glob (`*` = any run incl. `/`, `?` = one char) into an anchored
 * RegExp matched against a forward-slash, project-relative path. All other regex
 * metacharacters are escaped so a glob can never inject a pattern.
 */
export function globToRegExp(glob: string): RegExp {
  let out = '';
  for (const ch of glob.trim()) {
    if (ch === '*') out += '.*';
    else if (ch === '?') out += '.';
    else out += escapeRegExp(ch);
  }
  return new RegExp(`^${out}$`);
}

/** Parse comma-separated globs into RegExps (blank entries dropped). */
export function parseGlobs(spec: string | undefined): RegExp[] {
  if (!spec) return [];
  return spec
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .map(globToRegExp);
}

/** Does `rel` pass the include/exclude filter? Include empty = include all. */
export function pathPasses(rel: string, includes: RegExp[], excludes: RegExp[]): boolean {
  if (excludes.some((re) => re.test(rel))) return false;
  if (includes.length > 0 && !includes.some((re) => re.test(rel))) return false;
  return true;
}

/** All match starts (0-based offset) + length in `line` — a single line, or the whole file
 * body when the query spans lines (see {@link scanText}); empty when no match. */
export type LineMatcher = ((line: string) => { col: number; len: number }[]) & {
  /** Characters of a line that are looked at; left out, all of it. */
  reaches?: number;
};

/**
 * Build a per-line matcher for the query, or return a structured error for an invalid
 * regex. Literal/whole-word build an internal global RegExp from the escaped text; regex
 * mode compiles the user pattern (only the case toggle maps to the `i` flag).
 */
export function buildMatcher(
  q: SearchQuery,
): { match: LineMatcher; multiline: boolean } | { error: string } {
  const flags = q.matchCase ? 'g' : 'gi';
  // The scanner normalises CRLF away before matching, so text copied out of a CRLF file
  // (a selection seeded into the box) would never match unless the query is normalised too.
  const text = q.text.replace(/\r\n/g, '\n');
  let source: string;
  if (q.regex) {
    source = text;
  } else if (q.wholeWord) {
    source = `\\b${escapeRegExp(text)}\\b`;
  } else {
    source = escapeRegExp(text);
  }
  let re: RegExp;
  try {
    re = new RegExp(source, flags);
  } catch (e) {
    return { error: e instanceof Error ? e.message : 'Invalid regular expression.' };
  }
  // `\b` is unreliable for non-ASCII identifiers; for whole-word literal mode we also
  // enforce ASCII word boundaries explicitly so e.g. "cat" doesn't match "category".
  const enforceAsciiBoundary = q.wholeWord && !q.regex;
  const multiline = text.includes('\n');
  const work = multiline ? SPANNING_WORK : LINE_WORK;
  const searched = q.regex ? Infinity : Math.max(LONG_LINE, Math.floor(work / text.length));
  const match: LineMatcher = (line) => {
    const start = line.length > searched ? line.slice(0, searched) : line;
    const hits: { col: number; len: number }[] = [];
    re.lastIndex = 0;
    let execs = 0;
    let m: RegExpExecArray | null = re.exec(start);
    while (m !== null && execs < MAX_EXEC_PER_LINE) {
      execs++;
      const len = m[0].length;
      const ok =
        !enforceAsciiBoundary ||
        (!isWordChar(line[m.index - 1]) && !isWordChar(line[m.index + len]));
      if (ok) hits.push({ col: m.index, len });
      // Guard against a zero-width match looping forever: always advance ≥1 char.
      re.lastIndex = m.index + (len > 0 ? len : 1);
      m = re.exec(start);
    }
    return hits;
  };
  match.reaches = searched;
  return { match, multiline };
}

/** Trim a line for display and cap its length. */
function clip(line: string): string {
  const t = line.trim();
  return t.length > MAX_LINE_TEXT ? `${t.slice(0, MAX_LINE_TEXT)}…` : t;
}

/** At most `max` characters of `line` with its match in the middle, and where the match is in them. */
export function excerpt(
  line: string,
  col: number,
  len: number,
  max: number,
): { text: string; at: [number, number] } {
  const before = Math.floor(Math.max(0, max - len) / 2);
  const start = Math.max(0, Math.min(col - before, line.length - max));
  const text = line.slice(start, start + max);
  const inside = (at: number) => Math.max(0, Math.min(at - start, text.length));
  return { text, at: [inside(col), inside(col + len)] };
}

/** What a match in `raw` shows. The line is trimmed once, however many matches it has. */
function shownOf(raw: string, around: number | undefined) {
  if (around === undefined) {
    const whole = { lineText: clip(raw) };
    return (): Omit<SearchMatch, 'line' | 'column'> => whole;
  }
  const shown = raw.trim();
  const lead = raw.length - raw.trimStart().length;
  return (col: number, len: number): Omit<SearchMatch, 'line' | 'column'> => {
    const { text, at } = excerpt(shown, Math.max(0, col - lead), len, around);
    return { lineText: text, at };
  };
}

/**
 * Scan a whole body in one pass so a query containing a newline can match across line
 * boundaries — the per-line scan below cannot match such a query at all, by construction.
 * Line/column/lineText are derived from the match's START offset so a spanning hit reports
 * exactly what a single-line hit does.
 */
function scanSpanning(
  text: string,
  match: LineMatcher,
  totalSoFar: number,
  caps: Pick<ContentSearchCaps, 'perFileCap' | 'totalCap'>,
  around?: number,
): { matches: SearchMatch[]; fileTruncated: boolean; totalAfter: number; lineCut?: true } {
  const matches: SearchMatch[] = [];
  let total = totalSoFar;
  let fileTruncated = false;
  // CR is stripped per line on the single-line path; do it up front here so a CRLF file
  // matches an LF query. Column/line math is unaffected: a CR only ever ends a line.
  const body = text.replace(/\r\n/g, '\n');
  const lineCut = match.reaches !== undefined && body.length > match.reaches ? true : undefined;
  const hits = match(body);
  if (hits.length === 0) return { matches, fileTruncated, totalAfter: total, lineCut };

  const lines = body.split('\n');
  let lineIdx = 0;
  let lineStart = 0;
  for (const h of hits) {
    while (lineIdx < lines.length - 1 && lineStart + lines[lineIdx].length < h.col) {
      lineStart += lines[lineIdx].length + 1;
      lineIdx++;
    }
    matches.push({
      line: lineIdx + 1,
      column: h.col - lineStart + 1,
      // At most one match of such a query starts on a line: each takes a line break with it.
      ...shownOf(lines[lineIdx], around)(h.col - lineStart, h.len),
    });
    total++;
    if (matches.length >= caps.perFileCap || total >= caps.totalCap) {
      fileTruncated = true;
      break;
    }
  }
  return { matches, fileTruncated, totalAfter: total, lineCut };
}

/**
 * Scan one text body for matches, honouring the per-file and running total caps.
 * Returns the matches, whether the per-file (or total) cap cut it short, and the updated
 * running total. Pure + node-free so the line/column/cap logic is unit-tested directly.
 *
 * `multiline` (from {@link buildMatcher}) routes a newline-containing query through
 * {@link scanSpanning}; every other query keeps the cheap per-line scan.
 *
 * `late` is asked between lines, so that one file can't use up much more than the time budget; `outOfTime` then
 * says that the rest of the file was not looked at.
 */
export function scanText(
  text: string,
  match: LineMatcher,
  totalSoFar: number,
  caps: Pick<ContentSearchCaps, 'perFileCap' | 'totalCap'> = DEFAULT_CAPS,
  multiline = false,
  around?: number,
  late?: () => boolean,
): {
  matches: SearchMatch[];
  fileTruncated: boolean;
  totalAfter: number;
  outOfTime?: true;
  /** A line, or the text a query over several lines reads, was searched only in part. */
  lineCut?: true;
} {
  if (multiline) return scanSpanning(text, match, totalSoFar, caps, around);
  const matches: SearchMatch[] = [];
  const lines = text.split('\n');
  let total = totalSoFar;
  let fileTruncated = false;
  let unchecked = 0;
  let lineCut: true | undefined;
  for (let i = 0; i < lines.length && !fileTruncated; i++) {
    // By length, not by line: the clock is asked rarely over short lines and before every long one.
    unchecked += lines[i].length;
    if (late && unchecked > LONG_LINE) {
      unchecked = 0;
      if (late()) return { matches, fileTruncated, totalAfter: total, outOfTime: true, lineCut };
    }
    // Strip a trailing CR so column math + display match the visible line.
    const raw = lines[i].endsWith('\r') ? lines[i].slice(0, -1) : lines[i];
    if (match.reaches !== undefined && raw.length > match.reaches) lineCut = true;
    const hits = match(raw);
    if (hits.length === 0) continue;
    const shown = shownOf(raw, around);
    for (const h of hits) {
      matches.push({
        line: i + 1,
        column: h.col + 1,
        ...shown(h.col, h.len),
      });
      total++;
      if (matches.length >= caps.perFileCap || total >= caps.totalCap) {
        fileTruncated = true;
        break;
      }
    }
  }
  return { matches, fileTruncated, totalAfter: total, lineCut };
}

/** Join an absolute dir with a child name using forward slashes (node-free). */
function joinPosix(dir: string, name: string): string {
  return `${dir.replace(/\/+$/, '')}/${name}`;
}

/**
 * Record one file's contribution and return the updated running total. A content hit wins;
 * otherwise a name-only hit (query in the file/folder path) still surfaces the file and
 * counts toward the total so name matches can't run away. No-op when neither applies.
 * Shared by the sync and async walkers so the "what surfaces" rule lives in one place.
 */
function pushFileResult(
  files: SearchFileResult[],
  rel: string,
  abs: string,
  matches: SearchMatch[],
  nameMatch: boolean,
  total: number,
): number {
  if (matches.length > 0) {
    files.push(nameMatch ? { rel, abs, matches, nameMatch: true } : { rel, abs, matches });
    return total;
  }
  if (nameMatch) {
    files.push({ rel, abs, matches: [], nameMatch: true });
    return total + 1;
  }
  return total;
}

/**
 * Breadth-first file walk: yields each FILE as `{ abs, rel }` (rel = forward-slash,
 * root-relative), descending into every directory except `IGNORED` members and `.git*`.
 * Unreadable dirs are skipped. The caller decides when to stop (cap / budget).
 */
function* walkTree(
  root: string,
  readdir: (p: string) => Dirent[],
): Generator<{ abs: string; rel: string }> {
  const base = root.replace(/\\/g, '/').replace(/\/+$/, '');
  const queue: string[] = [base];
  while (queue.length > 0) {
    const dir = queue.shift();
    if (dir === undefined) break;
    let entries: Dirent[];
    try {
      entries = readdir(dir);
    } catch {
      continue;
    }
    for (const e of entries) {
      if (isOnItsWay(e.name)) continue;
      const abs = joinPosix(dir, e.name);
      if (e.isDirectory()) {
        if (!IGNORED.has(e.name) && !e.name.startsWith('.git')) queue.push(abs);
      } else if (e.isFile()) {
        yield { abs, rel: abs.slice(base.length + 1) };
      }
    }
  }
}

/**
 * Search every eligible file under `root` for `query`. Returns grouped matches plus a
 * `truncated` flag (cap/budget exhaustion) or an `{ error }` for an invalid regex. Pure
 * aside from the injected `deps`: the host wires real fs (apps/desktop/main/workbench/content-search-fs.ts), the
 * preview mock + tests inject an in-memory tree.
 */
export function searchContent(
  root: string,
  query: SearchQuery,
  deps: ContentSearchDeps,
  caps: ContentSearchCaps = DEFAULT_CAPS,
): ContentSearchResponse {
  const { readdir, readFile, now } = deps;
  if (!query.text) return { files: [], truncated: false };

  const built = buildMatcher(query);
  if ('error' in built) return { files: [], truncated: false, error: built.error };
  const { match, multiline } = built;

  const includes = parseGlobs(query.include);
  const excludes = parseGlobs(query.exclude);

  const files: SearchFileResult[] = [];
  let total = 0;
  let truncated = false;
  const start = now();

  for (const { abs, rel } of walkTree(root, readdir)) {
    if (now() - start > caps.timeBudgetMs) {
      truncated = true;
      break;
    }
    if (!pathPasses(rel, includes, excludes)) continue;

    // A name match (query in the file/folder path) surfaces the file even when its
    // contents don't match — and even for a binary/oversize file we never scan.
    const nameMatch = match(rel).length > 0;

    let matches: SearchMatch[] = [];
    try {
      const buf = readFile(abs);
      if (buf.length <= MAX_FILE_BYTES && !isBinary(buf)) {
        const text = buf.toString('utf8');
        const scan = scanText(text, match, total, caps, multiline, query.around);
        matches = scan.matches;
        total = scan.totalAfter;
        if (scan.fileTruncated || scan.lineCut) truncated = true;
      }
    } catch {
      // unreadable file: a name-only hit can still surface it
    }

    total = pushFileResult(files, rel, abs, matches, nameMatch, total);
    if (total >= caps.totalCap) {
      truncated = true;
      break;
    }
  }

  return { files, truncated };
}

/**
 * Async deps for {@link searchContentAsync}: like {@link ContentSearchDeps} but every fs
 * call is awaited, plus a cooperative `yieldToEventLoop` and a `isCancelled` token. The host
 * wires real `fs.promises` + `setImmediate` (apps/desktop/main/workbench/content-search-fs.ts); tests inject an
 * in-memory async tree.
 */
export interface AsyncContentSearchDeps {
  readdir: (p: string) => Promise<Dirent[]>;
  /** File size in bytes, read via stat BEFORE the body so an oversize file is never slurped
   *  into memory (the sync path reads first, then checks — fine for the tiny preview tree). */
  fileSize: (p: string) => Promise<number>;
  readFile: (p: string) => Promise<BufferLike>;
  now: () => number;
  /** Hand control back to the event loop (host: `setImmediate`) so a long walk on the main
   *  process never blocks IPC / PTY byte-forwarding / other windows. */
  yieldToEventLoop: () => Promise<void>;
  /** True once a newer query supersedes this one; the walk aborts cooperatively. */
  isCancelled?: () => boolean;
  /** When set, search THESE candidate files instead of walking the tree — the caller's
   *  gitignore-respecting set (git ls-files, see apps/desktop/main/main.ts `projectFileIndex`), so
   *  vendored/build/gitignored trees never surface. Each is `{ abs, rel }` with a
   *  forward-slash, root-relative `rel`. `readdir` is unused in this mode; the globs,
   *  size/binary gate, caps, cancellation, and yield all still apply. */
  files?: { abs: string; rel: string; place?: number }[];
}

/** Yield to the event loop every N files walked (bounds the longest blocking stretch). */
const YIELD_EVERY_FILES = 200;

/**
 * Non-blocking twin of {@link searchContent}: same results, but the walk awaits fs, yields
 * to the event loop every {@link YIELD_EVERY_FILES} files, size-gates each file BEFORE
 * reading it, and aborts cooperatively when `isCancelled` flips (a superseded query). The
 * host runs this on the main process, so it must never monopolise the loop.
 *
 * When `deps.files` is supplied, those candidates are searched directly (no tree walk) —
 * that's the gitignore-respecting path (see {@link AsyncContentSearchDeps.files}); otherwise
 * it falls back to the BFS walk (non-git roots). Both share the same per-file processing so
 * the globs / size gate / caps / cancellation / yield behave identically either way.
 */
export async function searchContentAsync(
  root: string,
  query: SearchQuery,
  deps: AsyncContentSearchDeps,
  caps: ContentSearchCaps = DEFAULT_CAPS,
): Promise<ContentSearchResponse> {
  const { readdir, readFile, fileSize, now, yieldToEventLoop, isCancelled } = deps;
  if (!query.text) return { files: [], truncated: false };

  const built = buildMatcher(query);
  if ('error' in built) return { files: [], truncated: false, error: built.error };
  const { match, multiline } = built;

  const includes = parseGlobs(query.include);
  const excludes = parseGlobs(query.exclude);

  const files: SearchFileResult[] = [];
  let total = 0;
  let truncated = false;
  let truncatedBy: TruncatedBy | undefined;
  let stop = false;
  const start = now();
  let sinceYield = 0;
  // The cause that ended the walk names the cut: a file clipped at the per-file cap earlier
  // does not make a search that then ran out of time read as "limit".
  const cut = (by: TruncatedBy, ends = false) => {
    truncated = true;
    if (ends) {
      truncatedBy = by;
      stop = true;
    } else truncatedBy ??= by;
  };

  // Process one candidate file; mutates `files`/`total`/`truncated`, and sets `stop` on a
  // cap/budget/cancellation cut-off. Shared by the candidate-list and BFS-walk sources.
  const inPlace = new Map<number, number>();
  const visit = async (abs: string, rel: string, place?: number): Promise<void> => {
    if (now() - start > caps.timeBudgetMs) {
      cut('time', true);
      return;
    }
    if (isCancelled?.()) {
      truncated = true;
      stop = true;
      return;
    }
    if (++sinceYield >= YIELD_EVERY_FILES) {
      sinceYield = 0;
      await yieldToEventLoop();
    }

    if (!pathPasses(rel, includes, excludes)) return;
    const found = place === undefined ? 0 : (inPlace.get(place) ?? 0);
    if (caps.placeCap !== undefined && found >= caps.placeCap) return cut('limit');

    const nameMatch = !query.linesOnly && match(rel).length > 0;
    let matches: SearchMatch[] = [];
    try {
      if ((await fileSize(abs)) <= MAX_FILE_BYTES) {
        const buf = await readFile(abs);
        if (!isBinary(buf)) {
          const text = buf.toString('utf8');
          const late = () => now() - start > caps.timeBudgetMs;
          const room =
            caps.placeCap === undefined
              ? caps
              : { ...caps, perFileCap: Math.min(caps.perFileCap, caps.placeCap - found) };
          const scan = scanText(text, match, total, room, multiline, query.around, late);
          matches = scan.matches;
          if (place !== undefined) inPlace.set(place, found + matches.length);
          total = scan.totalAfter;
          if (scan.fileTruncated || scan.lineCut) cut('limit');
          if (scan.outOfTime) cut('time', true);
        }
      }
    } catch {
      // unreadable/vanished file: a name-only hit can still surface it
    }

    total = pushFileResult(files, rel, abs, matches, nameMatch, total);
    if (total >= caps.totalCap) cut('limit', true);
  };
  const response = (): ContentSearchResponse => ({
    files,
    truncated,
    ...(truncatedBy ? { truncatedBy } : {}),
  });

  if (deps.files) {
    for (const f of deps.files) {
      if (isCancelled?.()) {
        truncated = true;
        break;
      }
      await visit(f.abs, f.rel, f.place);
      if (stop) break;
    }
    return response();
  }

  const base = root.replace(/\\/g, '/').replace(/\/+$/, '');
  const queue: string[] = [base];

  while (queue.length > 0 && !stop) {
    if (isCancelled?.()) {
      truncated = true;
      break;
    }
    const dir = queue.shift();
    if (dir === undefined) break;
    let entries: Dirent[];
    try {
      entries = await readdir(dir);
    } catch {
      continue;
    }
    for (const e of entries) {
      if (isOnItsWay(e.name)) continue;
      const abs = joinPosix(dir, e.name);
      if (e.isDirectory()) {
        if (!IGNORED.has(e.name) && !e.name.startsWith('.git')) queue.push(abs);
        continue;
      }
      if (!e.isFile()) continue;

      await visit(abs, abs.slice(base.length + 1));
      if (stop) break;
    }
  }

  return response();
}

/**
 * Supersede helper: a response is stale (drop it) when its requestId is not the latest
 * the renderer issued. Pure so the renderer's drop-stale logic is unit-tested.
 */
export function isStaleResponse(responseId: number, latestId: number): boolean {
  return responseId !== latestId;
}

/**
 * The empty state for a search that returned no files. A truncated one must not claim that the query matches
 * nothing: the time budget can run out before most files of a cold checkout are read, and a size limit leaves files,
 * or parts of long ones, unsearched. Only the first is worth a retry.
 */
export function noResultsMessage(
  text: string,
  truncated: boolean,
  truncatedBy?: TruncatedBy,
): { title: string; hint: string } {
  if (!truncated) return { title: 'No results', hint: `Nothing matches "${text}".` };
  return {
    title: 'Search stopped early',
    hint:
      truncatedBy === 'limit'
        ? `No matches for "${text}" before the size limit.`
        : `No matches for "${text}" in the files read before the time limit. Search again to retry.`,
  };
}
