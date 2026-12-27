import { folderKey } from '@conduit/workspace/folder-key';
import type { GitInterrogation } from '@conduit/workspace/git-info';
import { isAncestorOf } from '@conduit/workspace/owning-session';
import type { RepoRead } from '@conduit/workspace/project-info';
import type { RepoSnapshot } from '@conduit/workspace/protocol';
import { repoGitFingerprint } from '@conduit/workspace/repo-git';
import type { RepoInfo, RepoTag } from '@conduit/workspace/repo-scan';
import type { GitInfo } from '@conduit/workspace/types';
import { type DirtyKind, RepoPathMap } from './repo-path-map';
import {
  type BackgroundRefreshState,
  createRefreshScheduler,
  type MarkOptions,
  type PendingKinds,
} from './repo-refresh-scheduler';

// Host-wide repo tracker core: every rule below is specified in
// docs/plans/2026-10-16-multi-repo-tracking.plan.md (Contracts, repo-tracker).

export const FOCUS_STALE_MS = 30_000;
/** Behind first fill and live edits. */
export const FOCUS_PRIORITY = 1000;
export const BACKGROUND_PRIORITY = FOCUS_PRIORITY + 1;
/** First retry delay after an interrogation git never answered; doubles per failure. */
export const META_RETRY_BASE_MS = 1000;
export const META_RETRY_MAX_MS = FOCUS_STALE_MS;

export interface TrackerUpdate {
  key: string;
  root: string;
  /** Every session containing the repo, visible or not. */
  sessions: readonly string[];
  /** Present when the run produced one. */
  snapshot?: RepoSnapshot;
  /** Present when info changed (meta run, or dirty flipped). */
  git?: GitInfo;
}

export interface RepoTrackerDeps {
  readChanges(root: string, opts: { lines: boolean }): Promise<RepoRead>;
  /** The host passes {skipDirty:true}. */
  interrogate(root: string): Promise<GitInterrogation>;
  isSessionVisible(sessionId: string): boolean;
  wantsLines(sessionId: string): boolean;
  /** Watch a common git dir recursively; it self-re-arms (watchDirWhilePresent). onPath gets
   *  folderKey'd, already-filtered abs paths; onLost fires on any no-filename event (overflow, or
   *  recovery after a missing phase). `found`: a read just found this folder, so what changed in
   *  it since that read has to be asked for once the watch is ready. */
  watchGitDir(
    commonDir: string,
    onPath: (absKey: string) => void,
    onLost: () => void,
    found: boolean,
  ): { close(): void };
  /** First-fill rank; 0 on failure. */
  indexMtime(root: string): Promise<number>;
  publish(update: TrackerUpdate): void;
  removed(key: string, root: string, sessions: readonly string[]): void;
  log(level: 'debug' | 'warn', msg: string, data?: Record<string, unknown>): void;
  now(): number;
  setTimer(fn: () => void, ms: number): unknown;
  clearTimer(handle: unknown): void;
}

export interface RepoTracker {
  setSessionRepos(sessionId: string, repos: readonly RepoInfo[]): void;
  dropSession(sessionId: string): void;
  onWatchedPath(absKey: string): void;
  /** A working-tree watch reported possible event loss for these folders. */
  lostFolders(folders: readonly string[]): void;
  /** Roots of the ProjectWatcher's LIVE recursive watches (not the requested set). */
  setLiveRoots(roots: readonly string[]): void;
  visibilityChanged(): void;
  linesDemandChanged(): void;
  /** Window focus: the recovery sweep for anything the watches missed. */
  windowFocused(): void;
  /** Explicit Retry (repo:refresh). Root must already be registered (else no-op). */
  refreshNow(root: string): void;
  /** These sessions just went on screen: catch-up marks for their repos that had no shown session
   *  (spec 2026-11-03 §3.5). Called after the demand reports them visible, before the full send. */
  sessionShown(sessionIds: readonly string[]): void;
  /** A hidden session's reporting program finished a turn, or its process exited (spec §3.4). */
  sessionTurnEnded(sessionId: string): void;
  backgroundRefreshState(root: string): BackgroundRefreshState | null;
  gitInfo(root: string): GitInfo | undefined;
  /** Keyed by RepoInfo.root. */
  snapshotsFor(sessionId: string): Record<string, RepoSnapshot>;
  /** A repo's file listing (key) or the loose files outside every repo (null) may have changed.
   *  Not gated on visibility. */
  onDirty(listener: (key: string | null) => void): () => void;
  /** Registered repos at or below the folderKey'd folder, sorted by key. */
  reposUnder(rootKey: string): Array<{ key: string; root: string }>;
  stop(): void;
}

