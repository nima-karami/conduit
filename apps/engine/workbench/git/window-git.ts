import { createHash } from 'node:crypto';
import path from 'node:path';
import { runGit } from '@conduit/git/git-exec';
import { GIT_TIMEOUT } from '@conduit/protocol/git';

import type { Principal } from '@conduit/protocol/network/access';
import type { HostCalls } from '@conduit/workspace/contracts/client-host';
import { CALL_RULES, HOST_RULES } from '@conduit/workspace/contracts/host-rules';
import { readDiffReply } from '@conduit/workspace/file-service';
import {
  assignLanes,
  getBlame,
  getCommitDiff,
  getHistory,
  getRangeDiff,
  searchHistory,
} from '@conduit/workspace/git-history';
import {
  isDirty,
  listBranches,
  listRefs,
  type RefList,
  switchBranch,
} from '@conduit/workspace/git-info';
import { fullyQualifiedRef, type RefEndpoint, rangeKey } from '@conduit/workspace/git-range';
import { createGitShow, gitShowBlob } from '@conduit/workspace/git-show';
import { readHeadBlob } from '@conduit/workspace/head-blob';
import { isEnginePathDenied } from '@conduit/workspace/network/fs-deny';
import { isInsideAnyRealRoot, isInsideRoot } from '@conduit/workspace/path-guard';
import { placeOf, samePlace } from '@conduit/workspace/place';
import type { HostToWebview, WebviewToHost } from '@conduit/workspace/protocol';
import { resolveRangePreset } from '@conduit/workspace/range-preset';
import { repoFilePath } from '@conduit/workspace/repo-file';
import { normalizeRoot, type ReviewMark } from '@conduit/workspace/review-marks';
import type { Session } from '@conduit/workspace/types';
import { activeCwd } from '@conduit/workspace/workbench/active-cwd';
import {
  repoForPath,
  requestGitRoot,
  resolveRequestRepoRoot,
} from '@conduit/workspace/workbench/active-repo';
import {
  type CommitValidation,
  isCommitHex,
  parseBatchCheck,
} from '@conduit/workspace/workbench/commit-token';
import { ExpiringCache } from '@conduit/workspace/workbench/expiring-cache';
import { executeGitAction } from '@conduit/workspace/workbench/git-actions';
import { decideSwitch, isKnownRef } from '@conduit/workspace/workbench/git-switch';
import type { z } from 'zod';
import { deniedBlobIds, deniedUnder, filterDiff } from '../../network/remote-operations/git-guard';
import { gitArguments } from '../files/file-arguments';
import { NO_ACCESS, openChecked } from '../reach';
import type { Changes, ChangesDeps } from './changes';
import type { gitMessages } from './messages';
import { inOwnHistory, NO_COMMIT, ownBranch, ownCommit } from './own-history';
import { marksOfOwnBranch } from './own-marks';
import { remoteAction, switchRefusal } from './remote-write';
import { GitConfigError, repository, seesWhole, withRemoteGit } from './repository';
import { createReview, type ReviewNotes } from './review';
import { contained, gitPlace, permitted, type WindowScope } from './scope';

export interface WindowGitDeps extends WindowScope, ChangesDeps {
  who?: Principal | 'local';
  sessions(): readonly Session[];
  userData: string;
  pinRepo(id: string, root: string): void;
  unpinRepo(id: string): void;
  setAutoRepo(id: string, root: string | undefined): void;
  reviewOwner?(): boolean;
  savedNotes?(message: ReviewNotes): void;
}
function git(args: string[], cwd: string) {
  return runGit(args, { cwd, timeoutMs: GIT_TIMEOUT.diff, maxBuffer: 8 * 1024 * 1024 }).then(
    (r) => r.stdout,
  );
}

const ONLY_WORKTREE = 'Only this worktree is shared with you.';

