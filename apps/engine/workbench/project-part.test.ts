import type { AccessCheck, Principal } from '@conduit/protocol/network/access';
import type { SessionView } from '@conduit/workspace/contracts/server-protocol';
import { afterEach, expect, it, vi } from 'vitest';
import { testTempDir } from '../../../test/helpers/temp-roots';
import { createChanges } from './git/changes';
import type { createWindowProject as Create } from './git/window-project';
import { createHost } from './host';
import { hostDeps } from './host-deps.fake';
import { createLocalPins, createProjectPart } from './project-part';

type Deps = Parameters<typeof Create>[0];
const made = vi.hoisted(() => ({ all: [] as unknown[] }));
vi.mock('./git/window-project', () => ({
  createWindowProject(d: unknown) {
    const project = {
      calls: { gitAction: vi.fn(async () => ({ ok: true })) },
      post: vi.fn(async () => {}),
      show: vi.fn(),
      sync: vi.fn(),
      focused: vi.fn(),
      turnEnded: vi.fn(),
      marks: () => [],
      ownMarks: async (_root: string, marks: unknown) => () => marks,
      filterReviewMarks: (_root: string, marks: unknown) => marks,
      filterReviewNotes: (message: unknown) => message,
      tellReviewNotes: vi.fn(),
      close: vi.fn(),
    };
    made.all.push({ d, ...project });
    return project;
  },
}));
type Made = ReturnType<typeof Create> & { d: Deps };
const ben: Principal = { person: 'ben', device: 'phone', via: 'client' };
const view = (more: Partial<SessionView> = {}): SessionView => ({
  id: 's',
  name: 's',
  agentId: 'claude',
  home: '/w/s',
  roots: [],
  status: 'running',
  createdAt: 1,
  lastActiveAt: 2,
  attentionReason: null,
  completions: 0,
  lastLine: '',
  runtime: { generation: 1, spawn: 'live', reportedStatus: null, lastSize: null },
  ...more,
});
let host: ReturnType<typeof createHost>;
afterEach(() => {
  host?.close();
  made.all.length = 0;
});

async function setup(who: Principal | 'local' = ben) {
  const [heard, watching] = [new Set<() => void>(), new Set<() => void>()];
  const listen = (to: Set<() => void>) => (listener: () => void) => {
    to.add(listener);
    return () => void to.delete(listener);
  };
  const access: AccessCheck = {
    decide(_who, action, on) {
      const session = on.kind === 'session' ? on.session : '';
      const may = session === 's' || (session === 'seen' && action === 'files.read');
      return may ? { ok: true, files: 'filtered' } : { ok: false, error: 'no_access' };
    },
    apply: async () => ({ ok: true, value: undefined }),
    onChanged: listen(heard),
  };
  let sessions = [view()];
  host = createHost({
    ...hostDeps(testTempDir('conduit-project-part-')),
    access,
    machine: () => 'm',
    sessions: { all: () => ['s', 'seen', 'hidden'], roots: () => ['/w/s'], space: () => null },
    shown: { read: () => ({ sessions, agents: [], projects: [] }), onChanged: listen(watching) },
  });
  const client = host.open(who, async () => {});
  await client.post({ type: 'visible', ids: ['s'] });
  const project = made.all[0] as Made;
  function change(next: Partial<SessionView>) {
    sessions = [{ ...sessions[0], ...next }];
    for (const listener of [...watching]) listener();
  }
  const accessChanged = () => {
    for (const listener of [...heard]) listener();
  };
  return { client, project, change, accessChanged };
}

it.each([ben, 'local'] as const)(
  'starts with the folders and what is on screen: %j',
  async (who) => {
    const { project } = await setup(who);
    expect(made.all).toHaveLength(1);
    expect(project.sync).toHaveBeenCalled();
    expect(project.show).toHaveBeenLastCalledWith(['s']);
    expect(project.d.person).toBe(who === 'local' ? undefined : who.person);
  },
);

