import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import * as listing from '@conduit/git/git-listing';
import * as watchers from '@conduit/node-support/watch-dir';
import type { FsFire } from '@conduit/node-support/workbench/project-watcher';
import type { Session } from '@conduit/workspace/types';
import { expect, it, vi } from 'vitest';
import { testTempDir } from '../../../../test/helpers/temp-roots';
import { repository } from '../git/repository';
import { createLocalProjectSearch } from './local-project-search';
import { createWindowSearch } from './window-search';

it('a closed client stops its search and its watchers', async () => {
  const root = testTempDir('search-'),
    emit = vi.fn(),
    close = vi.fn();
  let cancelled: () => boolean = () => false;
  let finish = () => {};
  const hold = new Promise<void>((r) => {
    finish = r;
  });
  const started = vi.fn();
  const window = createWindowSearch({
    locate: repository,
    owner: false,
    sessions: () => [
      {
        id: 's',
        name: 's',
        agentId: 'agent',
        home: root,
        roots: [],
        status: 'running',
        createdAt: 0,
        lastActiveAt: 0,
      },
    ],
    suspect: vi.fn(),
    warn: vi.fn(),
    setRepos: vi.fn(),
    onReposChanged: vi.fn(),
    onWatchedPath: vi.fn(),
    lostFolders: vi.fn(),
    rootReady: vi.fn(),
    setLiveRoots: vi.fn(),
    roots: () => [root],
    allow: () => true,
    emit,
    createWatcher: () => ({ setFolders: vi.fn(), stop: close }),
    search: async (_root, _query, check) => {
      cancelled = check;
      started();
      await hold;
      return { files: [], truncated: false };
    },
  });
  window.show(['s']);
  const job = window.post({
    type: 'contentSearch',
    sessionId: 's',
    requestId: 1,
    root,
    query: { text: 'a' },
  });
  await vi.waitFor(() => expect(started).toHaveBeenCalled());
  const closing = window.close();
  expect(cancelled()).toBe(true);
  finish();
  await job;
  await closing;
  expect(close).toHaveBeenCalledOnce();
  expect(emit.mock.calls.some(([m]) => m.type === 'contentSearchResults')).toBe(false);
});
it('a new query cancels only its own window’s earlier query and suppresses its late result', async () => {
  const root = testTempDir('supersede-');
  const emit = vi.fn();
  let finish = () => {};
  const hold = new Promise<void>((r) => {
    finish = r;
  });
  let stopped = () => false;
  const started = vi.fn();
  const window = createWindowSearch({
    locate: repository,
    owner: false,
    sessions: () => [
      {
        id: 's',
        name: 's',
        agentId: 'agent',
        home: root,
        roots: [],
        status: 'running',
        createdAt: 0,
        lastActiveAt: 0,
      },
    ],
    roots: () => [root],
    allow: () => true,
    emit,
    suspect: vi.fn(),
    warn: vi.fn(),
    setRepos: vi.fn(),
    onReposChanged: vi.fn(),
    onWatchedPath: vi.fn(),
    lostFolders: vi.fn(),
    rootReady: vi.fn(),
    setLiveRoots: vi.fn(),
    createWatcher: () => ({ setFolders: vi.fn(), stop: vi.fn() }),
    search: async (_, q, cancel) => {
      if (q.text === 'one') {
        stopped = cancel;
        started();
        await hold;
      }
      return { files: [], truncated: false };
    },
  });
  const send = (requestId: number, text: string) =>
    window.post({ type: 'contentSearch', root, sessionId: 's', requestId, query: { text } });
  try {
    const first = send(1, 'one');
    await vi.waitFor(() => expect(started).toHaveBeenCalled());
    await send(2, 'two');
    expect(stopped()).toBe(true);
    finish();
    await first;
    expect(emit).toHaveBeenCalledOnce();
    expect(emit).toHaveBeenCalledWith(expect.objectContaining({ requestId: 2 }));
  } finally {
    finish();
    window.close();
  }
});

