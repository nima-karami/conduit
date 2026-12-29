import { randomUUID } from 'node:crypto';
import type { AccessCheck, Principal, Resource } from '@conduit/protocol/network/access';
import type { Channel } from '@conduit/protocol/network/channel';
import type { SessionView } from '@conduit/workspace/contracts/server-protocol';
import type { HostToWebview } from '@conduit/workspace/protocol';
import { expect, it, vi } from 'vitest';
import { testTempDir } from '../../../../test/helpers/temp-roots';
import { acceptChannel } from '../../network/session/accept';
import { openWorkbenchChannel } from '../channel';
import { fakeConfigDeps } from '../config/config-deps.fake';
import { createConfigService } from '../config/config-service';
import { createLinksReplaced } from '../config/links-replaced';
import { createHost } from '../host';
import { createPreviewTokens } from '../preview/confine';
import { localReach } from '../reach';
import { createResources } from '../resources';
import { createSessionEdits } from './session-edits';
import { createSessionsPart } from './sessions-part';
import type { Shown, State } from './shown-state';

const session = (id: string, more: Partial<SessionView> = {}): SessionView => ({
  id,
  name: `Agent ${id}`,
  agentId: 'claude',
  home: `/w/${id}`,
  roots: [],
  status: 'running',
  createdAt: 1,
  lastActiveAt: 2,
  attentionReason: null,
  completions: 0,
  runtime: {
    generation: 1,
    spawn: 'live',
    reportedStatus: null,
    lastSize: null,
    statusText: { text: 'Reviewing' },
  },
  ...more,
});
const opened = { handle: 'claude-1', sessionId: 'mine' };

