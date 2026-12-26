import type { Directory, SessionEntry } from '@conduit/protocol/network/directory';
import { expect, it } from 'vitest';
import { type AgentQuery, agentGroups, DEFAULT_VIEW, NO_QUERY, type SpaceView } from './agent-tree';

const NOW = 1_800_000_000_000;
const HOUR = 3_600_000;
const machine = (id: string, name: string, over = {}): Directory['machines'][number] => ({
  id,
  owner: 'alex',
  name,
  system: 'linux',
  form: 'full',
  version: '1',
  online: true,
  lastSeen: 0,
  remoteAccess: true,
  access: 'owner',
  agents: [],
  ...over,
});
const session = (
  id: string,
  title: string,
  on: string,
  over: Partial<SessionEntry> = {},
): SessionEntry => ({
  machine: on,
  session: id,
  title,
  space: 'shop',
  harness: 'claude',
  state: 'working',
  openedBy: null,
  controller: null,
  access: 'owner',
  lastActivity: NOW,
  ...over,
});
const directory = (over: Partial<Directory> = {}): Directory => ({
  revision: 1,
  me: 'alex',
  networks: [{ id: 'n1', name: 'Alex', owner: 'alex' }],
  machines: [
    machine('laptop', 'Laptop'),
    machine('server', 'Workstation', { form: 'lite' }),
    machine('sams', 'Sam’s laptop', { owner: 'sam', access: 'control' }),
  ],
  sessions: [
    session('a', 'Checkout refactor', 'laptop'),
    session('b', 'Payment tests', 'server', {
      harness: 'codex',
      state: 'needs_you',
      openedBy: { machine: 'laptop', session: 'a' },
      lastActivity: NOW - 1,
    }),
    session('c', 'Search index', 'sams', { access: 'view', lastActivity: NOW - 2 }),
  ],
  connections: [],
  spaces: [{ id: 'shop', network: 'n1', name: 'shop', owner: 'alex', people: ['sam'] }],
  people: [
    { id: 'alex', name: 'Alex', roles: [], lastSeen: 0 },
    { id: 'sam', name: 'Sam', roles: [], lastSeen: 0 },
  ],
  ...over,
});
const groups = (d: Directory, query: AgentQuery = NO_QUERY, view: SpaceView = DEFAULT_VIEW) =>
  agentGroups(d, query, () => view, NOW);
const tree = (d: Directory, query?: AgentQuery, view?: SpaceView) =>
  groups(d, query, view).map((group) => [
    group.space?.name ?? null,
    ...group.blocks.flatMap((block) => [
      ...(block.label === null ? [] : [`[${block.label}]`]),
      ...block.rows.map((row) => `${'>'.repeat(row.depth)}${row.session.title}`),
    ]),
  ]);

it('a session on another machine sits under the agent that opened it', () => {
  expect(tree(directory())).toEqual([
    ['shop', 'Checkout refactor', '>Payment tests', 'Search index'],
  ]);
});

it('finds a shared session by its machine name even when the machine has no row', () => {
  const d = directory({
    machines: [],
    sessions: [
      session('c', 'Search index', 'sams', {
        access: 'view',
        machineName: 'Sam’s laptop',
        online: false,
      }),
    ],
  });
  const [group] = groups(d, { text: 'laptop', picked: {} });
  expect(group.blocks[0].rows[0].machine).toMatchObject({
    name: 'Sam’s laptop',
    online: false,
  });
});

it('a shared space appears once, with everyone’s agents', () => {
  const [shop] = directory().spaces;
  const got = groups(directory({ spaces: [shop, shop] }));
  expect(got).toHaveLength(1);
  expect(got[0].count).toBe(3);
  expect(got[0].blocks[0].rows.map((row) => row.owner)).toEqual(['alex', 'alex', 'sam']);
});

it('a space with no agents still shows, and agents without a space come last', () => {
  const spaces = [
    ...directory().spaces,
    { id: 'infra', network: 'n1', name: 'infra', owner: 'alex', people: [] },
  ];
  const sessions = [
    session('x', 'Loose', 'laptop', { space: null }),
    session('y', 'Hidden space', 'laptop', { space: 'not-mine' }),
  ];
  expect(tree(directory({ spaces, sessions }))).toEqual([
    ['shop'],
    ['infra'],
    [null, 'Hidden space', 'Loose'],
  ]);
});

it('an agent whose lead is elsewhere, gone or filtered out stands on its own', () => {
  const spaces = [
    ...directory().spaces,
    { id: 'infra', network: 'n1', name: 'infra', owner: 'alex', people: [] },
  ];
  const sessions = directory().sessions.map((entry) =>
    entry.session === 'b' ? { ...entry, space: 'infra' } : entry,
  );
  expect(tree(directory({ spaces, sessions }))[1]).toEqual(['infra', 'Payment tests']);
  expect(tree(directory(), { text: '', picked: { machine: ['server'] } })).toEqual([
    ['shop', 'Payment tests'],
  ]);
});

it('a hidden agent in the middle leaves the ones below it under the lead', () => {
  const sessions = [
    ...directory().sessions,
    session('d', 'Below', 'laptop', {
      openedBy: { machine: 'server', session: 'b' },
      lastActivity: NOW - 5,
    }),
  ];
  expect(tree(directory({ sessions }), { text: '', picked: { machine: ['laptop'] } })).toEqual([
    ['shop', 'Checkout refactor', '>Below'],
  ]);
});