it('drops hidden or revoked watches and suppresses a search completed after revocation', async () => {
  const root = testTempDir('search-revoke-');
  let allowed = true;
  const setFolders = vi.fn(),
    emit = vi.fn(),
    warn = vi.fn();
  const client = createWindowSearch({
    locate: repository,
    owner: false,
    allow: () => allowed,
    roots: () => [root],
    emit,
    warn,
    sessions: () => [
      {
        id: 's',
        name: 's',
        agentId: 'agent',
        home: root,
        roots: [],
        status: 'running',
        createdAt: 0,
        lastActiveAt: 0,
      },
    ],
    createWatcher: () => ({ setFolders, stop: vi.fn() }),
    suspect: vi.fn(),
    setRepos: vi.fn(),
    onReposChanged: vi.fn(),
    onWatchedPath: vi.fn(),
    lostFolders: vi.fn(),
    rootReady: vi.fn(),
    setLiveRoots: vi.fn(),
    search: async (_, __, cancel) => {
      allowed = false;
      client.sync();
      expect(cancel()).toBe(true);
      return { files: [], truncated: false };
    },
  });
  await client.post({ type: 'requestProject', sessionId: 's', path: root });
  try {
    client.show(['s']);
    expect(setFolders).toHaveBeenLastCalledWith([root]);
    client.show([]);
    expect(setFolders).toHaveBeenLastCalledWith([]);
    client.show(['s']);
    expect(setFolders).toHaveBeenLastCalledWith([root]);
    await client.post({
      type: 'contentSearch',
      root,
      sessionId: 's',
      requestId: 1,
      query: { text: 'hello' },
    });
    expect(allowed).toBe(false);
    expect(setFolders).toHaveBeenLastCalledWith([]);
    expect(emit.mock.calls.some(([m]) => m.type === 'contentSearchResults')).toBe(false);
  } finally {
    client.close();
  }
});

it('reports lost folders, watcher exhaustion and a failed file search to the window', async () => {
  const root = testTempDir('watch-'),
    emit = vi.fn(),
    lostFolders = vi.fn();
  const watcher = vi.spyOn(watchers, 'watchDir').mockReturnValue({ close: vi.fn() });
  const list = vi.spyOn(listing, 'gitListedFiles').mockRejectedValue(Error('local detail'));
  const client = createWindowSearch({
    locate: repository,
    owner: true,
    allow: () => true,
    roots: () => [root],
    emit,
    warn: vi.fn(),
    sessions: () => [
      {
        id: 's',
        name: 's',
        agentId: 'a',
        home: root,
        roots: [],
        repos: [],
        status: 'running',
        createdAt: 0,
        lastActiveAt: 0,
      },
    ],
    suspect: vi.fn(),
    setRepos: vi.fn(),
    onReposChanged: vi.fn(),
    onWatchedPath: vi.fn(),
    lostFolders,
    rootReady: vi.fn(),
    setLiveRoots: vi.fn(),
  });
  try {
    client.show(['s']);
    const opts = watcher.mock.calls[0][1];
    watcher.mock.calls[0][2]('rename', null);
    expect(lostFolders).toHaveBeenCalledWith([root]);
    opts?.onLimit?.(Error('limit'));
    opts?.onLimit?.(Error('limit'));
    expect(emit.mock.calls.filter(([m]) => m.type === 'error')).toEqual([
      [{ type: 'error', message: expect.stringMatching(/watchers/i) }],
    ]);
    await client.post({ type: 'searchFiles', sessionId: 's', root, query: '' });
    expect(emit).toHaveBeenCalledWith({ type: 'searchResults', root, results: [] });
    expect(emit).toHaveBeenCalledWith({ type: 'error', message: 'File search failed.' });
  } finally {
    client.close();
    watcher.mockRestore();
    list.mockRestore();
  }
});

