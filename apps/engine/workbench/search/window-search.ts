import fs from 'node:fs';
import os from 'node:os';

import { type GitListing, gitListedFiles } from '@conduit/git/git-listing';
import { ProjectWatcher } from '@conduit/node-support/workbench/project-watcher';
import {
  type SessionDiff,
  SessionFolderRuntime,
  type SessionFolderRuntimeDeps,
} from '@conduit/node-support/workbench/session-folder-runtime';
import type { ContentSearchResponse, SearchQuery } from '@conduit/workspace/content-search';
import { walkFilesAsync } from '@conduit/workspace/file-search';
import { folderKey } from '@conduit/workspace/folder-key';
import { isAncestorOf } from '@conduit/workspace/owning-session';
import type { HostToWebview, WebviewToHost } from '@conduit/workspace/protocol';
import { detectRepos, type RepoInfo, scanSessionRepos } from '@conduit/workspace/repo-scan';
import { presentRoots, sessionContains } from '@conduit/workspace/session-folders';
import type { Session } from '@conduit/workspace/types';
import { activeCwd } from '@conduit/workspace/workbench/active-cwd';
import { searchContentFs } from '@conduit/workspace/workbench/content-search-fs';
import { hostRealPathLeaf } from '@conduit/workspace/workbench/path-link-confine';
import { createPathLinkResolver } from '@conduit/workspace/workbench/path-link-resolver';
import { createProjectFileIndex } from '@conduit/workspace/workbench/project-file-index';
import { createRepoFileIndex } from '@conduit/workspace/workbench/repo-file-index';
import { createRepoScanScheduler } from '@conduit/workspace/workbench/repo-scan-scheduler';
import { isIndexScope, searchRootAllowed } from '@conduit/workspace/workbench/search-scope';
import { repository, withRemoteGit } from '../git/repository';
import { permitted, type WindowScope } from '../git/scope';
import { fileAccess, readableFiles } from './file-access';
import type { LocalProjectSearch } from './local-project-search';
import { searchMessages } from './messages';
import { createSourceIndex } from './source-index';

const FIRST_REPO_SCAN_WAIT_MS = 4_000;