/** Sam is a guest here. `levels` says what Sam has on each session or space. */
function setup(files: 'owner' | 'filtered' = 'filtered') {
  const dir = testTempDir('conduit-sessions-');
  const levels = new Map<string, 'view' | 'control'>([['s', 'view']]);
  const shown: Shown = {
    sessions: [
      session('s', { projectId: 'p1', openedBy: opened, treeParentId: 'mine', cwd: '/elsewhere' }),
      session('mine', { projectId: 'p2' }),
    ],
    agents: [
      {
        id: 'claude',
        label: 'Claude',
        command: '/opt/claude',
        args: ['--key=abc'],
        icon: 'i',
        color: 'c',
        cwdStrategy: 'workspaceFolder',
      },
    ],
    projects: [
      { id: 'p1', name: 'Shop', order: 0, space: 'space-1' },
      { id: 'p2', name: 'Private', order: 1 },
    ],
    windowsPty: { backend: 'conpty', buildNumber: 26100 },
  };
  const watching = new Set<() => void>();
  const access = new Set<() => void>();
  const check: AccessCheck & { blocked(): null; reaches(): boolean } = {
    blocked: () => null,
    reaches: () => true,
    decide(_who, action, on: Resource) {
      if (files === 'owner') return { ok: true, files };
      const level = levels.get(on.kind === 'session' ? on.session : on.id);
      const reads = action === 'view' || action === 'files.read';
      return level && (level === 'control' || reads)
        ? { ok: true, files }
        : { ok: false, error: 'no_access' };
    },
    apply: async () => ({ ok: true, value: undefined }),
    onChanged(listener) {
      access.add(listener);
      return () => void access.delete(listener);
    },
  };
  const sessions = {
    all: () => shown.sessions.map(({ id }) => id),
    roots: (id: string) => [`/w/${id}`],
    space: (id: string) => (id === 's' ? 'space-1' : 'space-2'),
  };
  const log = { info: vi.fn() };
  const editSession = vi.fn(async (id: string) =>
    id === 'gone' ? { ok: false, reason: 'unknown-session' as const } : { ok: true },
  );
  const projectOfSpace = vi.fn(async (_who: unknown, space: string) =>
    space === 'space-1' ? 'p1' : null,
  );
  const no = async () => ({ ok: false as const, error: 'denied' as const });
  const terminalFacts = vi.fn();
  const host = createHost({
    terminalFacts,
    access: check,
    machine: () => 'm',
    person: async () => null,
    sessions,
    shown: {
      read: () => shown,
      onChanged(listener) {
        watching.add(listener);
        return () => void watching.delete(listener);
      },
    },
    userData: dir,
    folders: () => ({
      list: no,
      recent: no,
      details: no,
      search: no,
      create: no,
      async cancelSearch() {},
    }),
    trash: async () => {},
    suspect: () => {},
    editSession,
    projectOfSpace,
    answerAsk: async () => true,
    askTargets: () => [],
    moves: { begin: () => ({ set: async () => {}, clear: async () => {} }) },
    tokens: createPreviewTokens(Buffer.alloc(32, 1)),
    mcpState: null,
    permissions: { run: vi.fn(), subscribe: () => () => {} },
    config: createConfigService(fakeConfigDeps().deps),
    library: null,
    links: createLinksReplaced(`${dir}/links.json`),
    log,
  });
  let deliver: Parameters<Channel['onMessage']>[0] = () => {};
  let closed: Parameters<Channel['onClose']>[0] = () => {};
  const got: HostToWebview[] = [];
  /** While this waits, the message on its way holds up the ones after it. */
  const line: { busy: Promise<void> | null } = { busy: null };
  const running: Promise<unknown>[] = [];
  const close = vi.fn((reason?: Parameters<Channel['close']>[0]) => closed(reason ?? null));
  const key = { kty: 'EC', crv: 'P-256', x: 'A'.repeat(43), y: 'B'.repeat(43) } as const;
  const dates = { iat: 0, exp: Date.now() + 86_400_000, serial: randomUUID() };
  const atRest = watching.size + access.size;
  acceptChannel(
    {
      machine: 'm',
      access: check,
      dropped: () => {},
      resolve: createResources({
        access: check,
        machine: () => 'm',
        sessions,
        requestSession: () => null,
        askedBy: () => null,
        previewRoot: () => undefined,
      }),
      open(channel, who) {
        const opened = openWorkbenchChannel(host, channel, who, log);
        return {
          ...opened,
          handle: (frame, from, scope, hold) =>
            opened.handle(frame, from, scope, (work) => {
              running.push(work);
              hold(work);
            }),
        };
      },
    },
    {
      iss: 'https://cloud.test',
      sub: randomUUID(),
      person: randomUUID(),
      kind: 'client',
      sign: key,
      encrypt: key,
      ...dates,
    },
    {
      kind: 'rpc',
      name: 'workbench',
      connectionId: '',
      onMessage(listener) {
        deliver = listener;
      },
      onClose(listener) {
        closed = listener;
      },
      mayStillSend() {},
      async send(text) {
        got.push(JSON.parse(text).message);
        await line.busy;
      },
      close,
    },
  );
  const post = async (message: unknown) => {
    await deliver(JSON.stringify({ post: message }));
    await new Promise((resolve) => setTimeout(resolve, 5));
    if (!line.busy) await Promise.all(running.splice(0));
  };
  const change = async (listeners: Set<() => void>) => {
    for (const listener of listeners) listener();
    await new Promise((resolve) => setTimeout(resolve, 5));
  };
  const states = () => got.filter((m): m is State => m.type === 'state');
  const besidesRepos = ({ sessions, ...rest }: State) =>
    JSON.stringify([rest, sessions.map(({ repos: _repos, repoPinned: _pinned, ...own }) => own)]);
  /**
   * Without the lists that only bring the repositories that were found. The search for those starts 150 ms after a
   * session is shown, so a slow run gets one more. The same list twice stays in.
   */
  const lists = () =>
    states().filter((state, i, all) => {
      const before = all[i - 1];
      return (
        !before ||
        JSON.stringify(state) === JSON.stringify(before) ||
        besidesRepos(state) !== besidesRepos(before)
      );
    });
  return {
    shown,
    levels,
    editSession,
    terminalFacts,
    got,
    line,
    states,
    lists,
    post,
    close,
    log,
    change,
    watching,
    access,
    atRest,
  };
}

it('opens a shared agent for a guest who may only view it', async () => {
  const { post, states, got, close } = setup();
  await post({ type: 'visible', ids: ['s'] });
  expect(
    states()
      .at(-1)
      ?.sessions.map(({ id }) => id),
  ).toEqual(['s']);
  // What the app sends by itself once the agent and one of its files are open.
  for (const message of [
    { type: 'changes:subscribe', sessionIds: ['s'] },
    { type: 'repo:context', sessionId: 's', path: '/w/s/a.ts' },
    { type: 'watchFiles', paths: ['/w/s/a.ts'] },
    { type: 'git:headBlob', path: '/w/s/a.ts', requestId: 1 },
    { type: 'pathExists', path: '/w/s/b.ts', requestId: 2 },
  ])
    await post(message);
  expect(got.filter((m) => m.type === 'error')).toEqual([]);
  expect(close).not.toHaveBeenCalled();
});