it('shares three session scans and a project listing across three local windows', async () => {
  const base = testTempDir('shared-search-');
  const sessions: Session[] = ['one', 'two', 'three'].map((id) => {
    const home = join(base, id);
    mkdirSync(join(home, '.git'), { recursive: true });
    return {
      id,
      name: id,
      agentId: 'agent',
      home,
      roots: [],
      status: 'running',
      createdAt: 0,
      lastActiveAt: 0,
    };
  });
  const root = sessions[0].home;
  const scan = vi.fn(async () => {});
  const listGit = vi.fn(async () => ({ kind: 'listed' as const, rels: ['listed.ts'] }));
  const localSearch = createLocalProjectSearch(listGit);
  const windows = Array.from({ length: 3 }, () => {
    const emit = vi.fn();
    const setRepos = vi.fn(() => true);
    const search = createWindowSearch({
      locate: repository,
      owner: true,
      localSearch,
      pause: scan,
      sessions: () => sessions,
      roots: () => sessions.map((s) => s.home),
      allow: () => true,
      emit,
      suspect: vi.fn(),
      warn: vi.fn(),
      setRepos,
      onReposChanged: vi.fn(),
      onWatchedPath: vi.fn(),
      lostFolders: vi.fn(),
      rootReady: vi.fn(),
      setLiveRoots: vi.fn(),
      createWatcher: () => ({ setFolders: vi.fn(), stop: vi.fn() }),
    });
    return { search, emit, setRepos };
  });
  try {
    for (const { search, setRepos } of windows) {
      search.show(sessions.map((s) => s.id));
      await vi.waitFor(() => expect(setRepos).toHaveBeenCalledTimes(3));
    }
    expect(scan).toHaveBeenCalledTimes(3);
    await Promise.all(
      windows.map(({ search }) =>
        search.post({
          type: 'searchFiles',
          sessionId: 'one',
          root,
          query: '',
        }),
      ),
    );
    expect(listGit).toHaveBeenCalledExactlyOnceWith(root);
    for (const { emit } of windows)
      expect(emit).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'searchResults',
          root,
          results: [{ abs: `${root}/listed.ts`, rel: 'listed.ts' }],
        }),
      );
  } finally {
    for (const { search } of windows) search.close();
  }
});

it('runs a deferred repository scan when its hidden session is shown', async () => {
  const home = testTempDir('deferred-repos-');
  mkdirSync(join(home, '.git'));
  const s: Session = {
    id: 's',
    name: 's',
    agentId: 'agent',
    home,
    roots: [],
    repos: [],
    status: 'running',
    createdAt: 0,
    lastActiveAt: 0,
  };
  let onFire!: (fire: FsFire) => void;
  const setRepos = vi.fn();
  const search = createWindowSearch({
    owner: true,
    locate: repository,
    sessions: () => [s],
    roots: () => [home],
    emit: vi.fn(),
    allow: () => true,
    suspect: vi.fn(),
    warn: vi.fn(),
    setRepos,
    onReposChanged: vi.fn(),
    onWatchedPath: vi.fn(),
    lostFolders: vi.fn(),
    rootReady: vi.fn(),
    setLiveRoots: vi.fn(),
    createWatcher(fire) {
      onFire = fire;
      return { setFolders: vi.fn(), stop: vi.fn() };
    },
  });
  try {
    search.show([]);
    onFire({ root: home, folders: [home] });
    expect(search.status(s.id).scanDeferred).toBe(true);
    expect(setRepos).not.toHaveBeenCalled();
    search.show([s.id]);
    await vi.waitFor(() =>
      expect(setRepos).toHaveBeenCalledWith(s.id, [
        expect.objectContaining({ root: home.replaceAll('\\', '/'), tag: 'home' }),
      ]),
    );
    expect(search.status(s.id).scanDeferred).toBe(false);
  } finally {
    search.close();
  }
});

