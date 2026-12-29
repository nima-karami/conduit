import { describe, expect, it } from 'vitest';
import type { SessionView } from '../../../packages/workspace/contracts/server-protocol';
import type { RepoInfo } from '../../../packages/workspace/source-control/repo-scan';
import { AppSessionStore } from './app-session-store';

const view = (id: string, over: Partial<SessionView> = {}): SessionView => ({
  id,
  name: id,
  agentId: 'claude',
  home: '/work/A',
  roots: [],
  status: 'running',
  createdAt: 0,
  lastActiveAt: 0,
  attentionReason: null,
  completions: 0,
  runtime: { generation: 3, spawn: 'live', reportedStatus: null, lastSize: null },
  ...over,
});

const repos: RepoInfo[] = [
  { root: '/work/A', name: '.', folder: '/work/A', tag: 'home' },
  { root: '/work/A/sub', name: 'sub', folder: '/work/A', tag: 'nested' },
  { root: '/work/B', name: '.', folder: '/work/B', tag: 'attached' },
];
const clean = { kind: 'branch', branch: 'main', dirty: false } as const;

function storeWith(...ids: string[]) {
  const store = new AppSessionStore();
  store.applyServer((ids.length ? ids : ['s1']).map((id) => view(id)));
  const h = { store, calls: 0 };
  store.onChange(() => h.calls++);
  return h;
}

describe('AppSessionStore D39 overlay', () => {
  it('completions rising on a reporting program is one turnEnded', () => {
    const store = new AppSessionStore();
    store.applyServer([view('s1')]);

    expect(
      store.applyServer([
        view('s1', {
          completions: 1,
          runtime: {
            generation: 3,
            spawn: 'live',
            reportedStatus: { state: 'done' },
            lastSize: null,
          },
        }),
      ]),
    ).toEqual([{ sessionId: 's1', kind: 'turnEnded' }]);
  });

  it('completions rising with reportedStatus null emits nothing', () => {
    const store = new AppSessionStore();
    store.applyServer([view('s1')]);

    expect(store.applyServer([view('s1', { completions: 1 })])).toEqual([]);
  });

  it('running → exited emits turnEnded even without a report', () => {
    const store = new AppSessionStore();
    store.applyServer([view('s1')]);

    expect(store.applyServer([view('s1', { status: 'exited' })])).toEqual([
      { sessionId: 's1', kind: 'turnEnded' },
    ]);
  });

  it('a server restart (completions 5 → 0) emits nothing; then 0 → 1 with a report emits one', () => {
    const store = new AppSessionStore();
    store.applyServer([view('s1', { completions: 5 })]);
    const reporting = (completions: number): SessionView =>
      view('s1', {
        completions,
        runtime: {
          generation: 3,
          spawn: 'live',
          reportedStatus: { state: 'done' },
          lastSize: null,
        },
      });

    expect(store.applyServer([reporting(0)])).toEqual([]);
    expect(store.applyServer([reporting(1)])).toEqual([{ sessionId: 's1', kind: 'turnEnded' }]);
  });

  it('a new session emits added only', () => {
    const store = new AppSessionStore();

    expect(store.applyServer([view('s1', { completions: 1 })])).toEqual([
      { sessionId: 's1', kind: 'added', homeChanged: true, cwdChanged: false },
    ]);
  });

  it('a cwd change and a turn end in one list emit both diffs, folder diff first', () => {
    const store = new AppSessionStore();
    store.applyServer([view('s1')]);

    expect(
      store.applyServer([
        view('s1', {
          cwd: '/work/A/sub',
          completions: 1,
          runtime: {
            generation: 3,
            spawn: 'live',
            reportedStatus: { state: 'done' },
            lastSize: null,
          },
        }),
      ]),
    ).toEqual([
      { sessionId: 's1', kind: 'changed', homeChanged: false, cwdChanged: true },
      { sessionId: 's1', kind: 'turnEnded' },
    ]);
  });

  it('overlay wins over a snapshot carrying repo fields', () => {
    const { store } = storeWith();
    store.setRepos('s1', repos);
    store.pinRepo('s1', '/work/B');
    // A server must never send these; if one does, the app's own derivation still holds.
    const stray: SessionView = Object.assign(view('s1'), {
      activeRepoRoot: '/elsewhere',
      repos: [],
      repoPinned: false,
    });
    store.applyServer([stray]);
    expect(store.get('s1')?.activeRepoRoot).toBe('/work/B');
    expect(store.get('s1')?.repoPinned).toBe(true);
    expect(store.list()[0].repos).toEqual(repos);
    // With no overlay, server-sent repo fields are stripped rather than shown.
    store.applyServer([stray, Object.assign(view('s2'), { activeRepoRoot: '/elsewhere' })]);
    expect(store.get('s2')?.activeRepoRoot).toBeUndefined();
    expect(store.list().find((s) => s.id === 's2')?.activeRepoRoot).toBeUndefined();
  });

  it('vanished session drops overlay', () => {
    const { store } = storeWith();
    store.setRepos('s1', repos);
    store.setRepoGit('s1', { '/work/A': clean });
    const diffs = store.applyServer([]);
    expect(diffs).toEqual([
      { sessionId: 's1', kind: 'removed', homeChanged: false, cwdChanged: false },
    ]);
    expect(store.get('s1')).toBeUndefined();
    store.applyServer([view('s1')]);
    expect(store.get('s1')?.repos).toBeUndefined();
    expect(store.get('s1')?.repoGit).toBeUndefined();
  });

  it('diff flags homeChanged and cwdChanged', () => {
    const store = new AppSessionStore();
    expect(store.applyServer([view('s1', { cwd: '/work/A' }), view('s2')])).toEqual([
      { sessionId: 's1', kind: 'added', homeChanged: true, cwdChanged: true },
      { sessionId: 's2', kind: 'added', homeChanged: true, cwdChanged: false },
    ]);
    expect(store.applyServer([view('s1', { cwd: '/work/A' }), view('s2')])).toEqual([]);
    expect(
      store.applyServer([view('s1', { cwd: '/work/A/sub' }), view('s2', { home: '/work/B' })]),
    ).toEqual([
      { sessionId: 's1', kind: 'changed', homeChanged: false, cwdChanged: true },
      { sessionId: 's2', kind: 'changed', homeChanged: true, cwdChanged: false },
    ]);
    expect(
      store.applyServer([
        view('s1', { cwd: '/work/A/sub', roots: ['/work/B'] }),
        view('s2', { home: '/work/B' }),
      ]),
    ).toEqual([{ sessionId: 's1', kind: 'changed', homeChanged: false, cwdChanged: false }]);
  });

  it('a moved home re-resolves the opened-root fallback', () => {
    const { store } = storeWith();
    store.setRepos('s1', repos);
    expect(store.get('s1')?.activeRepoRoot).toBe('/work/A');
    store.applyServer([view('s1', { home: '/work/B' })]);
    expect(store.get('s1')?.activeRepoRoot).toBe('/work/B');
  });

  it('generationOf reads the server runtime; unknown is null', () => {
    const { store } = storeWith();
    expect(store.generationOf('s1')).toBe(3);
    store.applyServer([
      view('s1', {
        runtime: { generation: null, spawn: 'none', reportedStatus: null, lastSize: null },
      }),
    ]);
    expect(store.generationOf('s1')).toBeNull();
    expect(store.generationOf('nope')).toBeNull();
  });
});