it('logs what the app sent by itself in vain, by its type only', async () => {
  const { post, log } = setup();
  await post({ type: 'git:headBlob', path: '/w/s/secret-plan.ts', requestId: 'none' });
  expect(log.info).toHaveBeenCalledWith('workbench', 'message refused', { type: 'git:headBlob' });
  expect(JSON.stringify(log.info.mock.calls)).not.toContain('secret-plan');
});

it('says what could not be done when the person asked for it', async () => {
  const { post, got, levels } = setup();
  levels.set('s', 'control');
  await post({ type: 'git:switch', sessionId: 's', repoRoot: '/w/s', branch: 'x' });
  expect(got.filter((message) => message.type === 'error')).toEqual([
    { type: 'error', message: expect.stringMatching(/repository/) },
  ]);
});

it("tells a guest nothing of the owner's seen marks", async () => {
  const { post, states, shown } = setup();
  shown.sessions = [session('s', { completions: 2, episode: 7, seenCompletions: 1 })];
  await post({ type: 'visible', ids: ['s'] });
  const [view] = states()[0].sessions;
  expect(view).toMatchObject({ completions: 2 });
  expect(view).not.toHaveProperty('episode');
  expect(view).not.toHaveProperty('seenCompletions');
});

it('says that it takes snoozes and mutes', async () => {
  const { post, states } = setup('owner');
  await post({ type: 'visible', ids: [] });
  expect(states()[0]).toMatchObject({ quiets: true });
});

it("shows a guest nothing of the owner's other sessions, spaces and settings", async () => {
  const { post, states } = setup();
  await post({ type: 'visible', ids: ['s'] });
  const state = states()[0];
  expect(state.sessions[0]).toMatchObject({ home: '/w/s', statusText: { text: 'Reviewing' } });
  for (const field of ['openedBy', 'treeParentId', 'projectId', 'cwd'])
    expect(state.sessions[0]).not.toHaveProperty(field);
  expect(state.projects).toEqual([]);
  expect(state.agents).toMatchObject([{ id: 'claude', label: 'Claude', command: '', args: [] }]);
  expect(JSON.stringify(state)).not.toMatch(/mine|Private|Shop|--key|\/opt|elsewhere/);
});

it('never shows a guest the opener as parent when the real parent is hidden', async () => {
  const { post, states, levels, shown } = setup();
  shown.sessions = [
    session('s', { openedBy: opened, treeParentId: 'secret' }),
    session('mine'),
    session('secret'),
  ];
  levels.set('mine', 'view');
  await post({ type: 'visible', ids: ['s'] });
  const row = states()[0].sessions.find((one: { id: string }) => one.id === 's');
  expect(row).not.toHaveProperty('openedBy');
  expect(row).not.toHaveProperty('treeParentId');
});

it('names the space of a session only to who may see that space', async () => {
  const { post, states, levels } = setup();
  levels.set('space-1', 'view');
  await post({ type: 'visible', ids: ['s'] });
  expect(states()[0].sessions[0].projectId).toBe('p1');
  expect(states()[0].projects).toEqual([{ id: 'p1', name: 'Shop', order: 0, space: 'space-1' }]);
});

it('says which pseudoconsole draws this machine’s terminals, also that none does', async () => {
  const { post, states, shown, change } = setup();
  await post({ type: 'visible', ids: ['s'] });
  expect(states()[0].windowsPty).toEqual({ backend: 'conpty', buildNumber: 26100 });
  shown.windowsPty = null;
  await change(new Set());
  await post({ type: 'visible', ids: ['s'] });
  expect(states().at(-1)).toMatchObject({ windowsPty: null });
});

