import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { watchDirWhilePresent } from '@conduit/node-support/watch-dir';
import { folderKey } from '@conduit/workspace/folder-key';
import { interrogateGit } from '@conduit/workspace/git-info';
import { isAncestorOf } from '@conduit/workspace/owning-session';
import { readRepoChanges } from '@conduit/workspace/project-info';
import type { RepoSnapshot } from '@conduit/workspace/protocol';
import type { GitInfo, Session } from '@conduit/workspace/types';
import { shouldIgnoreWatchPath } from '@conduit/workspace/watch-filter';
import { createRepoTracker } from '@conduit/workspace/workbench/repo-tracker';
import { isBroadWatchRoot } from '@conduit/workspace/workbench/watch-scope';
import { deniedUnder } from '../../network/remote-operations/git-guard';
import { stopwatch } from '../load-times';
import { gitPlace, permitted, type WindowScope } from './scope';
import { createSharedLocate } from './shared-locate';
import { createSharedReads, type Reader } from './shared-reads';

export interface ChangesDeps extends WindowScope {
  sessions(): readonly Session[];
  mergeRepoGit(rows: { sessionId: string; root: string; info: GitInfo }[]): void;
}

interface Client extends Reader {
  /** Its repositories by key, for each session it was told of. */
  held: Map<string, Map<string, string>>;
  shown: Set<string>;
  demand: Set<string>;
  live: readonly string[];
  /** Those of its live roots that are watched down to the last folder. */
  ready: Set<string>;
  dirty: (key: string | null) => void;
  delta(
    session: string,
    key: string,
    entry: Entry | undefined,
    fallback: string,
    git?: GitInfo,
  ): void;
  merge: ChangesDeps['mergeRepoGit'];
}
type Entry = RepoSnapshot | { removed: true };