interface Repo {
  key: string;
  root: string;
  sessions: Set<string>;
  gitDir?: string;
  commonDir?: string;
  branch?: string;
  info?: GitInfo;
  snapshot?: RepoSnapshot;
  lastRefreshAt?: number;
  unshownSince?: number;
  covered: boolean;
  /** Mirrors the scheduler's pending kinds: set by a mark, cleared when a run takes them. */
  pending: boolean;
  /** The `lines` of the read in flight; undefined while none is. */
  readingLines?: boolean;
  /** A shown run is in flight; until its read starts it takes lines if they are wanted by then. */
  readAhead?: boolean;
  /** A demand rise was left to that run instead of marked, so a throw re-marks it, once. */
  linesLeftToRun?: boolean;
  /** The last interrogation got no answer from git: the next mark of any kind re-runs it. */
  metaOwed?: boolean;
  /** Consecutive unanswered interrogations; paces the retry below. */
  metaFailures?: number;
  /** A quiet repo gets no next mark, so an owed interrogation retries on its own. */
  metaRetry?: unknown;
  /** A failed lines read already re-marked once; cleared by the next good read. */
  linesRetried?: boolean;
}

const FIRST_FILL_TAGS: ReadonlySet<RepoTag> = new Set(['home', 'attached']);

/** GitInfo with today's dirty semantics: only a born branch or a detached HEAD carries it. */
function withDirty(info: GitInfo, dirty: boolean | undefined): GitInfo {
  if (info.kind === 'bare' || info.kind === 'none' || info.unborn) return info;
  if (dirty === undefined) {
    const unknown = { ...info };
    delete unknown.dirty;
    return unknown;
  }
  return { ...info, dirty };
}

function unshownDirty(prev: boolean | undefined, read: boolean): true | undefined {
  return read || prev === true ? true : undefined;
}