it('takes a terminal’s colours and cell size only from someone who may type to it', async () => {
  const { post, levels, terminalFacts } = setup();
  const facts = { fg: '#eeeeee', bg: '#101010', cursor: null, cell: [9, 18] };
  await post({ type: 'term:facts', sessionId: 's', facts });
  expect(terminalFacts).not.toHaveBeenCalled();
  levels.set('s', 'control');
  await post({ type: 'term:facts', sessionId: 's', facts });
  expect(terminalFacts).toHaveBeenCalledExactlyOnceWith('s', facts);
});

it("keeps everything of a session for the owner's own device, except the commands", async () => {
  const { post, states } = setup('owner');
  await post({ type: 'visible', ids: [] });
  expect(states()[0].sessions).toMatchObject([
    { id: 's', openedBy: opened, treeParentId: 'mine', projectId: 'p1', cwd: '/elsewhere' },
    { id: 'mine' },
  ]);
  expect(JSON.stringify(states()[0])).not.toMatch(/--key/);
});

it('tells about a change once, and nothing before it is asked or after it is closed', async () => {
  const { post, lists, change, watching, access, atRest, shown, close } = setup();
  // Connected, but it has not asked for the list yet.
  await post({ type: 'pathExists', path: '/w/s/a.ts', requestId: 1 });
  expect(watching.size + access.size).toBeGreaterThan(atRest);
  await change(watching);
  expect(lists()).toEqual([]);
  await post({ type: 'visible', ids: ['s'] });
  shown.sessions = [session('s', { name: 'Renamed' }), session('mine')];
  await change(watching);
  await change(watching);
  shown.sessions = [session('s', { name: 'Renamed' }), session('mine', { name: 'Hidden' })];
  await change(watching);
  expect(lists().map(({ sessions }) => sessions[0].name)).toEqual(['Agent s', 'Renamed']);
  close();
  expect(watching.size + access.size).toBe(atRest);
});

it('answers again to who asks again, also when nothing changed', async () => {
  const { post, states, got } = setup();
  await post({ type: 'visible', ids: ['s'] });
  // The repositories are found a moment later, and that is a change.
  await vi.waitFor(() => expect(got.some((m) => m.type === 'fileIndexChanged')).toBe(true));
  const before = states().length;
  await post({ type: 'visible', ids: ['s'] });
  expect(states()).toHaveLength(before + 1);
});

it('adds a session that is shared and takes away one that no longer is', async () => {
  const { post, lists, change, access, levels } = setup();
  await post({ type: 'visible', ids: ['s'] });
  levels.set('mine', 'view');
  await change(access);
  levels.delete('mine');
  await change(access);
  expect(lists().map(({ sessions }) => sessions.map(({ id }) => id))).toEqual([
    ['s'],
    ['s', 'mine'],
    ['s'],
  ]);
});

const launcher = (id: string, more = {}) => ({
  id,
  label: `${id} label`,
  command: 'run',
  args: [],
  icon: 'i',
  color: 'c',
  cwdStrategy: 'workspaceFolder' as const,
  ...more,
});

it('names only the agents of the sessions it shows, and only what a list shows of them', async () => {
  for (const files of ['filtered', 'owner'] as const) {
    const { post, states, lists, change, watching, shown } = setup(files);
    shown.agents = [launcher('claude', { later: 'secret-field' }), launcher('prod-shell')];
    await post({ type: 'visible', ids: files === 'owner' ? [] : ['s'] });
    expect(lists()[0].agents.map(({ id }) => id)).toEqual(['claude']);
    expect(JSON.stringify(states())).not.toMatch(/secret-field|prod-shell/);
    shown.agents = [...shown.agents, launcher('another-shell')];
    await change(watching);
    expect(lists()).toHaveLength(1);
  }
});

it('sends nothing at all to who sees no session', async () => {
  const { post, got, change, watching, access, shown, levels } = setup();
  levels.clear();
  await post({ type: 'visible', ids: [] });
  shown.agents = [launcher('prod-shell')];
  await change(watching);
  await change(access);
  await post({ type: 'visible', ids: [] });
  expect(got).toEqual([]);
});