/** One tracker for all clients with the same kind of Git, so that a change is read once however many look at it. */
function createSharedTracker() {
  const clients = new Set<Client>();
  // To the tracker each session of each client is one of its own.
  const sessions = new Map<string, { client: Client; id: string }>();
  let calling: Client | undefined;
  /** What the tracker says at once is an answer to this client alone. */
  function as(client: Client, run: () => void) {
    calling = client;
    try {
      run();
    } finally {
      calling = undefined;
    }
  }
  const holds = (client: Client, key: string) =>
    [...client.held.values()].some((repos) => repos.has(key));
  const readers = (root: string) => {
    const key = folderKey(root);
    return [...clients].filter((client) => holds(client, key) && client.may(root));
  };
  const reads = createSharedReads(readers);
  /** How long the last read of each repository took. */
  const took = new Map<string, number>();

  interface GitDir {
    onPath(key: string): void;
    onLost(): void;
    /** Whoever opens the watch has read the repository without one. */
    unread: boolean;
    watch?: { close(): void };
  }
  const gitDirs = new Map<string, GitDir>();
  /** Who may see the folder comes and goes while the tracker still wants it watched. */
  function rewatch() {
    for (const [dir, entry] of gitDirs) {
      const may = () => [...clients].some((client) => client.may(dir));
      if (!may()) {
        entry.watch?.close();
        entry.watch = undefined;
        entry.unread = true;
        continue;
      }
      const ignore = (rel: string) => shouldIgnoreWatchPath(`.git/${rel}`);
      // What changed between that read and the watch would go unseen. A folder that another watch
      // covered until now is not read again: that would cost a git status with every switch.
      const onReady = () => {
        if (entry.unread && may()) entry.onLost();
      };
      entry.watch ??= watchDirWhilePresent(dir, { recursive: true, ignore, onReady }, (_, name) => {
        if (!may()) return;
        if (name === null) return entry.onLost();
        if (!ignore(name)) entry.onPath(folderKey(path.join(dir, name)));
      });
    }
  }

  const tracker = createRepoTracker({
    readChanges: (root, opts) =>
      reads.run(
        root,
        'changes',
        async (owner) => {
          const elapsed = stopwatch();
          const read = await readRepoChanges(root, { ...opts, submodules: owner });
          const ms = elapsed();
          if (ms === null) took.delete(root);
          else took.set(root, Math.round(ms));
          return read;
        },
        (read) => !read.ok,
      ),
    interrogate: (root) =>
      reads.run(
        root,
        'info',
        () => interrogateGit(root, { skipDirty: true, log() {} }),
        (asked) => asked.failure !== undefined,
      ),
    isSessionVisible(key) {
      const at = sessions.get(key);
      return !!at?.client.shown.has(at.id);
    },
    wantsLines(key) {
      const at = sessions.get(key);
      return !!at?.client.demand.has(at.id);
    },
    watchGitDir(dir, onPath, onLost, found) {
      if (isBroadWatchRoot(dir, os.homedir())) return { close() {} };
      const entry: GitDir = { onPath, onLost, unread: found };
      gitDirs.set(dir, entry);
      rewatch();
      return {
        close() {
          gitDirs.delete(dir);
          entry.watch?.close();
        },
      };
    },
    async indexMtime(root) {
      const file = path.join(root, '.git', 'index');
      if (!readers(root).some((client) => client.may(file))) return 0;
      return fs.promises.stat(file).then(
        (s) => s.mtimeMs,
        () => 0,
      );
    },
    publish({ sessions: keys, git, key, root, snapshot }) {
      for (const client of clients) {
        if ((calling && client !== calling) || !client.may(root)) continue;
        const ids = keys.flatMap((k) => {
          const at = sessions.get(k);
          return at?.client === client ? [at.id] : [];
        });
        if (!ids.length) continue;
        const maySendInfo =
          reads.gave(root, 'info', client) && reads.gave(root, 'changes', client, true);
        const changes = reads.gave(root, 'changes', client) ? snapshot : undefined;
        if (!client.scope.owner) {
          const info = maySendInfo ? tracker.gitInfo(root) : undefined;
          for (const id of ids) client.delta(id, key, changes, root, info);
          continue;
        }
        if (git && maySendInfo)
          client.merge(ids.map((sessionId) => ({ sessionId, root, info: git })));
        if (changes) for (const id of ids) client.delta(id, key, changes, root);
      }
    },
    // Told below: here it would be only once the last client's last session has let go.
    removed(_key, root) {
      took.delete(root);
      reads.forget(root);
    },
    log() {},
    now: Date.now,
    setTimer: (fn, ms) => setTimeout(fn, ms),
    clearTimer: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
  });
  tracker.onDirty((key) => {
    for (const client of clients)
      if (key === null ? client === calling : holds(client, key)) client.dirty(key);
  });

  let last = 0;
  return function open(d: ChangesDeps, dirty: Client['dirty']) {
    const name = `${++last}:`;
    let closed = false;
    const may = (root: string, id?: string) => !closed && permitted(d, root, id);
    const names = (file: string, id: string) =>
      !closed && permitted(d, file, id, undefined, gitPlace);
    function filter(root: string, id: string, snapshot: RepoSnapshot) {
      if (d.owner) return snapshot;
      const denied = (rel: string) => deniedUnder(root, rel, (file) => names(file, id));
      return {
        ...snapshot,
        changes: snapshot.changes.filter(
          (c) => !denied(c.path) && (!c.origPath || !denied(c.origPath)),
        ),
      };
    }
    function gitForViewer(info: GitInfo, snapshot?: RepoSnapshot): GitInfo {
      const metadata = { ...info };
      delete metadata.dirty;
      if (
        snapshot?.refreshedAt &&
        !info.unborn &&
        (info.kind === 'branch' || info.kind === 'detached')
      )
        metadata.dirty = snapshot.changes.some(({ kind }) => kind !== 'U');
      return metadata;
    }
    const client: Client = {
      scope: d,
      may,
      held: new Map(),
      shown: new Set(),
      demand: new Set(),
      live: [],
      ready: new Set(),
      dirty,
      merge: d.mergeRepoGit,
      delta(sessionId, key, entry, fallback, git) {
        const s = d.sessions().find((s) => s.id === sessionId);
        const root = s?.repos?.find((r) => folderKey(r.root) === key)?.root ?? fallback;
        if (!s || !may(root, sessionId)) return;
        const snapshot =
          entry && !('removed' in entry) ? filter(root, sessionId, entry) : undefined;
        if (git) {
          const cached =
            !entry && reads.gave(root, 'changes', client)
              ? tracker.snapshotsFor(name + sessionId)[root]
              : undefined;
          const visible = snapshot ?? (cached && filter(root, sessionId, cached));
          client.merge([{ sessionId, root, info: gitForViewer(git, visible) }]);
        }
        const change = snapshot ?? entry;
        const readMs = took.get(root);
        if (change && client.shown.has(sessionId))
          d.emit({
            type: 'repoDelta',
            sessionId,
            full: false,
            repos: { [root]: change },
            ...(readMs !== undefined && { times: { accessMs: 0, readMs } }),
          });
      },
    };
    clients.add(client);

    function setRepos(id: string, repos: NonNullable<Session['repos']>) {
      const before = client.held.get(id);
      const now = new Map(repos.map((r) => [folderKey(r.root), r.root]));
      client.held.set(id, now);
      sessions.set(name + id, { client, id });
      tracker.setSessionRepos(name + id, repos);
      for (const [key, root] of before ?? [])
        if (!now.has(key)) client.delta(id, key, { removed: true }, root);
    }
    function drop(id: string) {
      client.held.delete(id);
      tracker.dropSession(name + id);
      sessions.delete(name + id);
    }
    function sync() {
      if (closed) return;
      const current = d.sessions();
      as(client, () => {
        for (const id of [...client.held.keys()]) if (!current.some((s) => s.id === id)) drop(id);
        for (const s of current)
          setRepos(
            s.id,
            (s.repos ?? []).filter((r) => may(r.root, s.id)),
          );
      });
      rewatch();
      // It joined after the read, or has other folders since: nobody checked that this one may have the result.
      const roots = new Set([...client.held.values()].flatMap((repos) => [...repos.values()]));
      for (const root of roots) if (reads.unchecked(root, client)) tracker.refreshNow(root);
    }
    const setLive = (roots: readonly string[]) => {
      client.live = roots;
      for (const root of client.ready) if (!roots.includes(root)) client.ready.delete(root);
      as(client, () => tracker.setLiveRoots([...new Set([...clients].flatMap((c) => c.live))]));
    };
    return {
      sync,
      show(ids: readonly string[]) {
        sync();
        client.shown = new Set(ids.filter((id) => client.held.has(id)));
        as(client, () => tracker.sessionShown([...client.shown].map((id) => name + id)));
        for (const sessionId of client.shown) {
          const repos = Object.fromEntries(
            Object.entries(tracker.snapshotsFor(name + sessionId))
              .filter(([root]) => may(root, sessionId) && reads.gave(root, 'changes', client))
              .map(([root, snapshot]) => [root, filter(root, sessionId, snapshot)]),
          );
          if (!d.owner)
            client.merge(
              Object.entries(repos).flatMap(([root, snapshot]) => {
                const git = reads.gave(root, 'info', client) && tracker.gitInfo(root);
                return git ? [{ sessionId, root, info: gitForViewer(git, snapshot) }] : [];
              }),
            );
          d.emit({ type: 'repoDelta', sessionId, full: true, repos });
        }
        tracker.visibilityChanged();
      },
      subscribe(ids: string[]) {
        client.demand = new Set(ids.filter((id) => d.sessions().some((s) => s.id === id)));
        tracker.linesDemandChanged();
      },
      refresh(id: string, root: string) {
        const session = d.sessions().find((s) => s.id === id);
        if (may(root, id) && session?.repos?.some((r) => r.root === root)) tracker.refreshNow(root);
      },
      watched: (key: string) => as(client, () => tracker.onWatchedPath(key)),
      lost: (folders: readonly string[]) => as(client, () => tracker.lostFolders(folders)),
      ready(root: string, unread: readonly string[]) {
        // What another client's watch saw all along is known. One that isn't ready either doesn't count:
        // the first of them to be ready has it read again.
        const seen = (folder: string) =>
          [...clients].some(
            (c) => c !== client && [...c.ready].some((r) => isAncestorOf(r, folderKey(folder))),
          );
        client.ready.add(root);
        const missed = unread.filter((folder) => !seen(folder));
        if (missed.length) as(client, () => tracker.lostFolders(missed));
      },
      setLive,
      focused: () => tracker.windowFocused(),
      background: (root: string) => tracker.backgroundRefreshState(root),
      turnEnded: (id: string) => tracker.sessionTurnEnded(name + id),
      close() {
        if (closed) return;
        closed = true;
        client.shown.clear();
        client.demand.clear();
        for (const id of [...client.held.keys()]) drop(id);
        setLive([]);
        clients.delete(client);
        tracker.visibilityChanged();
        rewatch();
      },
    };
  };
}

/** For the whole engine. This computer's own windows read with its person's Git settings, everyone else without. */
export function createChanges() {
  const [own, remote] = [createSharedTracker(), createSharedTracker()];
  return {
    locate: createSharedLocate(),
    open: (d: ChangesDeps, dirty: Client['dirty']) => (d.owner ? own : remote)(d, dirty),
  };
}
export type Changes = ReturnType<typeof createChanges>;