export interface WindowSearchDeps extends WindowScope {
  localSearch?: LocalProjectSearch;
  pause?: import('../inspection').Pause;
  sessions(): readonly Session[];
  locate: typeof repository;
  setRepos(id: string, repos: RepoInfo[]): boolean;
  onReposChanged(): void;
  onFirstRepoScan?(): void;
  onWatchedPath(key: string): void;
  lostFolders(roots: string[]): void;
  rootReady(root: string, unread: readonly string[]): void;
  setLiveRoots(roots: string[]): void;
  createWatcher?: SessionFolderRuntimeDeps['createWatcher'];
  suspect: SessionFolderRuntimeDeps['suspect'];
  warn: (message: string) => void;
  linkLog?: Parameters<typeof createPathLinkResolver>[0]['log'];
  /** For the log: numbers only, a guest's project may be behind it. */
  note?: (what: string, counts: Record<string, number>) => void;
  search?: (
    root: string,
    query: SearchQuery,
    cancel: () => boolean,
    files: { abs: string; rel: string }[],
    person?: string,
  ) => Promise<ContentSearchResponse>;
  /** Whose client this is: the regex searches of one person take turns. */
  person?: string;
}
export function createWindowSearch(d: WindowSearchDeps) {
  let closed = false;
  const searchContent = d.search ?? searchContentFs;
  /** The app asks for all folders of a project at once, and only a few of a person's searches may wait. */
  let turn: Promise<unknown> = Promise.resolve();
  function inTurn<T>(run: () => T | Promise<T>): Promise<T> {
    const mine = turn.then(run);
    // The caller has the failure. The next search only waits for this one.
    turn = mine.catch(() => {});
    return mine;
  }
  const emit = (m: HostToWebview) => {
    if (!closed) d.emit(m);
  };
  const allowed = (file: string, id?: string) => !closed && permitted(d, file, id);
  const session = (id: string) => d.sessions().find((s) => s.id === id);
  const topLevel = async (dir: string, id?: string, canRead = allowed) => {
    if (!canRead(dir, id)) return '';
    const result = await d.locate(d, dir, id);
    return result.kind === 'repo' && canRead(result.top, id) ? result.top : '';
  };
  async function listGit(root: string): Promise<GitListing> {
    if (!allowed(root)) return { kind: 'failed' };
    if (d.owner) return gitListedFiles(root);
    const result = await repository(d, root);
    if (result.kind === 'none') return { kind: 'not-repo' };
    if (result.kind !== 'repo' || !allowed(root)) return { kind: 'failed' };
    return withRemoteGit(
      d,
      result.env,
      () => allowed(root) && allowed(result.top),
      () => gitListedFiles(root),
    );
  }
  const reposUnder = (key: string) => {
    const repos = new Map<string, string>();
    for (const s of d.sessions())
      for (const { root } of s.repos ?? []) {
        const k = folderKey(root);
        if (isAncestorOf(key, k) && allowed(root, s.id)) repos.set(k, root);
      }
    return [...repos].sort(([a], [b]) => a.localeCompare(b)).map(([key, root]) => ({ key, root }));
  };
  const shared = d.owner ? d.localSearch?.open() : undefined;
  const repoIndex =
    shared?.repoIndex ??
    createRepoFileIndex({
      listRepo: async (root) => {
        if (!allowed(root)) return null;
        const listing = await listGit(root);
        return listing.kind === 'listed'
          ? listing.rels
          : listing.kind === 'not-repo'
            ? 'not-repo'
            : null;
      },
      walkLoose: (root, prune, cap) =>
        allowed(root) ? walkFilesAsync(root, cap, prune) : Promise.resolve([]),
    });
  const cachedListing =
    shared?.listing ??
    createProjectFileIndex({
      listGit,
      walk: (root, cap) => walkFilesAsync(root, cap),
      repoIndex,
      reposUnder,
    });
  let live: readonly string[] = [];
  const listing: typeof cachedListing = (root, opts) => {
    // The tracker invalidates a watched repo on the path event, before the debounce.
    // Without a recursive watch an explicit refresh is our only evidence of a change.
    if (opts?.fresh) {
      repoIndex.invalidateLoose();
      for (const { key } of reposUnder(folderKey(root)))
        if (!live.some((parent) => isAncestorOf(parent, key))) repoIndex.invalidateRepo(key);
    }
    return cachedListing(root, shared ? { ...opts, repos: reposUnder(folderKey(root)) } : opts);
  };
  const source = createSourceIndex(listing, reposUnder, allowed, emit, d);
  const generations = new Map<string, symbol>();

  const scheduled = new Set<string>();
  const postponed = new Set<string>();
  const deferred = new Map<string, Extract<WebviewToHost, { type: 'indexProject' }>>();
  let project: Extract<WebviewToHost, { type: 'requestProject' }> | undefined;
  let visible: Set<string> | undefined;
  const scanner = createRepoScanScheduler({
    async scan(id) {
      const scan = async (s: Session) => {
        await d.pause?.('scan');
        const canRead = shared ? (root: string) => permitted(d, root, id) : allowed;
        return scanSessionRepos(s, {
          async detect(root) {
            if (!canRead(root, id)) return [];
            const found = await detectRepos(root);
            if (d.owner) return found;
            const visible = [];
            for (const repo of found) if (await topLevel(repo.root, id)) visible.push(repo);
            return visible;
          },
          enclosing: (root) => topLevel(root, id, canRead),
        });
      };
      if (shared) return shared.scan(id, () => session(id), scan);
      const s = session(id);
      return s ? scan(s) : [];
    },
    apply(id, repos) {
      const current = session(id);
      if (closed || !current) return;
      const first = current.repos === undefined;
      if (
        d.setRepos(
          id,
          repos.filter((r) => allowed(r.root, id)),
        )
      ) {
        shared?.retain(d.sessions(), d.roots());
        d.onReposChanged();
        folders.reposChanged();
        source.sync();
        signal();
      }
      if (first) d.onFirstRepoScan?.();
    },
    onError() {
      emit({ type: 'error', message: 'Could not scan repositories.' });
    },
  });
  function schedule(id: string, force = false, changed = true) {
    if (closed) return;
    if (changed) shared?.changed(id);
    if (!force && visible && !visible.has(id) && session(id)?.repos !== undefined) {
      postponed.add(id);
      return;
    }
    postponed.delete(id);
    scheduled.add(id);
    scanner.schedule(id);
  }

  function waitForFirstRepos(ids: readonly string[], bounded = true) {
    const pending = ids.filter((id) => {
      const current = session(id);
      return current !== undefined && current.repos === undefined;
    });
    if (!pending.length) return null;
    for (const id of pending) if (!scanner.hasPending(id)) schedule(id, true, false);
    const scans = Promise.all(pending.map((id) => scanner.ready(id))).then((outcomes) =>
      outcomes.every(Boolean) ? ('ready' as const) : ('failed' as const),
    );
    if (!bounded) return scans;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const limit = new Promise<'pending'>((resolve) => {
      timer = setTimeout(() => resolve('pending'), FIRST_REPO_SCAN_WAIT_MS);
    });
    return Promise.race([scans, limit]).finally(() => clearTimeout(timer));
  }
  let timer: ReturnType<typeof setTimeout> | undefined;

  function signal() {
    if (timer || closed) return;
    timer = setTimeout(() => {
      timer = undefined;
      emit({ type: 'fileIndexChanged' });
    }, 250);
  }
  function invalidate(key: string | null) {
    if (key === null) repoIndex.invalidateLoose();
    else repoIndex.invalidateRepo(key);
    signal();
  }
  let warned = false;
  const folders = new SessionFolderRuntime({
    store: { get: session, list: () => [...d.sessions()] },
    visibleSessionIds: () => [...(visible ?? [])],
    scheduleRepoScan: schedule,
    suspect: d.suspect,
    dropResolutionsForRoot: source.drop,
    isWindowSuspended: () =>
      !!visible && (!visible.size || (!!project?.sessionId && !visible.has(project.sessionId))),
    log(level) {
      if (level === 'warn') d.warn('Folder watch needs a recheck.');
    },
    broadcastFsChanged(fire) {
      const changed = fire.folders.filter((f) => allowed(f));
      if (!changed.length) return;
      invalidate(null);
      const dirs = fire.dirs?.filter((dir) => allowed(dir));
      emit({ type: 'fsChanged', root: changed[0], folders: changed, ...(dirs && { dirs }) });
    },
    createWatcher(onFire, onSuspect) {
      const watcher =
        d.createWatcher?.(onFire, onSuspect) ??
        new ProjectWatcher(onFire, {
          onSuspect,
          onWatchLimit() {
            if (warned) return;
            warned = true;
            emit({
              type: 'error',
              message:
                'Conduit ran out of file watchers (inotify limit). Live refresh is off for some folders; raise fs.inotify.max_user_watches to fix.',
            });
          },
          onPath: d.onWatchedPath,
          onLost: (roots) => d.lostFolders([...roots]),
          onReady: d.rootReady,
          onLive: (roots) => {
            live = roots;
            d.setLiveRoots([...roots]);
          },
        });
      return {
        setFolders: (roots) => watcher.setFolders(roots.filter((f) => allowed(f))),
        stop: () => watcher.stop(),
      };
    },
  });
  const previous = new Map<string, { home: string; cwd?: string; roots: string[] }>();
  function sync() {
    if (closed) return;
    const diffs: SessionDiff[] = [];
    const removed = new Set(previous.keys());
    for (const { id, home, cwd, roots } of d.sessions()) {
      removed.delete(id);
      const prior = previous.get(id);
      const homeChanged = prior?.home !== home;
      const cwdChanged = prior?.cwd !== cwd;
      if (
        !prior ||
        homeChanged ||
        cwdChanged ||
        prior.roots.length !== roots.length ||
        roots.some((r, i) => r !== prior.roots[i])
      ) {
        diffs.push({ sessionId: id, kind: prior ? 'changed' : 'added', homeChanged, cwdChanged });
        previous.set(id, { home, cwd, roots: [...roots] });
      }
    }
    for (const id of removed) {
      previous.delete(id);
      if (project?.sessionId === id) {
        folders.windowClosed(0);
        project = undefined;
      }
      diffs.push({ sessionId: id, kind: 'removed', homeChanged: false, cwdChanged: false });
    }
    folders.applied(diffs);
    folders.visibilityChanged();
    for (const id of scheduled)
      if (!session(id)) {
        scanner.forget(id);
        scheduled.delete(id);
        postponed.delete(id);
      }
    for (const root of deferred.keys()) if (!allowed(root)) deferred.delete(root);

    if (shared) shared.retain(d.sessions(), d.roots());
    else
      repoIndex.retain(
        new Set(d.roots().map(folderKey)),
        new Set(
          d
            .sessions()
            .flatMap((s) => s.repos ?? [])
            .map((r) => folderKey(r.root)),
        ),
      );
    source.sync();
  }
  function links(id?: string) {
    const platform = process.platform === 'win32' ? 'win32' : 'posix';
    const safe = (file: string) => allowed(file, id);
    return createPathLinkResolver({
      getSession: session,
      gitRoot: async (s) => (await topLevel(activeCwd(s), id)) || activeCwd(s),
      fileIndex: async (root) => {
        if (!safe(root)) return { files: [], coveredRoots: [] };
        const meta = await listing(root);
        return {
          files: meta.files,
          coveredRoots: meta.covered.filter(safe),
        };
      },
      stat: async (file) =>
        safe(file)
          ? fs.promises.stat(file).then(
              (s) => (s.isDirectory() ? ('dir' as const) : ('file' as const)),
              () => null,
            )
          : null,
      topLevel: (dir) => topLevel(dir, id),
      homeDir: os.homedir().replaceAll('\\', '/'),
      realPathLeaf: hostRealPathLeaf(platform),
      log: d.linkLog ?? { warn() {}, debug() {} },
      platform,
      caseSensitive: process.platform === 'linux',
    });
  }
  async function search(m: Extract<WebviewToHost, { type: 'searchFiles' | 'contentSearch' }>) {
    const { root, sessionId } = m;
    const valid = () => {
      const s = session(sessionId);
      return !!s && searchRootAllowed(s, root) && allowed(root, sessionId);
    };
    if (!valid() || !isIndexScope(m.scope)) {
      if (m.type === 'searchFiles') emit({ type: 'searchResults', root, results: [] });
      else
        emit({
          type: 'contentSearchResults',
          requestId: m.requestId,
          root,
          results: [],
          truncated: false,
          error: 'Search refused: not a folder or repo of this session.',
        });
      return;
    }
    const key = m.type + folderKey(root);
    const token = Symbol();
    generations.set(key, token);
    const cancelled = () => closed || generations.get(key) !== token || !valid();
    try {
      const meta = await listing(root, {
        scope: m.scope,
        fresh: m.type === 'searchFiles' && m.fresh === true,
      });
      if (cancelled()) return;
      const canRead = await fileAccess(d, sessionId);
      const files = await readableFiles(meta.files, (f) => f.abs, canRead, cancelled);
      if (cancelled()) return;
      if (m.type === 'searchFiles') {
        emit({ type: 'searchResults', root, results: files });
        return;
      }
      const run = async (): Promise<ContentSearchResponse> =>
        cancelled()
          ? { files: [], truncated: true }
          : searchContent(root, m.query, cancelled, files, d.person);
      const result = await (m.query.regex ? inTurn(run) : run());
      if (cancelled()) return;
      const hits = await readableFiles(result.files, (f) => f.abs, canRead, cancelled);
      if (cancelled()) return;
      const truncatedBy = result.truncatedBy ?? (meta.capped ? 'limit' : undefined);
      emit({
        type: 'contentSearchResults',
        requestId: m.requestId,
        root,
        results: hits,
        truncated: result.truncated || meta.capped,
        ...(truncatedBy ? { truncatedBy } : {}),
        error: result.error,
      });
    } catch (error) {
      if (!cancelled() && m.type === 'searchFiles') {
        emit({ type: 'searchResults', root, results: [] });
        emit({ type: 'error', message: 'File search failed.' });
      }
      if (!cancelled() && m.type === 'contentSearch')
        emit({
          type: 'contentSearchResults',
          requestId: m.requestId,
          root,
          results: [],
          truncated: false,
          error: error instanceof Error ? error.message : String(error),
        });
    } finally {
      if (generations.get(key) === token) generations.delete(key);
    }
  }
  function request(m: Extract<WebviewToHost, { type: 'requestProject' }>) {
    if (!allowed(m.path, m.sessionId)) return;
    project = m;
    if (m.auto && m.sessionId && visible && !visible.has(m.sessionId)) return;
    folders.requestProject(m.path, m.sessionId, 0, !m.auto);
  }
  async function index(m: Extract<WebviewToHost, { type: 'indexProject' }>) {
    if (m.incremental) await d.pause?.('topup');
    if (!allowed(m.root)) return;
    const owners = d.sessions().filter((s) => sessionContains(s, m.root));
    if (visible && owners.length && !owners.some((s) => visible?.has(s.id))) {
      deferred.set(m.root, m);
      return Promise.resolve();
    }
    deferred.delete(m.root);
    return source.index(m.root, m.seeds ?? [], m.incremental);
  }
  function show(ids: readonly string[]) {
    const arrived = ids.filter((id) => !visible?.has(id));
    const returned = new Set(visible ? arrived : []);
    const shown = arrived.flatMap((id) => {
      const s = session(id);
      return s ? [s.home, ...presentRoots(s)].filter((f) => allowed(f, id)) : [];
    });
    visible = new Set(ids);
    if (shown.length) emit({ type: 'fsChanged', root: shown[0], folders: [...new Set(shown)] });
    sync();
    if (project) request(project);
    for (const m of [...deferred.values()]) void index(m);
    // Nothing watched a hidden session, so an earlier scan says nothing about it now.
    for (const id of ids)
      if (returned.has(id)) schedule(id);
      else if (postponed.has(id) || session(id)?.repos === undefined) schedule(id, false, false);
  }
  async function resolvePath(m: Extract<WebviewToHost, { type: 'resolvePathToken' }>) {
    const { sessionId, requestId } = m;
    const safe = (file: string) => allowed(file, sessionId);
    try {
      const reply = await links(sessionId).resolve(sessionId, m.tokens);
      if (
        !reply.roots.every((r) => safe(r.abs)) ||
        (reply.cwd && !safe(reply.cwd)) ||
        reply.results.some((r) =>
          r.candidates.some((c) => !safe(c.absPath) || (c.repoRoot && !safe(c.repoRoot))),
        )
      )
        throw Error('No access');
      emit({ type: 'resolvePathTokenResult', sessionId, requestId, ...reply });
    } catch {
      emit({
        type: 'resolvePathTokenResult',
        sessionId,
        requestId,
        cwd: '',
        rootsSig: '',
        roots: [],
        results: [],
      });
    }
  }
  function post(raw: unknown): Promise<void> | null {
    const parsed = searchMessages.safeParse(raw);
    if (!parsed.success) return null;
    const m = parsed.data;
    if (closed) return null;
    switch (m.type) {
      case 'requestProject':
        request(m);
        return Promise.resolve();
      case 'searchFiles':
      case 'contentSearch':
        return search(m);
      case 'indexProject':
        return index(m);
      case 'resolveModule':
        return source.resolve(m, session(m.sessionId)?.home);
      case 'pathExists':
        return links()
          .probe(m.path)
          .then((kind) => {
            if (allowed(m.path))
              emit({
                type: 'pathExistsResult',
                path: m.path,
                exists: kind !== null,
                isDir: kind === 'dir',
              });
          });
      case 'resolvePathToken':
        return resolvePath(m);
      default:
        return null;
    }
  }
  function close() {
    closed = true;
    clearTimeout(timer);
    for (const id of scheduled) scanner.forget(id);
    folders.stop();
    shared?.close();
    generations.clear();
    source.close();
  }
  return {
    post,
    listing,
    waitForFirstRepos,
    sync,
    show,
    close,
    invalidate,
    indexRoots: source.roots,
    status: (id: string) => ({
      visible: visible?.has(id) ?? false,
      scanDeferred: postponed.has(id),
    }),
  };
}