it('sends review capability when the first session is shared with an open window', async () => {
  const { post, got, change, access, levels } = setup();
  levels.clear();
  await post({ type: 'visible', ids: [] });
  got.length = 0;
  levels.set('s', 'control');
  await change(access);
  await vi.waitFor(() =>
    expect(got).toContainEqual({ type: 'review:marks', repos: [], writeResults: true }),
  );
  await post({
    type: 'review:setMark',
    requestId: 37,
    root: '/w/s',
    mark: { source: 'working', path: 'app.ts', contentHash: 'a', at: '2026-12-01' },
    on: true,
  });
  expect(got).toContainEqual({ type: 'review:writeResult', requestId: 37, status: 'saved' });
});

it('says once that the last session is gone', async () => {
  const { post, lists, change, watching, access, shown, levels } = setup();
  levels.clear();
  levels.set('s', 'view');
  await post({ type: 'visible', ids: [] });
  levels.clear();
  await change(access);
  shown.sessions = [session('mine', { name: 'Hidden' })];
  await change(watching);
  await post({ type: 'visible', ids: [] });
  expect(lists()).toHaveLength(2);
  expect(lists()[1]).toMatchObject({ sessions: [], agents: [], projects: [] });
});

it('tells its owner that there are no sessions', async () => {
  const { post, states, shown } = setup('owner');
  shown.sessions = [];
  await post({ type: 'visible', ids: [] });
  expect(states()).toMatchObject([{ sessions: [], sessionsLoaded: true }]);
});

it.each([
  ['one large message', 128 * 1024, 1],
  ['seven small ones', 1, 7],
])('sends no list that was true before access was lost, behind %s', async (_what, size, room) => {
  const { post, got, states, line, change, watching, access, shown, levels } = setup();
  levels.set('space-1', 'view');
  levels.set('mine', 'view');
  let free = () => {};
  line.busy = new Promise((resolve) => {
    free = resolve;
  });
  const sent = (n: number) => `sent ${n} `.padEnd(size, 'x');
  shown.sessions = [session('s', { projectId: 'p1' }), session('mine', { name: sent(0) })];
  await post({ type: 'visible', ids: [] });
  for (let n = 1; n < 10; n++) {
    shown.sessions = [session('s', { projectId: 'p1' }), session('mine', { name: sent(n) })];
    await change(watching);
  }
  expect(got).toHaveLength(room);
  const before = states().length;
  let built = 0;
  const { agents } = shown;
  Object.defineProperty(shown, 'agents', {
    get() {
      built += 1;
      return agents;
    },
  });
  for (const name of ['One', 'Two', 'Three']) {
    shown.sessions = [session('s', { projectId: 'p1' }), session('mine', { name })];
    await change(watching);
  }
  levels.delete('mine');
  levels.delete('space-1');
  await change(access);
  expect(got).toHaveLength(room);
  line.busy = null;
  free();
  // One for all these changes, and at most one more for the repositories that were found meanwhile.
  await vi.waitFor(() => expect(states().length).toBeGreaterThan(before));
  await new Promise((resolve) => setTimeout(resolve, 5));
  expect(states().length).toBeLessThan(before + 3);
  expect(built).toBe(states().length - before);
  for (const state of states().slice(before))
    expect(state.sessions.map(({ id }) => id)).toEqual(['s']);
  expect(JSON.stringify(states().slice(before))).not.toMatch(/sent|One|Two|Three|Shop/);
});

it('does not tell how many other spaces there are, and keeps the order of the shown ones', async () => {
  const { post, states, levels, shown } = setup();
  for (const id of ['space-1', 'space-2', 'mine']) levels.set(id, 'view');
  shown.projects = [
    { id: 'p1', name: 'Shop', order: 9 },
    { id: 'p3', name: 'Hidden', order: 5 },
    { id: 'p2', name: 'Site', order: 7 },
  ];
  await post({ type: 'visible', ids: [] });
  expect(states()[0].projects).toEqual([
    { id: 'p2', name: 'Site', order: 0 },
    { id: 'p1', name: 'Shop', order: 1 },
  ]);
});

it('shows a guest only the known facts about a running agent', async () => {
  const { post, states, shown } = setup();
  const s = session('s');
  Object.assign(s, {
    waitsIn: { space: 'p', name: 'secret-field', reached: true },
    withheldRules: [{ key: 'secret-field', tool: 'open_session', effect: 'allow_starts' }],
  });
  Object.assign(s.runtime, { later: 'secret-field' });
  shown.sessions = [s];
  await post({ type: 'visible', ids: ['s'] });
  expect(states()[0].sessions[0]).toMatchObject({ statusText: { text: 'Reviewing' } });
  expect(states()[0].sessions[0]).not.toHaveProperty('waitsIn');
  expect(states()[0].sessions[0]).not.toHaveProperty('withheldRules');
  expect(JSON.stringify(states())).not.toContain('secret-field');
});