export function createWindowGit(d: WindowGitDeps, changes: ReturnType<Changes['open']>) {
  let closed = false;
  // The owner's review can live at the repository above the session folder.
  const ownerRepo = (root: string, action: 'files.read' | 'files.write') =>
    !closed &&
    (d.reviewOwner?.() ?? d.owner) &&
    path.isAbsolute(root) &&
    !root.includes('\0') &&
    d
      .sessions()
      .some((session) =>
        session.repos?.some(
          (repo) =>
            normalizeRoot(repo.root) === normalizeRoot(root) &&
            d
              .roots(session.id)
              .some(
                (folder) =>
                  d.allow(action, folder, session.id) && isInsideAnyRealRoot(folder, [root]),
              ),
        ),
      );
  const reviewClient = d.who === undefined || d.who === 'local' ? 'local' : JSON.stringify(d.who);
  const review = createReview({ ...d, ownerRepo, reviewClient });
  const show = createGitShow();
  const { headShaFor, gitShowIn, gitShowBufferIn } = show;
  const sessionFor = (id: string) => d.sessions().find((s) => s.id === id);
  const calls: Pick<HostCalls, 'gitAction'> = {
    async gitAction(request) {
      const denied = { ok: false as const, error: 'Unknown or untrusted repository root.' };
      const parsed = gitArguments.safeParse([request]);
      if (!parsed.success) return denied;
      const [req] = parsed.data;
      try {
        const action = CALL_RULES.gitAction.action;
        if (closed || !isInsideAnyRealRoot(req.root, d.roots())) return denied;
        const repo = await repository(d, req.root, undefined, action);
        if (repo.kind === 'config') return { ok: false, error: repo.message };
        if (repo.kind !== 'repo' || closed || !samePlace(repo.top, req.root)) return denied;
        const stash = req.op === 'stashPush' || req.op === 'stashPop';
        if (stash && !seesWhole(d, repo))
          return {
            ok: false,
            error: `The stash belongs to the whole repository. ${ONLY_WORKTREE}`,
          };
        const root = req.root;
        const files = 'path' in req ? [req.path] : 'paths' in req ? (req.paths ?? []) : [];
        const canApply = (targets = files) =>
          !closed &&
          permitted(d, root, undefined, action) &&
          (!stash || seesWhole(d, repo)) &&
          targets.every((file) => {
            const abs = path.resolve(root, file);
            const place = gitPlace(abs);
            return (
              place !== null &&
              (d.owner || (!isEnginePathDenied(abs) && !isEnginePathDenied(place))) &&
              isInsideRoot(abs, root) &&
              isInsideAnyRealRoot(path.dirname(abs), [root]) &&
              permitted(d, abs, undefined, action, gitPlace)
            );
          });
        if (!canApply([])) return denied;
        if (d.owner) return canApply() ? await executeGitAction(req, canApply) : denied;
        return await withRemoteGit(
          d,
          repo.env,
          () => canApply([]),
          () =>
            remoteAction(
              req,
              (valid, run) => withRemoteGit(d, repo.env, valid, run, 'write'),
              canApply,
              (file) => !closed && d.allow(action, file),
              (count) => {
                if (!closed)
                  d.emit({
                    type: 'error',
                    message: `Skipped ${count} restricted file${count === 1 ? '' : 's'}.`,
                  });
              },
            ),
          'prepare',
        );
      } catch (error) {
        if (error instanceof GitConfigError) return { ok: false, error: error.message };
        if (!d.owner) return { ok: false, error: 'Cannot apply this Git change remotely.' };
        return { ok: false, error: error instanceof Error ? error.message : String(error) };
      }
    },
  };
  // terminal-commit-link: a commit oid is immutable, so collapse repeat validations across
  // re-paints with a short TTL cache keyed by `${root}\0${token}` (mirrors FILE_INDEX_TTL_MS).
  const COMMIT_VALIDATE_TTL_MS = 5000;
  const commitValidateCache = new ExpiringCache<string, { commit: string | null; at: number }>({
    ttlMs: COMMIT_VALIDATE_TTL_MS,
    maxEntries: 2048,
  });

  /** Run `git cat-file --batch-check`, feeding the (already shape-validated) tokens on stdin. */
  function gitBatchCheck(tokens: string[], root: string): Promise<string> {
    return runGit(['cat-file', '--batch-check'], {
      cwd: root,
      timeoutMs: GIT_TIMEOUT.metadata,
      maxBuffer: 4 * 1024 * 1024,
      stdin: `${tokens.join('\n')}\n`,
    }).then((r) => r.stdout);
  }

  /**
   * Validate terminal commit-hash candidates against `root`: each that names a real commit object
   * resolves to its full 40-char sha, else null. The renderer string is re-asserted as `[0-9a-f]
   * {7,40}` before reaching git (never trusted into execFile — mirrors `git:switch`). Batched into
   * one `cat-file` process for the uncached tokens (spec §3.2).
   */
  async function validateCommits(root: string, tokens: string[]): Promise<CommitValidation[]> {
    const now = Date.now();
    const resolved = new Map<string, string | null>();
    const need: string[] = [];
    for (const t of tokens) {
      if (!isCommitHex(t)) {
        resolved.set(t, null);
        continue;
      }
      const hit = commitValidateCache.get(`${root}\0${t}`);
      if (hit && now - hit.at < COMMIT_VALIDATE_TTL_MS) resolved.set(t, hit.commit);
      else if (!need.includes(t)) need.push(t);
    }
    if (need.length > 0) {
      const parsed = parseBatchCheck(await gitBatchCheck(need, root), need);
      for (const r of parsed) {
        resolved.set(r.token, r.commit);
        commitValidateCache.set(`${root}\0${r.token}`, { commit: r.commit, at: now });
      }
    }
    return tokens.map((token) => ({ token, commit: resolved.get(token) ?? null }));
  }

  /** True iff the EXACT fully-qualified ref exists. `show-ref --verify` matches a single ref by its
   *  full path (no globbing, no rev-walk), so it is O(1) and complete — independent of any display
   *  cap. `--quiet` suppresses output; the exit code is the answer. `fqRef` is already a safe
   *  `refs/...` string (built by {@link fullyQualifiedRef}). */
  function refExists(cwd: string, fqRef: string): Promise<boolean> {
    return runGit(['show-ref', '--verify', '--quiet', '--', fqRef], {
      cwd,
      timeoutMs: GIT_TIMEOUT.metadata,
    }).then((r) => r.ok);
  }

  /**
   * Validate both endpoints of a Review comparison against the host's OWN repo — the SPECIFIC
   * picked ref by exact existence (branch/remote/tag via {@link fullyQualifiedRef} + `show-ref`),
   * a commit via cat-file (validateCommits). Keyed on the ref NAMESPACE, not on a display-capped
   * list, so a tag outside the newest-N window still resolves and a mislabeled endpoint maps to a
   * path that simply won't exist (spec 2026-06-30 §3 design-review correction). Returns a short
   * error reason for the first invalid endpoint, or null when both are usable. The renderer's ref
   * strings are never trusted into git unchecked.
   */
  /** These marks as they may leave: a mark names the commits or branches it was made in. */
  async function ownMarks(root: string, marks: readonly ReviewMark[]) {
    const own = marks.filter(({ source }) => /^working(:|$)/.test(source));
    if (d.owner || own.length === marks.length) return () => marks;
    if (ownerRepo(root, 'files.read')) return () => (ownerRepo(root, 'files.read') ? marks : own);
    const repo = await repository(d, root);
    if (repo.kind !== 'repo') return () => own;
    if (seesWhole(d, repo)) return () => (seesWhole(d, repo) ? marks : own);
    const known = await withRemoteGit(
      d,
      repo.env,
      () => !closed && permitted(d, root),
      () => marksOfOwnBranch(repo.top, marks),
    );
    return () => known;
  }
  async function firstInvalidEndpoint(
    cwd: string,
    endpoints: readonly RefEndpoint[],
  ): Promise<string | null> {
    for (const ep of endpoints) {
      if (ep.kind === 'branch' || ep.kind === 'tag') {
        const fq = fullyQualifiedRef(ep);
        if (!fq || !(await refExists(cwd, fq))) return 'Unknown ref';
      } else if (ep.kind === 'commit') {
        const [v] = await validateCommits(cwd, [ep.sha]);
        if (!v || v.commit === null) return 'Unknown commit';
      }
    }
    return null;
  }
  /** As above, and null also for a commit the worktree didn't come from. */
  async function ownCommits(cwd: string, tokens: string[]): Promise<CommitValidation[]> {
    const known = await validateCommits(cwd, tokens);
    const own = await inOwnHistory(
      cwd,
      known.flatMap(({ commit }) => commit ?? []),
    );
    return known.map(({ token, commit }) => ({
      token,
      commit: commit && own.has(commit) ? commit : null,
    }));
  }
  /** By its full id: Git would take a branch or tag of that name before a short id. */
  const ownId = async (cwd: string, sha: string) =>
    (await ownCommits(cwd, [sha]))[0].commit ?? NO_COMMIT;
  /** The worktree's branch as a commit: Git would take a tag before a branch of the same name. */
  async function ownEndpoint(cwd: string, ep: RefEndpoint): Promise<RefEndpoint> {
    if (ep.kind === 'commit') return { kind: 'commit', sha: await ownId(cwd, ep.sha) };
    if (ep.kind !== 'branch' || ep.remote || ep.ref !== (await ownBranch(cwd))) return ep;
    return { kind: 'commit', sha: (await ownCommit(cwd)) ?? NO_COMMIT };
  }
  async function handle(m: WebviewToHost) {
    const rule = HOST_RULES[m.type];
    if (rule.owner !== 'engine' || closed) return;
    const id = 'sessionId' in m && typeof m.sessionId === 'string' ? m.sessionId : undefined;
    const action = rule.action;
    let subject: string | undefined;
    let whole = () => true;
    const valid = () =>
      !closed &&
      (!id || !!sessionFor(id)) &&
      (!subject || permitted(d, subject, id, action)) &&
      whole();
    const replyHere = (msg: HostToWebview) => {
      if (valid()) d.emit(msg);
    };
    const session = id ? sessionFor(id) : undefined;
    const requested = async () => {
      switch (m.type) {
        case 'readDiff':
          if (d.owner) return null;
          return permitted(d, m.path, id, action) ? path.dirname(m.path) : null;
        case 'git:headBlob':
        case 'git:blame':
          return permitted(d, m.path, id, action) ? path.dirname(m.path) : null;
        case 'validateCommits':
          return session ? activeCwd(session) : null;
        case 'git:switch':
          return session ? requestGitRoot(session, m.repoRoot) : null;
        case 'git:history':
        case 'git:refs':
        case 'git:resolveRange':
        case 'git:rangeDiff':
        case 'git:commitDiff':
          if (!session) return null;
          return resolveRequestRepoRoot(
            session,
            m.type === 'git:commitDiff' ? m.root : m.repoRoot,
            async () => {
              const live = await repository(d, activeCwd(session), id, action);
              return live.kind === 'repo' ? live.top : '';
            },
          );
        default:
          return null;
      }
    };
    const dir = await requested();
    const located = dir ? await repository(d, dir, id, action) : null;
    const cwd = located?.kind === 'repo' ? located.top : null;
    const onlyOwn = located?.kind === 'repo' && !seesWhole(d, located);
    // What was read with access to all of it must not go out without.
    if (located?.kind === 'repo' && !onlyOwn) whole = () => seesWhole(d, located);
    if (closed) return;
    if (!d.owner && (m.type === 'git:headBlob' || m.type === 'git:blame')) {
      if (!permitted(d, m.path, id, action) || isEnginePathDenied(m.path)) return;
      const place = placeOf(m.path);
      if (!place || isEnginePathDenied(place) || (cwd && !contained(place, [cwd]))) return;
    }
    subject = cwd ?? undefined;
    const allowed = (file: string) => !closed && permitted(d, file, id, action, gitPlace);
    const allowName = (file: string) => !closed && d.allow(action, file, id);
    const access = (root: string) =>
      d.owner ? undefined : (rel: string) => !deniedUnder(root, rel, allowed);
    // Text comes from where a file leads, while Git names the link itself.
    const readable = (file: string) =>
      !closed && !isEnginePathDenied(file) && permitted(d, file, id, action);
    const placeToRead = async (file: string) => {
      const place = placeOf(file);
      return place !== null && readable(file) && readable(place) ? place : null;
    };
    const openWorking = async (file: string) => {
      const opened = await openChecked(() => placeToRead(file));
      if (!opened) throw new Error(NO_ACCESS);
      return opened;
    };
    const open = d.owner ? undefined : openWorking;
    async function run(m: WebviewToHost) {
      switch (m.type) {
        case 'review:loadNotes':
        case 'review:setNotes':
        case 'review:setMark':
          review.post(m);
          break;
        case 'readDiff': {
          subject = m.path;

          const gitShow = cwd ? gitShowIn.bind(null, cwd) : show.gitShow;
          const gitShowBuffer = cwd ? gitShowBufferIn.bind(null, cwd) : show.gitShowBuffer;
          const scope = {
            ...(m.base ? { base: m.base } : {}),
            ...(m.side ? { side: m.side } : {}),
          };
          const mayRead = () => {
            if (!valid()) return false;
            if (d.owner) return true;
            if (!cwd || isEnginePathDenied(m.path)) return false;
            const place = placeOf(m.path);
            return place !== null && !isEnginePathDenied(place) && contained(place, [cwd]);
          };
          const read = async () => {
            const bytes = m.maxBytes && (await show.diffBytes(m.path, scope, cwd));
            return bytes && m.maxBytes && bytes > m.maxBytes
              ? { path: m.path, head: '', work: '', binary: false, oversize: { bytes } }
              : readDiffReply(m.path, gitShow, gitShowBuffer, scope, open);
          };
          const doc = mayRead() ? await read() : null;
          if (!closed)
            d.emit({
              type: 'fileDiff',
              doc:
                doc && mayRead()
                  ? doc
                  : { path: m.path, head: '', work: '', binary: false, error: 'Diff unavailable.' },
              ...(m.maxBytes && { maxBytes: m.maxBytes }),
              ...scope,
            });
          break;
        }
        case 'git:history': {
          const session = sessionFor(m.sessionId);
          if (!session) break;
          const echoRoot = m.repoRoot !== undefined ? { repoRoot: m.repoRoot } : {};
          if (cwd === null) {
            replyHere({
              type: 'git:historyResult',
              sessionId: m.sessionId,
              commits: [],
              layout: assignLanes([]),
              hasMore: false,
              state: 'error',
              ...(m.requestId !== undefined ? { requestId: m.requestId } : {}),
              ...echoRoot,
            });
            break;
          }
          const query = m.query?.trim();
          const only = onlyOwn ? { branch: await ownBranch(cwd) } : undefined;
          const before = onlyOwn && m.before ? await ownId(cwd, m.before) : m.before;
          const { commits, hasMore, state } =
            onlyOwn && !(await ownCommit(cwd))
              ? { commits: [], hasMore: false, state: 'empty' as const }
              : query
                ? await searchHistory(cwd, query, { metadataOnly: !d.owner, limit: m.limit, only })
                : await getHistory(cwd, { limit: m.limit, before, only });
          const layout = assignLanes(commits);
          replyHere({
            type: 'git:historyResult',
            sessionId: m.sessionId,
            commits,
            layout,
            hasMore,
            state,
            ...(m.requestId !== undefined ? { requestId: m.requestId } : {}),
            ...(query ? { query } : {}),
            ...echoRoot,
          });
          break;
        }
        case 'git:commitDiff': {
          const session = sessionFor(m.sessionId);
          if (!session) {
            d.emit({
              type: 'git:commitDiffResult',
              sessionId: m.sessionId,
              sha: m.sha,
              files: [],
              error: 'session not found',
              requestId: m.requestId,
              ...(m.root ? { root: m.root } : {}),
            });
            break;
          }
          if (cwd === null) {
            replyHere({
              type: 'git:commitDiffResult',
              sessionId: m.sessionId,
              sha: m.sha,
              files: [],
              error: 'unknown repo',
              root: m.root,
              requestId: m.requestId,
            });
            break;
          }
          const sha = onlyOwn ? await ownId(cwd, m.sha) : m.sha;
          const shown = await getCommitDiff(cwd, sha, {
            submodules: d.owner,
            allowPath: access(cwd),
            timeoutMs: GIT_TIMEOUT.diff,
          });
          const { error, truncated } = shown;
          const files = d.owner ? shown.files : await filterDiff(cwd, shown, allowName);
          replyHere({
            type: 'git:commitDiffResult',
            sessionId: m.sessionId,
            sha: m.sha,
            files: files ?? [],
            ...(!files ? { error: 'failed' } : {}),
            ...(truncated && d.owner ? { truncated } : {}),
            ...(m.root ? { root: m.root } : {}),
            ...(error ? { error } : {}),
            requestId: m.requestId,
          });
          break;
        }
        case 'git:blame': {
          const session = sessionFor(m.sessionId);
          if (!session) break;

          subject = m.path;
          if (!valid()) break;
          const root = cwd;
          if (!root) {
            replyHere({
              type: 'git:blameResult',
              sessionId: m.sessionId,
              path: m.path,
              lines: [],
              error: 'Not a git repository.',
            });
            break;
          }
          const rel = repoFilePath(root, m.path);
          if (rel === null) {
            replyHere({
              type: 'git:blameResult',
              sessionId: m.sessionId,
              path: m.path,
              lines: [],
              error: 'File is outside the repository.',
            });
            break;
          }
          const tracked =
            (
              await git(['--literal-pathspecs', 'ls-files', '--error-unmatch', '--', rel], root)
            ).trim() !== '';
          if (!tracked) {
            replyHere({ type: 'git:blameResult', sessionId: m.sessionId, path: m.path, lines: [] });
            break;
          }
          const lines = await getBlame(root, rel, {});
          replyHere({ type: 'git:blameResult', sessionId: m.sessionId, path: m.path, lines, root });
          break;
        }
        case 'git:headBlob': {
          subject = m.path;
          if (!valid()) break;
          const res = await readHeadBlob(m.path, {
            repoRoot: async () => cwd ?? '',
            headSha: headShaFor,
            showBlob: async (root, rel) => {
              const blob = await gitShowBlob(root, rel, 'head');
              if (!blob.ok || d.owner) return blob;
              const ids = new Set(
                ['sha1', 'sha256'].map((algorithm) =>
                  createHash(algorithm)
                    .update(`blob ${blob.bytes.length}\0`)
                    .update(blob.bytes)
                    .digest('hex'),
                ),
              );
              const denied = await deniedBlobIds(root, ids, allowName);
              return denied?.size === 0
                ? blob
                : { ...blob, ok: false, failed: true, bytes: Buffer.alloc(0) };
            },
          });
          replyHere({
            type: 'git:headBlobResult',
            requestId: m.requestId,
            path: m.path,
            headSha: res.headSha,
            text: res.text,
            ...(res.reason ? { reason: res.reason } : {}),
          });
          break;
        }
        case 'git:rangeDiff': {
          const session = sessionFor(m.sessionId);
          if (!session) break;
          const key = rangeKey(m.base, m.head);
          const echoRoot = m.repoRoot !== undefined ? { repoRoot: m.repoRoot } : {};
          const fail = (error: string) =>
            replyHere({
              type: 'git:rangeDiffResult',
              sessionId: m.sessionId,
              key,
              files: [],
              error,
              requestId: m.requestId,
              ...echoRoot,
            });
          if (cwd === null) {
            fail('unknown repo');
            break;
          }
          const base = onlyOwn ? await ownEndpoint(cwd, m.base) : m.base;
          const head = onlyOwn ? await ownEndpoint(cwd, m.head) : m.head;
          const other = (ep: RefEndpoint) => ep.kind === 'branch' || ep.kind === 'tag';
          const error =
            onlyOwn && (other(base) || other(head))
              ? 'Unknown ref'
              : await firstInvalidEndpoint(cwd, [base, head]);
          if (error) {
            fail(error);
            break;
          }
          const shown = await getRangeDiff(cwd, base, head, {
            submodules: d.owner,
            allowPath:
              d.owner || head.kind !== 'working'
                ? access(cwd)
                : (rel) => !deniedUnder(cwd, rel, readable),
            open,
          });
          const { truncated } = shown;
          const files = d.owner ? shown.files : await filterDiff(cwd, shown, allowName);
          if (!files) {
            fail('failed');
            break;
          }
          replyHere({
            type: 'git:rangeDiffResult',
            sessionId: m.sessionId,
            key,
            files,
            ...(truncated && d.owner ? { truncated } : {}),
            requestId: m.requestId,
            ...echoRoot,
          });
          break;
        }
        case 'git:resolveRange': {
          const session = sessionFor(m.sessionId);
          if (!session) break;
          const echoRoot = m.repoRoot !== undefined ? { repoRoot: m.repoRoot } : {};
          if (cwd === null) {
            replyHere({
              type: 'git:resolveRangeResult',
              sessionId: m.sessionId,
              preset: m.preset,
              requestId: m.requestId,
              error: 'unknown repo',
              ...echoRoot,
            });
            break;
          }
          const revParse = async (ref: string): Promise<string | null> => {
            if (!ref || ref.startsWith('-')) return null;
            const r = await runGit(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], {
              cwd,
              timeoutMs: GIT_TIMEOUT.metadata,
            });
            return r.ok ? r.stdout.trim() || null : null;
          };
          const preset = await resolveRangePreset(m.preset, {
            revParse,
            upstreamRef: async () => {
              const r = await runGit(['rev-parse', '--abbrev-ref', '@{upstream}'], {
                cwd,
                timeoutMs: GIT_TIMEOUT.metadata,
              });
              return r.ok ? r.stdout.trim() || null : null;
            },
            mergeBase: async (a, b) => {
              if (!isCommitHex(a) || !isCommitHex(b)) return null;
              const r = await runGit(['merge-base', a, b], {
                cwd,
                timeoutMs: GIT_TIMEOUT.metadata,
              });
              return r.ok ? r.stdout.trim() || null : null;
            },
          });
          const base = onlyOwn && 'base' in preset ? await ownEndpoint(cwd, preset.base) : null;
          // The other branch has commits that this one doesn't.
          const hidden = base?.kind === 'commit' && base.sha === NO_COMMIT;
          const res = hidden ? { error: 'Nothing to compare with in this worktree' } : preset;
          replyHere({
            type: 'git:resolveRangeResult',
            sessionId: m.sessionId,
            preset: m.preset,
            requestId: m.requestId,
            ...res,
            ...echoRoot,
          });
          break;
        }
        case 'git:refs': {
          const session = sessionFor(m.sessionId);
          if (!session) break;
          const echo = {
            ...(m.repoRoot !== undefined ? { repoRoot: m.repoRoot } : {}),
            ...(m.requestId !== undefined ? { requestId: m.requestId } : {}),
          };
          if (cwd === null) {
            replyHere({
              type: 'git:refsResult',
              sessionId: m.sessionId,
              branches: [],
              current: null,
              remotes: [],
              tags: [],
              error: located?.kind === 'none' ? 'failed' : 'unknown repo',
              ...echo,
            });
            break;
          }
          const own = onlyOwn ? await ownBranch(cwd) : null;
          const { branches, current, remotes, tags, error }: RefList = onlyOwn
            ? { branches: own ? [own] : [], current: own, remotes: [], tags: [] }
            : await listRefs(cwd);
          replyHere({
            type: 'git:refsResult',
            sessionId: m.sessionId,
            branches,
            current,
            remotes,
            tags,
            ...(error && { error }),
            ...echo,
          });
          break;
        }
        case 'git:switch': {
          const session = sessionFor(m.sessionId);
          if (!session) break;

          subject = cwd ?? undefined;
          const echoRoot = m.repoRoot !== undefined ? { repoRoot: m.repoRoot } : {};
          if (cwd === null) {
            replyHere({
              type: 'git:switchResult',
              sessionId: m.sessionId,
              ok: false,
              reason: 'failed',
              message: located?.kind === 'config' ? located.message : 'unknown repo',
              ...echoRoot,
            });
            break;
          }
          if (onlyOwn) {
            replyHere({
              type: 'git:switchResult',
              sessionId: m.sessionId,
              ok: false,
              reason: 'failed',
              message: `You can't switch branches here. ${ONLY_WORKTREE}`,
              ...echoRoot,
            });
            break;
          }
          const ref = m.target.ref;
          const { branches } = await listBranches(cwd);
          if (!isKnownRef(ref, branches)) {
            replyHere({
              type: 'git:switchResult',
              sessionId: m.sessionId,
              ok: false,
              reason: 'failed',
              message: 'Unknown branch.',
              ...echoRoot,
            });
            break;
          }
          if (!d.owner) {
            const reason = await switchRefusal(cwd, ref, allowName);
            if (reason) {
              replyHere({
                type: 'git:switchResult',
                sessionId: m.sessionId,
                ok: false,
                reason: 'failed',
                message: reason,
                ...echoRoot,
              });
              break;
            }
          }
          const busy = !!sessionFor(m.sessionId)?.busy;
          const dirty = busy ? false : await isDirty(cwd, { submodules: d.owner });
          const gate = decideSwitch({ busy, dirty });
          if (!gate.ok) {
            replyHere({
              type: 'git:switchResult',
              sessionId: m.sessionId,
              ok: false,
              reason: gate.reason,
              ...echoRoot,
            });
            break;
          }
          if (!valid()) break;
          if (located?.kind !== 'repo') break;
          const result = d.owner
            ? await switchBranch(cwd, ref)
            : await withRemoteGit(
                d,
                located.env,
                valid,
                () => switchBranch(cwd, ref, { timeoutMs: GIT_TIMEOUT.diff }),
                'write',
              ).catch((error: unknown) => {
                if (error instanceof GitConfigError)
                  return { ok: false, message: error.message, config: true };
                throw error;
              });
          if (result.ok) {
            replyHere({ type: 'git:switchResult', sessionId: m.sessionId, ok: true, ...echoRoot });
          } else {
            replyHere({
              type: 'git:switchResult',
              sessionId: m.sessionId,
              ok: false,
              reason: 'failed',
              message:
                d.owner || 'config' in result ? result.message : 'Cannot switch branches remotely.',
              ...echoRoot,
            });
          }
          break;
        }
        case 'repo:pin':
          if (
            permitted(d, m.repoRoot, id, action) &&
            sessionFor(m.sessionId)?.repos?.some((r) => r.root === m.repoRoot)
          ) {
            d.pinRepo(m.sessionId, m.repoRoot);
          }
          break;
        case 'repo:unpin':
          if (sessionFor(m.sessionId) && d.roots(id).some((r) => permitted(d, r, id, action)))
            d.unpinRepo(m.sessionId);
          break;
        case 'repo:context': {
          const s = sessionFor(m.sessionId);
          if (s && permitted(d, m.path, id, action)) {
            d.setAutoRepo(m.sessionId, repoForPath(s.repos ?? [], m.path));
          }
          break;
        }
        case 'changes:subscribe':
          changes.subscribe(m.sessionIds);
          break;
        case 'repo:refresh':
          changes.refresh(m.sessionId, m.root);
          break;
        case 'validateCommits': {
          const session = sessionFor(m.sessionId);
          if (!session) {
            d.emit({ type: 'validateCommitsResult', sessionId: m.sessionId, results: [] });
            break;
          }
          let results: CommitValidation[] = [];
          let root: string | undefined;
          if (session) {
            try {
              root = cwd ?? undefined;
              subject = root;
              const check = onlyOwn ? ownCommits : validateCommits;
              if (root) results = await check(root, m.tokens);
            } catch {
              results = [];
              root = undefined;
            }
          }
          replyHere({ type: 'validateCommitsResult', sessionId: m.sessionId, results, root });
          break;
        }
      }
    }
    return located?.kind === 'repo' && !d.owner
      ? withRemoteGit(d, located.env, valid, () => run(m))
      : run(m);
  }
  // Reserve slots before repository discovery, which can itself require several Git calls.
  let activeHistory = 0;
  const waiting: (() => void)[] = [];
  async function history(m: Extract<WebviewToHost, { type: 'git:history' }>) {
    if (closed || !sessionFor(m.sessionId)) return;
    if (activeHistory >= 2) {
      if (waiting.length >= 8) {
        d.emit({
          type: 'git:historyResult',
          sessionId: m.sessionId,
          requestId: m.requestId,
          repoRoot: m.repoRoot,
          query: m.query,
          commits: [],
          layout: assignLanes([]),
          hasMore: false,
          state: 'error',
        });
        return;
      }
      await new Promise<void>((resolve) => waiting.push(resolve));
    } else activeHistory++;
    try {
      await handle(m);
    } finally {
      const next = waiting.shift();
      if (next) next();
      else activeHistory--;
    }
  }
  return {
    calls,
    post(message: z.infer<typeof gitMessages>) {
      return message.type === 'git:history' ? history(message) : handle(message);
    },
    marks: review.marks,
    reviewScanFailed: review.scanFailed,
    filterReviewMarks: review.filterMarks,
    filterReviewNotes: review.filterNotes,
    tellReviewNotes: review.tellNotes,
    ownMarks,
    close() {
      closed = true;
      changes.close();
      review.close();
    },
  };
}