async function scanWindows(
  test: (fixture: {
    home: string;
    open: () => {
      changed(): void;
      look(): Promise<void> | null;
      show(ids: string[]): void;
      repos: ReturnType<typeof vi.fn>;
    };
    scan: ReturnType<typeof vi.fn>;
  }) => Promise<void>,
) {
  const home = testTempDir('scan-epoch-');
  const session: Session = {
    id: 's',
    name: 's',
    agentId: 'agent',
    home,
    roots: [],
    status: 'running',
    createdAt: 0,
    lastActiveAt: 0,
  };
  const localSearch = createLocalProjectSearch();
  const scan = vi.fn(async () => {});
  const close: Array<() => void> = [];
  function open() {
    const repos = vi.fn();
    let changed!: (fire: FsFire) => void;
    const search = createWindowSearch({
      owner: true,
      localSearch,
      locate: repository,
      pause: scan,
      sessions: () => [session],
      roots: () => [home],
      emit: vi.fn(),
      allow: () => true,
      suspect: vi.fn(),
      warn: vi.fn(),
      setRepos: repos,
      onReposChanged: vi.fn(),
      onWatchedPath: vi.fn(),
      lostFolders: vi.fn(),
      rootReady: vi.fn(),
      setLiveRoots: vi.fn(),
      createWatcher(fire) {
        changed = fire;
        return { setFolders: vi.fn(), stop: vi.fn() };
      },
    });
    search.show([session.id]);
    close.push(search.close);
    return {
      changed: () => changed({ root: home, folders: [home] }),
      show: search.show,
      look: () =>
        search.post({ type: 'requestProject', sessionId: session.id, path: home, auto: true }),
      repos,
    };
  }
  try {
    await test({ home, open, scan });
  } finally {
    for (const stop of close) stop();
  }
}

it('does not use another window’s older scan for a new filesystem event', async () => {
  await scanWindows(async ({ home, open, scan }) => {
    const a = open();
    const b = open();
    await vi.waitFor(() => {
      expect(a.repos).toHaveBeenCalledExactlyOnceWith('s', []);
      expect(b.repos).toHaveBeenCalledExactlyOnceWith('s', []);
    });
    a.changed();
    await vi.waitFor(() => expect(a.repos).toHaveBeenCalledTimes(2));
    expect(scan).toHaveBeenCalledTimes(2);
    mkdirSync(join(home, '.git'));
    b.changed();
    a.changed();
    await vi.waitFor(() => {
      const expected = [expect.objectContaining({ root: home.replaceAll('\\', '/'), tag: 'home' })];
      expect(b.repos).toHaveBeenLastCalledWith('s', expected);
      expect(a.repos).toHaveBeenLastCalledWith('s', expected);
    });
    expect(scan).toHaveBeenCalledTimes(3);
  });
});

it('reuses the most recent scan when a window opens without a filesystem event', async () => {
  await scanWindows(async ({ open, scan }) => {
    const a = open();
    await vi.waitFor(() => expect(a.repos).toHaveBeenCalledTimes(1));
    a.changed();
    await vi.waitFor(() => expect(a.repos).toHaveBeenCalledTimes(2));
    const b = open();
    await b.look();
    await vi.waitFor(() => expect(b.repos).toHaveBeenCalledExactlyOnceWith('s', []));
    expect(scan).toHaveBeenCalledTimes(2);
  });
});

it('reads the repositories again when a hidden session is shown, which held no watch', async () => {
  await scanWindows(async ({ home, open }) => {
    const a = open();
    await vi.waitFor(() => expect(a.repos).toHaveBeenCalledExactlyOnceWith('s', []));
    a.show([]);
    mkdirSync(join(home, '.git'));
    a.show(['s']);
    await vi.waitFor(() =>
      expect(a.repos).toHaveBeenLastCalledWith('s', [
        expect.objectContaining({ root: home.replaceAll('\\', '/'), tag: 'home' }),
      ]),
    );
  });
});