describe('AppSessionStore repo state', () => {
  it('derives activeRepoRoot from repos with opened-root fallback', () => {
    const { store } = storeWith();
    store.setRepos('s1', repos);
    expect(store.get('s1')?.activeRepoRoot).toBe('/work/A');
    expect(store.get('s1')?.repoPinned).toBe(false);
  });

  it('auto-follow sets the active repo when unpinned', () => {
    const { store } = storeWith();
    store.setRepos('s1', repos);
    store.setAutoRepo('s1', '/work/B');
    expect(store.get('s1')?.activeRepoRoot).toBe('/work/B');
  });

  it('a pin holds the active repo across auto-follow until unpinned', () => {
    const { store } = storeWith();
    store.setRepos('s1', repos);
    store.pinRepo('s1', '/work/A/sub');
    expect(store.get('s1')?.repoPinned).toBe(true);
    store.setAutoRepo('s1', '/work/B');
    expect(store.get('s1')?.activeRepoRoot).toBe('/work/A/sub');
    store.unpinRepo('s1');
    expect(store.get('s1')?.repoPinned).toBe(false);
    expect(store.get('s1')?.activeRepoRoot).toBe('/work/B');
  });

  it('a deleted pinned repo falls back when repos refresh', () => {
    const { store } = storeWith();
    store.setRepos('s1', repos);
    store.pinRepo('s1', '/work/B');
    store.setRepos(
      's1',
      repos.filter((r) => r.root !== '/work/B'),
    );
    expect(store.get('s1')?.activeRepoRoot).not.toBe('/work/B');
    expect(store.get('s1')?.repoPinned).toBe(false);
  });

  it('setRepos emits on a tag-only change', () => {
    const h = storeWith();
    h.store.setRepos('s1', repos);
    h.calls = 0;
    h.store.setRepos('s1', [...repos]);
    expect(h.calls).toBe(0);
    h.store.setRepos('s1', [repos[0], { ...repos[1], tag: 'attached' }, repos[2]]);
    expect(h.calls).toBe(1);
    h.store.setRepos('s1', [
      repos[0],
      { ...repos[1], tag: 'attached' },
      { ...repos[2], folder: '/w' },
    ]);
    expect(h.calls).toBe(2);
  });

  it('setRepos returns true only when it emitted', () => {
    const h = storeWith();
    expect(h.store.setRepos('s1', repos)).toBe(true);
    expect(h.calls).toBe(1);
    expect(h.store.setRepos('s1', [...repos])).toBe(false);
    expect(h.calls).toBe(1);
    expect(h.store.setRepos('missing', repos)).toBe(false);
  });

  it('setRepoGit emits on a per-repo dirty change, not on an equal map', () => {
    const h = storeWith();
    h.store.setRepoGit('s1', { '/work/A': clean, '/work/B': clean });
    expect(h.calls).toBe(1);
    h.store.setRepoGit('s1', { '/work/A': { ...clean }, '/work/B': { ...clean } });
    expect(h.calls).toBe(1);
    h.store.setRepoGit('s1', { '/work/A': clean, '/work/B': { ...clean, dirty: true } });
    expect(h.calls).toBe(2);
    expect(h.store.get('s1')?.repoGit?.['/work/B']?.dirty).toBe(true);
    h.store.setRepoGit('s1', { '/work/A': clean });
    expect(h.calls).toBe(3);
    h.store.setRepoGit('s1', { '/work/A': clean, '/work/C': { kind: 'none' } });
    expect(h.calls).toBe(4);
    h.store.setRepoGit('s1', undefined);
    expect(h.calls).toBe(5);
    expect(h.store.get('s1')?.repoGit).toBeUndefined();
    h.store.setRepoGit('s1', undefined);
    expect(h.calls).toBe(5);
  });

  it('mergeRepoGit patches several sessions with a single emit and skips unchanged', () => {
    const h = storeWith('s1', 's2');
    h.store.setRepoGit('s1', { '/work/A': clean, '/work/X': clean });
    h.calls = 0;
    const before = h.store.get('s1')?.repoGit;
    h.store.mergeRepoGit([
      { sessionId: 's1', root: '/work/A', info: { ...clean, dirty: true } },
      { sessionId: 's2', root: '/work/B', info: clean },
      { sessionId: 'nope', root: '/work/Z', info: clean },
    ]);
    expect(h.calls).toBe(1);
    expect(h.store.get('s1')?.repoGit).not.toBe(before);
    expect(h.store.get('s1')?.repoGit?.['/work/A']?.dirty).toBe(true);
    expect(h.store.get('s1')?.repoGit?.['/work/X']).toEqual(clean);
    expect(h.store.get('s2')?.repoGit).toEqual({ '/work/B': clean });
    const after = h.store.get('s1')?.repoGit;
    h.store.mergeRepoGit([
      { sessionId: 's1', root: '/work/A', info: { ...clean, dirty: true } },
      { sessionId: 's2', root: '/work/B', info: { ...clean } },
    ]);
    expect(h.calls).toBe(1);
    expect(h.store.get('s1')?.repoGit).toBe(after);
    expect(h.store.get('nope')).toBeUndefined();
  });

  it('setRepos drops repoGit entries for repos that left the session', () => {
    const h = storeWith();
    h.store.setRepos('s1', repos);
    h.store.setRepoGit('s1', { '/work/A': clean, '/work/B': clean, '/work/gone': clean });
    h.calls = 0;
    expect(h.store.setRepos('s1', [...repos])).toBe(true);
    expect(h.calls).toBe(1);
    expect(Object.keys(h.store.get('s1')?.repoGit ?? {}).sort()).toEqual(['/work/A', '/work/B']);
    expect(h.store.setRepos('s1', [...repos])).toBe(false);
    expect(h.store.setRepos('s1', [repos[0]])).toBe(true);
    expect(Object.keys(h.store.get('s1')?.repoGit ?? {})).toEqual(['/work/A']);
  });
});