it('looks again at a repository when a turn of its agent ends', async () => {
  const { project, change } = await setup();
  change({ lastLine: 'still working' });
  expect(project.turnEnded).not.toHaveBeenCalled();
  change({ status: 'exited' });
  expect(project.turnEnded).toHaveBeenCalledExactlyOnceWith('s');
});

it('follows an agent into the repository it works in', async () => {
  const { project, change } = await setup();
  const repo = (root: string) => ({ root, tag: '', folder: '/w/s' });
  project.d.setRepos('s', [repo('/w/s/one'), repo('/w/s/two')] as Parameters<Deps['setRepos']>[1]);
  change({ cwd: '/w/s/two/src' });
  expect(project.d.sessions()[0].activeRepoRoot).toBe('/w/s/two');
  change({ cwd: '/w/s/one' });
  expect(project.d.sessions()[0].activeRepoRoot).toBe('/w/s/one');
});

it('holds a request to the session it names, also when another one has the same folder', async () => {
  const { d } = (await setup()).project;
  const may = (session: string) => d.allow('git.write', '/w/s/a.ts', session);
  expect(['s', 'seen', 'hidden'].map(may)).toEqual([true, false, false]);
  expect(['s', 'seen', 'hidden'].map((id) => d.roots(id).length)).toEqual([1, 1, 0]);
});

it('makes nothing for a message that is not about a project', async () => {
  const { client } = await setup('local');
  made.all.length = 0;
  const other = host.open('local', async () => {});
  await Promise.allSettled([other.post({ type: 'nothing-of-it' })]);
  expect(made.all).toEqual([]);
  client.close();
});

it('follows the folders of a session, and access that changed', async () => {
  const { project, change, accessChanged } = await setup();
  const { sync } = project;
  vi.mocked(sync).mockClear();
  change({ lastLine: 'working' });
  expect(sync).not.toHaveBeenCalled();
  change({ roots: ['/w/more'] });
  expect(sync).toHaveBeenCalled();
  vi.mocked(sync).mockClear();
  accessChanged();
  expect(sync).toHaveBeenCalled();
});

it('watches nothing more once the client is gone', async () => {
  const { client, project, change } = await setup();
  client.close();
  expect(project.close).toHaveBeenCalledOnce();
  vi.mocked(project.sync).mockClear();
  change({ roots: ['/w/more'] });
  expect(project.sync).not.toHaveBeenCalled();
});

it('takes no Git request that is not one', async () => {
  const { client, project } = await setup('local');
  const { ok } = await client.call('gitAction', [{ op: 'push', root: '/w/s' }]).then(
    (answer) => answer as { ok: boolean },
    () => ({ ok: false }),
  );
  expect(ok).toBe(false);
  expect(project.calls.gitAction).not.toHaveBeenCalled();
});

it('replays saved repositories when the window is shown again and drops the closed pin subscriber', async () => {
  const repo = { root: '/w/s', name: '.', folder: '/w/s', tag: 'home' } as const;
  const snapshots = vi.fn();
  const pins = createLocalPins();
  const part = createProjectPart({
    who: 'local',
    userData: testTempDir('conduit-project-pins-'),
    changes: createChanges(),
    pins,
    desktop: { repos: snapshots },
    roots: () => ['/w/s'],
    allow: () => true,
    views: () => [view()],
    emit: vi.fn(),
    later: vi.fn(),
    marked: vi.fn(),
    reviewOwner: () => true,
    savedNotes: vi.fn(),
    suspect: vi.fn(),
    warn: vi.fn(),
  });
  try {
    await part.show(['s']);
    const { d } = made.all[0] as Made;
    d.setRepos('s', [repo]);
    d.pinRepo('s', repo.root);
    snapshots.mockClear();
    await part.show(['s']);
    expect(snapshots).toHaveBeenCalledWith({
      s: expect.objectContaining({ repos: [repo], pinnedRepoRoot: repo.root }),
    });
    d.setRepos('s', []);
    expect(pins.get('s')).toBeUndefined();
    expect(pins.stores.size).toBe(1);
  } finally {
    part.close();
  }
  expect(pins.stores.size).toBe(0);
});