it('says nothing when a read that the app made by itself fails', async () => {
  const { post, got } = setup();
  const [readDir, readDiff] = [
    { type: 'readDir', path: '' },
    { type: 'readDiff', path: '/w/s/a.ts', side: 'neither' },
  ];
  for (const message of [readDir, readDiff]) await post({ ...message, auto: true });
  expect(got.filter((m) => m.type === 'error')).toEqual([]);
  await post(readDiff);
  expect(got.filter((message) => message.type === 'error')).toMatchObject([{ type: 'error' }]);
});

it('renames nothing for who may only view the agent, or does not see it', async () => {
  const { post, got, levels, editSession } = setup();
  levels.set('s', 'view');
  await post({ type: 'rename', id: 's', name: 'Tests' });
  await post({ type: 'rename', id: 'mine', name: 'Tests' });
  expect(editSession).not.toHaveBeenCalled();
  expect(got).toMatchObject([{ type: 'error' }, { type: 'error' }]);
});

it('refuses the icon that a client of 0.85 can still ask for, and keeps serving it', async () => {
  const { post, got, levels, editSession, close } = setup();
  levels.set('s', 'control');
  await post({ type: 'setSessionIcon', id: 's', icon: 'rocket' });
  expect(got).toMatchObject([{ type: 'error' }]);
  expect(close).not.toHaveBeenCalled();
  await post({ type: 'rename', id: 's', name: 'Tests' });
  expect(editSession).toHaveBeenCalledExactlyOnceWith('s', { op: 'rename', name: 'Tests' });
});

const into = (space: string) => ({
  type: 'session:setProject',
  sessionId: 's',
  projectId: null,
  space,
  confirmedGains: ['bob'],
  confirmedRules: [],
  requestId: 6,
});
const refused = { type: 'session:opResult', requestId: 6, ok: false };

it('moves an agent for the owner, and into no space this engine does not know', async () => {
  const { post, got, editSession } = setup('owner');
  await post(into('space-1'));
  const { confirmedGains, confirmedRules } = into('');
  expect(editSession).toHaveBeenCalledExactlyOnceWith('s', {
    op: 'setProject',
    projectId: 'p1',
    confirmedGains,
    confirmedRules,
  });
  await post(into('elsewhere'));
  expect(editSession).toHaveBeenCalledOnce();
  expect(got).toEqual([
    { type: 'session:opResult', requestId: 6, ok: true },
    { ...refused, reason: 'unknown-project' },
  ]);
});

it('moves no agent for a guest, whatever they may do with it', async () => {
  const { post, got, levels, editSession } = setup();
  levels.set('s', 'control');
  await post(into('space-1'));
  expect(editSession).not.toHaveBeenCalled();
  expect(got).toMatchObject([{ ...refused, message: expect.any(String) }]);
});

it.each(['refused before', 'refused while it looked for the space'])(
  'moves no agent for an agent, nor for one who is out by then: %s',
  async (when) => {
    const editSession = vi.fn();
    let ok = true;
    const part = createSessionEdits({
      who: {
        via: when === 'refused before' ? 'agent' : 'client',
        person: 'owner',
        device: 'd',
        ...(when === 'refused before' ? { session: 'a' } : {}),
      } as Principal,
      machine: () => 'm',
      access: {
        decide: () => (ok ? { ok, files: 'filtered' } : { ok, error: 'no_access' }),
      },
      editSession,
      async projectOfSpace() {
        // The agent has the owner's access all along: only what it is keeps it out.
        ok = when === 'refused before';
        return 'p1';
      },
      emit: () => {},
    });
    await expect(
      part.post(
        into('space-1'),
        localReach(() => []),
      ),
    ).rejects.toThrow('access-ended');
    expect(editSession).not.toHaveBeenCalled();
  },
);

const onFolder = (type: string, path = '/work/api') => ({
  type,
  sessionId: 's',
  path,
  requestId: 9,
});