it('applies only the owning window’s repository fields and clears a dropped pin', () => {
  const h = storeWith('a', 'b');
  h.store.applyRepos(
    { a: { repos, repoPinned: true, pinnedRepoRoot: '/work/A' }, b: { repos } },
    (id) => id === 'a',
  );
  expect(h.store.get('a')?.repoPinned).toBe(true);
  expect(h.store.get('b')?.repos).toBeUndefined();
  h.store.applyRepos({ a: { repos } }, () => true);
  expect(h.store.get('a')?.pinnedRepoRoot).toBeUndefined();
  expect(h.calls).toBe(2);
});

it('detects a folder the session manager appended in place between snapshots', () => {
  const store = new AppSessionStore();
  const session = view('a');
  store.applyServer([{ ...session }]);
  session.roots.push('/work/B');
  expect(store.applyServer([{ ...session }])).toMatchObject([{ kind: 'changed', sessionId: 'a' }]);
});

it('keeps a repository event that arrives before the background session row', () => {
  const store = new AppSessionStore();
  store.applyRepos({ a: { repos, pinnedRepoRoot: '/work/A' } }, () => true);
  store.applyServer([view('a')]);
  expect(store.get('a')?.repos).toEqual(repos);
  expect(store.get('a')?.pinnedRepoRoot).toBe('/work/A');
});