it('two agents that name each other as opener are both shown, once', () => {
  const sessions = [
    session('a', 'One', 'laptop', { openedBy: { machine: 'laptop', session: 'b' } }),
    session('b', 'Two', 'laptop', { openedBy: { machine: 'laptop', session: 'a' } }),
  ];
  expect(tree(directory({ sessions }))[0].slice(1).sort()).toHaveLength(2);
});

it('the same session id on two machines is two agents', () => {
  const sessions = [session('a', 'Here', 'laptop'), session('a', 'There', 'server')];
  const [group] = groups(directory({ sessions }));
  expect(new Set(group.blocks[0].rows.map((row) => row.key)).size).toBe(2);
});

it('search finds a name, a machine, a person or an agent program', () => {
  const find = (text: string) => tree(directory(), { text, picked: {} }).flat();
  expect(find('payment')).toEqual(['shop', 'Payment tests']);
  expect(find('WORKSTATION')).toEqual(['shop', 'Payment tests']);
  expect(find('codex')).toEqual(['shop', 'Payment tests']);
  expect(find('sam')).toEqual(['shop', 'Search index']);
  expect(find('nothing like it')).toEqual([]);
});

it('filters combine across groups and add up inside one', () => {
  const picked = { machine: ['server', 'laptop'], state: ['needs_you'] };
  expect(tree(directory(), { text: '', picked })).toEqual([['shop', 'Payment tests']]);
});

it('sorts by name, by activity below, and by who needs you below', () => {
  const sessions = [
    session('a', 'Zed', 'laptop', { lastActivity: NOW - HOUR }),
    session('b', 'Child', 'laptop', {
      openedBy: { machine: 'laptop', session: 'a' },
      state: 'needs_you',
      lastActivity: NOW - 2 * HOUR,
    }),
    session('c', 'Alpha 10', 'laptop', { lastActivity: NOW }),
    session('d', 'alpha 9', 'laptop', { lastActivity: NOW - 3 * HOUR }),
  ];
  const by = (sort: SpaceView['sort']) =>
    tree(directory({ sessions }), NO_QUERY, { sort, group: 'lead' })[0].slice(1);
  expect(by('name')).toEqual(['alpha 9', 'Alpha 10', 'Zed', '>Child']);
  expect(by('recent')).toEqual(['Alpha 10', 'Zed', '>Child', 'alpha 9']);
  expect(by('needs-you')).toEqual(['Zed', '>Child', 'Alpha 10', 'alpha 9']);
});

it('groups by machine, person, state, or not at all', () => {
  const by = (group: SpaceView['group']) =>
    tree(directory(), NO_QUERY, { sort: 'recent', group })[0].slice(1);
  expect(by('machine')).toEqual([
    '[Laptop]',
    'Checkout refactor',
    '[Sam’s laptop]',
    'Search index',
    '[Workstation]',
    'Payment tests',
  ]);
  expect(by('person')).toEqual([
    '[Alex]',
    'Checkout refactor',
    'Payment tests',
    '[Sam]',
    'Search index',
  ]);
  expect(by('state')).toEqual([
    '[Needs you]',
    'Payment tests',
    '[Working]',
    'Checkout refactor',
    'Search index',
  ]);
  expect(by('none')).toEqual(['Checkout refactor', 'Payment tests', 'Search index']);
});

it('counts the agents one has connected to, without those the tree already shows as its own', () => {
  const at = (id: string, on: string) => ({ machine: on, session: id });
  const connect = (
    from: ReturnType<typeof at>,
    to: ReturnType<typeof at>,
    over: Partial<Directory['connections'][number]> = {},
  ): Directory['connections'][number] => ({
    kind: 'messages',
    from,
    to,
    state: 'active',
    lastActivity: NOW,
    ...over,
  });
  const a = at('a', 'laptop');
  const c = at('c', 'sams');
  const counts = (connections: Directory['connections']) =>
    groups(directory({ connections }))[0].blocks[0].rows.map((row) => row.connected);
  expect(counts([connect(a, at('b', 'server'), { kind: 'leads' })])).toEqual([0, 0, 0]);
  expect(counts([connect(a, c), connect(a, c, { kind: 'leads' })])).toEqual([1, 0, 0]);
  expect(counts([connect(a, c), connect(c, a)])).toEqual([1, 0, 1]);
  expect(counts([connect(a, c, { state: 'done' })])).toEqual([0, 0, 0]);
  expect(counts([connect(a, c, { lastActivity: NOW - 25 * HOUR })])).toEqual([0, 0, 0]);
  expect(counts([connect(a, c, { kind: 'leads', lastActivity: 0 })])).toEqual([1, 0, 0]);
});

it('a machine the directory doesn’t list leaves its agent out of nothing', () => {
  const sessions = [session('a', 'Orphan', 'unknown')];
  const [group] = groups(directory({ sessions }));
  expect(group.blocks[0].rows[0].machine).toMatchObject({ online: null });
});

it('500 sessions filter under 100 ms', () => {
  const sessions = Array.from({ length: 500 }, (_, i) =>
    session(`s${i}`, `Agent ${i}`, i % 2 ? 'laptop' : 'server', {
      openedBy: i % 5 ? { machine: i % 2 ? 'server' : 'laptop', session: `s${i - 1}` } : null,
    }),
  );
  const many = directory({ sessions });
  groups(many);
  const runs = Array.from({ length: 5 }, () => {
    const start = performance.now();
    expect(groups(many, { text: 'agent 4', picked: { machine: ['laptop'] } })[0].count).toBe(70);
    return performance.now() - start;
  });
  expect(Math.min(...runs)).toBeLessThan(100);
});