export function createRepoTracker(deps: RepoTrackerDeps): RepoTracker {
  const repos = new Map<string, Repo>();
  const sessionRepos = new Map<string, readonly RepoInfo[]>();
  const ownWatches = new Map<string, { close(): void }>();
  let liveRoots: string[] = [];
  let pathMap = new RepoPathMap([]);
  let stopped = false;
  const dirtyListeners = new Set<(key: string | null) => void>();
  const notifyDirty = (key: string | null) => {
    for (const listener of dirtyListeners) listener(key);
  };
  const isShown = (repo: Repo) => [...repo.sessions].some((s) => deps.isSessionVisible(s));

  const scheduler = createRefreshScheduler({
    run: (key, kinds) => runJob(key, kinds),
    eligible: (key) => {
      const repo = repos.get(key);
      return !!repo && isShown(repo);
    },
    now: deps.now,
    setTimer: deps.setTimer,
    clearTimer: deps.clearTimer,
  });

  const mark = (repo: Repo, kinds: readonly DirtyKind[], opts?: MarkOptions) => {
    if (stopped) return;
    repo.pending = true;
    for (const kind of kinds) scheduler.mark(repo.key, kind, opts);
    if (repo.metaOwed && !kinds.includes('meta')) scheduler.mark(repo.key, 'meta', opts);
  };

  const cancelMetaRetry = (repo: Repo) => {
    if (repo.metaRetry === undefined) return;
    deps.clearTimer(repo.metaRetry);
    repo.metaRetry = undefined;
  };

  const scheduleMetaRetry = (repo: Repo) => {
    cancelMetaRetry(repo);
    const failures = (repo.metaFailures ?? 0) + 1;
    repo.metaFailures = failures;
    const delay = Math.min(META_RETRY_BASE_MS * 2 ** (failures - 1), META_RETRY_MAX_MS);
    repo.metaRetry = deps.setTimer(() => {
      repo.metaRetry = undefined;
      if (repos.get(repo.key) === repo && repo.metaOwed) mark(repo, ['meta']);
    }, delay);
  };

  const isCovered = (key: string) => liveRoots.some((r) => isAncestorOf(r, key));

  const rebuildPathMap = () => {
    pathMap = new RepoPathMap(
      [...repos.values()].map((r) => ({
        key: r.key,
        root: r.root,
        gitDir: r.gitDir,
        commonDir: r.commonDir,
        branch: r.branch,
      })),
    );
  };

  const onLostCommonDir = (commonDir: string) => {
    for (const repo of repos.values())
      if (repo.commonDir === commonDir && isShown(repo)) mark(repo, ['tree', 'meta']);
  };

  // A covered common dir's events already arrive through the working-tree watch.
  const reconcileWatches = (found = false) => {
    const wanted = new Set<string>();
    if (!stopped)
      for (const repo of repos.values())
        if (repo.commonDir && isShown(repo) && !isCovered(repo.commonDir))
          wanted.add(repo.commonDir);
    for (const [dir, w] of ownWatches) {
      if (wanted.has(dir)) continue;
      w.close();
      ownWatches.delete(dir);
    }
    for (const dir of wanted) {
      if (ownWatches.has(dir)) continue;
      ownWatches.set(
        dir,
        deps.watchGitDir(dir, onWatchedPath, () => onLostCommonDir(dir), found),
      );
    }
  };

  const snapshotOf = (repo: Repo): RepoSnapshot | undefined =>
    repo.snapshot &&
    (repo.pending || repo.unshownSince !== undefined
      ? { ...repo.snapshot, stale: true }
      : repo.snapshot);

  const wantsLinesFor = (repo: Repo) => [...repo.sessions].some((s) => deps.wantsLines(s));

  async function runJob(key: string, kinds: PendingKinds): Promise<void> {
    const repo = repos.get(key);
    if (!repo) return;
    const shownAtStart = isShown(repo);
    repo.pending = false;
    repo.readAhead = shownAtStart;
    try {
      let info = repo.info;
      if (kinds.meta) {
        const it = await deps.interrogate(repo.root);
        if (repos.get(key) !== repo || stopped) return;
        repo.metaOwed = it.failure !== undefined;
        // Wiping the dirs on a timeout would unmap the git dir and close its watch (spec §3 Errors).
        if (it.failure) {
          deps.log('warn', '[repo-tracker] interrogation failed; last good kept', {
            root: repo.root,
            failure: it.failure,
          });
          scheduleMetaRetry(repo);
        } else {
          repo.metaFailures = 0;
          cancelMetaRetry(repo);
          repo.gitDir = it.gitDir === undefined ? undefined : folderKey(it.gitDir);
          repo.commonDir = it.commonDir === undefined ? undefined : folderKey(it.commonDir);
          repo.branch = it.info.kind === 'branch' ? it.info.branch : undefined;
          info = repo.info?.dirty === undefined ? it.info : withDirty(it.info, repo.info.dirty);
          rebuildPathMap();
          reconcileWatches(true);
        }
      }
      if (!kinds.tree && !shownAtStart) {
        const gitChanged = !!info && repoGitFingerprint(info) !== repoGitFingerprint(repo.info);
        repo.info = info;
        if (info && gitChanged)
          deps.publish({ key, root: repo.root, sessions: [...repo.sessions], git: info });
        return;
      }
      const lines = shownAtStart && wantsLinesFor(repo);
      repo.readingLines = lines;
      const read = await deps.readChanges(repo.root, { lines }).finally(() => {
        repo.readingLines = undefined;
      });
      if (repos.get(key) !== repo || stopped) return;
      if (read.ok) {
        repo.linesRetried = false;
        repo.lastRefreshAt = deps.now();
        repo.snapshot = {
          changes: read.changes,
          lines,
          refreshedAt: repo.lastRefreshAt,
        };
        if (info)
          info = withDirty(
            info,
            shownAtStart ? read.trackedDirty : unshownDirty(info.dirty, read.trackedDirty),
          );
        if (shownAtStart && isShown(repo)) repo.unshownSince = undefined;
      } else {
        repo.snapshot = {
          ...(repo.snapshot ?? { changes: [], lines: false, refreshedAt: 0 }),
          error: read.reason,
        };
      }
      const gitChanged = !!info && repoGitFingerprint(info) !== repoGitFingerprint(repo.info);
      repo.info = info;
      deps.publish({
        key,
        root: repo.root,
        sessions: [...repo.sessions],
        snapshot:
          repo.unshownSince !== undefined ? { ...repo.snapshot, stale: true } : repo.snapshot,
        ...(info && gitChanged ? { git: info } : {}),
      });
      // The failed read may have absorbed a demand rise, which would leave "Counting lines…" up
      // until some unrelated fire; once only, so a repo that keeps failing doesn't spin.
      if (!read.ok && lines && !repo.snapshot.lines && !repo.linesRetried) {
        repo.linesRetried = true;
        mark(repo, ['tree']);
      }
    } catch (error) {
      deps.log('warn', '[repo-tracker] refresh failed', { root: repo.root, error: String(error) });
      // A demand rise left to this run would otherwise go unread.
      if (repo.linesLeftToRun && repos.get(key) === repo && wantsLinesFor(repo) && isShown(repo))
        mark(repo, ['tree'], { immediate: true });
    } finally {
      repo.readAhead = false;
      repo.linesLeftToRun = false;
    }
  }

  const removeRepo = (repo: Repo, droppedBy: readonly string[]) => {
    cancelMetaRetry(repo);
    scheduler.forget(repo.key);
    repos.delete(repo.key);
    deps.removed(repo.key, repo.root, droppedBy);
  };

  const markRanked = (added: ReadonlyArray<{ repo: Repo; info: RepoInfo }>) => {
    const nested: Array<{ repo: Repo; info: RepoInfo }> = [];
    for (const a of added) {
      if (FIRST_FILL_TAGS.has(a.info.tag))
        mark(a.repo, ['meta', 'tree'], { immediate: true, priority: 0 });
      else nested.push(a);
    }
    if (nested.length === 0) return;
    void Promise.all(nested.map((n) => deps.indexMtime(n.repo.root))).then((mtimes) => {
      const ranked = nested
        .map((n, i) => ({ ...n, mtime: mtimes[i] }))
        .sort((a, b) => b.mtime - a.mtime || a.info.name.localeCompare(b.info.name));
      ranked.forEach(({ repo }, i) => {
        if (repos.get(repo.key) === repo)
          mark(repo, ['meta', 'tree'], { immediate: true, priority: i + 1 });
      });
    });
  };

  const firstFill = (added: ReadonlyArray<{ repo: Repo; info: RepoInfo }>) => {
    markRanked(added.filter(({ repo }) => isShown(repo)));
    for (const { repo } of added)
      if (!isShown(repo)) mark(repo, ['meta'], { background: true, priority: BACKGROUND_PRIORITY });
  };

  function onWatchedPath(absKey: string): void {
    if (stopped) return;
    const hits = pathMap.classify(absKey);
    if (hits.length === 0 && !pathMap.isGitMetadata(absKey)) notifyDirty(null);
    for (const hit of hits) {
      const repo = repos.get(hit.key);
      if (!repo) continue;
      if (isShown(repo)) mark(repo, [hit.kind]);
      if (hit.kind === 'tree') notifyDirty(repo.key);
    }
  }

  const setSessionRepos = (sessionId: string, next: readonly RepoInfo[]) => {
    if (stopped) return;
    const prevKeys = new Set((sessionRepos.get(sessionId) ?? []).map((r) => folderKey(r.root)));
    const nextKeys = new Set(next.map((r) => folderKey(r.root)));
    if (next.length > 0) sessionRepos.set(sessionId, next);
    else sessionRepos.delete(sessionId);
    const added: Array<{ repo: Repo; info: RepoInfo }> = [];
    const joined: Array<{ repo: Repo; info: RepoInfo }> = [];
    const touched = new Set<Repo>();
    for (const ri of next) {
      const key = folderKey(ri.root);
      const existing = repos.get(key);
      if (existing) {
        if (!existing.sessions.has(sessionId)) {
          existing.sessions.add(sessionId);
          joined.push({ repo: existing, info: ri });
          touched.add(existing);
        }
        continue;
      }
      const repo: Repo = {
        key,
        root: ri.root,
        sessions: new Set([sessionId]),
        covered: isCovered(key),
        pending: false,
      };
      repos.set(key, repo);
      added.push({ repo, info: ri });
      touched.add(repo);
    }
    let removedAny = false;
    for (const key of prevKeys) {
      if (nextKeys.has(key)) continue;
      const repo = repos.get(key);
      if (!repo) continue;
      repo.sessions.delete(sessionId);
      touched.add(repo);
      if (repo.sessions.size === 0) {
        removeRepo(repo, [sessionId]);
        removedAny = true;
      }
    }
    for (const repo of touched)
      if (repo.sessions.size > 0 && !isShown(repo) && repo.unshownSince === undefined)
        repo.unshownSince = deps.now();
    if (added.length > 0 || removedAny) {
      rebuildPathMap();
    }
    if (touched.size > 0) reconcileWatches();
    markRanked(joined.filter(({ repo }) => isShown(repo) && repo.unshownSince !== undefined));
    // A session joining an already-read repo would otherwise wait for its next run.
    for (const { repo } of joined) {
      const snapshot = snapshotOf(repo);
      if (!snapshot && !repo.info) continue;
      deps.publish({
        key: repo.key,
        root: repo.root,
        sessions: [...repo.sessions],
        ...(snapshot ? { snapshot } : {}),
        ...(repo.info ? { git: repo.info } : {}),
      });
    }
    firstFill(added);
  };

  return {
    setSessionRepos,
    dropSession(sessionId) {
      setSessionRepos(sessionId, []);
    },
    onWatchedPath,
    lostFolders(folders) {
      const keys = folders.map(folderKey);
      for (const repo of repos.values()) {
        const hit = keys.some(
          (f) => isAncestorOf(f, repo.key) || (!!repo.commonDir && isAncestorOf(f, repo.commonDir)),
        );
        if (!hit) continue;
        if (isShown(repo)) mark(repo, ['tree', 'meta']);
        notifyDirty(repo.key);
      }
      // A dropped event may as well have been a loose file's.
      if (!stopped && keys.length > 0) notifyDirty(null);
    },
    setLiveRoots(roots) {
      if (stopped) return;
      const before = liveRoots;
      liveRoots = roots.map(folderKey);
      for (const repo of repos.values()) {
        const covered = isCovered(repo.key);
        // Edits made while nothing watched the tree are caught up once; losing coverage may
        // have dropped events, including a checkout.
        if (covered && !repo.covered) {
          if (isShown(repo)) mark(repo, ['tree']);
          notifyDirty(repo.key);
        } else if (!covered && repo.covered && isShown(repo)) mark(repo, ['tree', 'meta']);
        repo.covered = covered;
      }
      // Loose files written while a root was unwatched raised no event either.
      if (liveRoots.some((r) => !before.includes(r))) notifyDirty(null);
      reconcileWatches();
    },
    visibilityChanged() {
      for (const repo of repos.values())
        if (!isShown(repo) && repo.unshownSince === undefined) repo.unshownSince = deps.now();
      reconcileWatches();
      scheduler.reconsider();
    },
    linesDemandChanged() {
      for (const repo of repos.values()) {
        if (!wantsLinesFor(repo) || (repo.readingLines ?? repo.snapshot?.lines === true)) continue;
        if (repo.readingLines === undefined && repo.readAhead) repo.linesLeftToRun = true;
        else mark(repo, ['tree'], { immediate: true });
      }
    },
    windowFocused() {
      const now = deps.now();
      for (const repo of repos.values()) {
        if (![...repo.sessions].some((s) => deps.isSessionVisible(s))) continue;
        if (repo.commonDir === undefined) mark(repo, ['meta', 'tree'], { immediate: true });
        else if (repo.lastRefreshAt === undefined || now - repo.lastRefreshAt > FOCUS_STALE_MS)
          mark(repo, ['tree'], { priority: FOCUS_PRIORITY });
      }
    },
    refreshNow(root) {
      const repo = repos.get(folderKey(root));
      if (repo) mark(repo, ['meta', 'tree'], { immediate: true });
    },
    sessionShown(sessionIds) {
      const pairs = new Map<string, { repo: Repo; info: RepoInfo }>();
      for (const id of sessionIds)
        for (const info of sessionRepos.get(id) ?? []) {
          const repo = repos.get(folderKey(info.root));
          if (repo && repo.unshownSince !== undefined && !pairs.has(repo.key))
            pairs.set(repo.key, { repo, info });
        }
      markRanked([...pairs.values()]);
    },
    sessionTurnEnded(sessionId) {
      for (const ri of sessionRepos.get(sessionId) ?? []) {
        const repo = repos.get(folderKey(ri.root));
        if (!repo || isShown(repo)) continue;
        mark(repo, ['meta', 'tree'], { background: true, priority: BACKGROUND_PRIORITY });
        notifyDirty(repo.key);
      }
    },
    backgroundRefreshState(root) {
      const repo = repos.get(folderKey(root));
      return repo && !isShown(repo) ? scheduler.backgroundState(repo.key) : null;
    },
    gitInfo(root) {
      return repos.get(folderKey(root))?.info;
    },
    snapshotsFor(sessionId) {
      const out: Record<string, RepoSnapshot> = {};
      for (const ri of sessionRepos.get(sessionId) ?? []) {
        const repo = repos.get(folderKey(ri.root));
        const snapshot = repo && snapshotOf(repo);
        if (snapshot) out[ri.root] = snapshot;
      }
      return out;
    },
    onDirty(listener) {
      dirtyListeners.add(listener);
      return () => {
        dirtyListeners.delete(listener);
      };
    },
    reposUnder(rootKey) {
      return [...repos.values()]
        .filter((r) => isAncestorOf(rootKey, r.key))
        .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
        .map((r) => ({ key: r.key, root: r.root }));
    },
    stop() {
      stopped = true;
      for (const repo of repos.values()) cancelMetaRetry(repo);
      scheduler.stop();
      reconcileWatches();
    },
  };
}