it('replays the destination snapshot when a known session gains a different window owner', () => {
  const store = new AppSessionStore();
  let owner = 1;
  store.applyServer([view('a')]);
  store.applyRepos({ a: { repos } }, () => owner === 1, 1);
  store.applyRepos({ a: { repos: [], activeRepoRoot: '/new' } }, () => owner === 2, 2);
  expect(store.get('a')?.repos).toEqual(repos);
  owner = 2;
  expect(store.reconcileRepos()).toBe(true);
  expect(store.get('a')?.activeRepoRoot).toBe('/new');
  expect(store.reconcileRepos()).toBe(false);
});

describe('AppSessionStore after a restart of the server', () => {
  const after = (before: Partial<SessionView>, now: Partial<SessionView>) => {
    const store = new AppSessionStore();
    store.applyServer([view('s1', before)]);
    store.applyServer([view('s1', { busy: false, activityUnknown: true, ...now })]);
    return { store, shown: () => store.list()[0] };
  };

  it('keeps what was known until the server knows more', () => {
    const { store, shown } = after({ busy: true }, {});
    expect(shown().busy).toBe(true);
    store.applyServer([view('s1', { busy: false, activityUnknown: true })]);
    expect(shown().busy).toBe(true);
    expect(shown()).not.toHaveProperty('activityUnknown');
    store.applyServer([view('s1', { busy: false })]);
    expect(shown().busy).toBe(false);
  });

  it('keeps an agent idle that was idle', () => {
    expect(after({ busy: false }, {}).shown().busy).toBe(false);
  });

  it('keeps showing who waits for the person, with the words', () => {
    const text = { text: 'approve Bash' };
    const runtime = { ...view('s1').runtime, statusText: text, blockedStatusText: text };
    const { store, shown } = after({ attentionReason: 'blocked', runtime }, {});
    expect(shown()).toMatchObject({
      attentionReason: 'blocked',
      runtime: { statusText: text, blockedStatusText: text },
    });
    store.applyServer([view('s1')]);
    expect(shown().attentionReason).toBeNull();
  });

  it('shows a new reason at once', () => {
    const { shown } = after({ busy: true }, { attentionReason: 'stuck', stuckReason: 'Sign in' });
    expect(shown()).toMatchObject({ attentionReason: 'stuck', stuckReason: 'Sign in' });
  });

  it('keeps an agent running while the server still looks for its terminal', () => {
    const { store, shown } = after({ busy: true }, { status: 'stale' });
    expect(shown()).toMatchObject({ status: 'running', busy: true });
    store.applyServer([view('s1', { busy: false, activityUnknown: true })]);
    expect(shown()).toMatchObject({ status: 'running', busy: true });
  });

  it('shows an agent as stopped once the server knows that its terminal is gone', () => {
    const { store, shown } = after({ busy: true }, { status: 'stale' });
    store.applyServer([view('s1', { busy: false, status: 'stale' })]);
    expect(shown()).toMatchObject({ status: 'stale', busy: false });
  });

  it('keeps an agent stopped that was stopped', () => {
    expect(after({ status: 'stale' }, { status: 'stale' }).shown().status).toBe('stale');
  });

  it('shows an agent that ended as ended', () => {
    expect(after({ busy: true }, { status: 'exited' }).shown()).toMatchObject({
      status: 'exited',
      busy: false,
    });
  });

  it('keeps nothing of a program that ran before this one', () => {
    expect(after({ busy: true, status: 'exited' }, {}).shown().busy).toBe(false);
  });

  it('takes an older server at its word', () => {
    expect(after({ busy: true }, { activityUnknown: undefined }).shown().busy).toBe(false);
  });
});