it.each([
  ['session:addRoot', 'addRoot', '/work/api'],
  ['session:removeRoot', 'removeRoot', '/w/s'],
  ['session:setHome', 'setHome', '/work/api'],
])('changes the folders of an agent for the owner: %s', async (type, op, path) => {
  const { post, got, editSession } = setup('owner');
  await post(onFolder(type, path));
  expect(editSession).toHaveBeenCalledExactlyOnceWith('s', { op, path });
  expect(got).toEqual([{ type: 'session:opResult', requestId: 9, ok: true }]);
});

it.each(['session:addRoot', 'session:setHome'])(
  'opens no other folder for a guest who controls the agent: %s',
  async (type) => {
    const { post, got, levels, editSession } = setup();
    levels.set('s', 'control');
    await post(onFolder(type));
    expect(editSession).not.toHaveBeenCalled();
    expect(got).toMatchObject([{ type: 'session:opResult', requestId: 9, ok: false }]);
  },
);

it('takes a folder off an agent for a guest who controls it, and only one it has', async () => {
  const { post, levels, editSession } = setup();
  await post(onFolder('session:removeRoot', '/w/s'));
  levels.set('s', 'control');
  await post(onFolder('session:removeRoot'));
  expect(editSession).not.toHaveBeenCalled();
  await post(onFolder('session:removeRoot', '/w/s'));
  expect(editSession).toHaveBeenCalledOnce();
});

it('renames an agent and says whether it did', async () => {
  const { post, got, levels, editSession } = setup();
  levels.set('s', 'control');
  await post({ type: 'rename', id: 's', name: 'Tests', requestId: 4 });
  expect(editSession).toHaveBeenCalledExactlyOnceWith('s', { op: 'rename', name: 'Tests' });
  expect(got).toEqual([{ type: 'session:opResult', requestId: 4, ok: true }]);
  await post({ type: 'rename', id: 's', name: 'Again' });
  expect(got).toHaveLength(1);
});

it('says why an agent has no new name, to who waits for it and to who does not', async () => {
  const { post, got } = setup('owner');
  await post({ type: 'rename', id: 'gone', name: 'x', requestId: 5 });
  await post({ type: 'rename', id: 'gone', name: 'x' });
  await post({ type: 'rename', id: 's', name: 7, requestId: 6 });
  expect(got).toEqual([
    { type: 'session:opResult', requestId: 5, ok: false, reason: 'unknown-session' },
    { type: 'error', message: 'The agent could not be changed from another device.' },
    {
      type: 'session:opResult',
      requestId: 6,
      ok: false,
      message: 'The agent could not be changed from another device.',
    },
  ]);
});

it('says of a list that waits whether access or folders changed since the last', async () => {
  const shown: Shown = { ...setup().shown, sessions: [session('s')] };
  const sessionsTold = new Set<() => void>();
  const accessTold = new Set<() => void>();
  const listen = (to: Set<() => void>) => (listener: () => void) => {
    to.add(listener);
    return () => {};
  };
  const waiting: { make(): unknown; moves(): boolean }[] = [];
  const part = createSessionsPart({
    who: { person: 'p', device: 'd', via: 'client' },
    machine: () => null,
    sessions: { space: () => null },
    access: { decide: () => ({ ok: false, error: 'no_access' }), onChanged: listen(accessTold) },
    shown: { read: () => shown, onChanged: listen(sessionsTold) },
    asked() {},
    project: { withRepos: () => [], show: async () => {}, onChange: () => () => {} },
    later(make, moves) {
      waiting.push({ make, moves });
    },
  });
  const tell = (listeners: Set<() => void>) => {
    for (const listener of listeners) listener();
  };
  const moves = () => waiting[0]?.moves();
  const leaves = () => void waiting.shift()?.make();
  void part.post({ type: 'visible', ids: [] }, null as never);
  leaves();
  shown.sessions = [session('s', { name: 'Other', completions: 3 })];
  tell(sessionsTold);
  expect(moves()).toBe(false);
  // While the list waits already.
  shown.sessions = [session('s', { roots: ['/w/more'] })];
  tell(sessionsTold);
  expect(moves()).toBe(true);
  leaves();
  tell(sessionsTold);
  expect(moves()).toBe(false);
  tell(accessTold);
  expect(moves()).toBe(true);
});
