import { EMIT_RULES, HOST_RULES } from '@conduit/workspace/contracts/host-rules';
import { qualify } from '@conduit/workspace/contracts/machine-id';
import type { WebviewToHost } from '@conduit/workspace/protocol';
import { expect, it } from 'vitest';
import { mapFields, nested } from './qualify-message';
import { qualifyMessage, routeMessage } from './router';

const machine = crypto.randomUUID();
const prefix = (v: string) => qualify(machine, v);
it('every message type round-trips through a machine prefix', () => {
  for (const [type, rule] of [...Object.entries(HOST_RULES), ...Object.entries(EMIT_RULES)]) {
    const fields = 'fields' in rule ? rule.fields : {};
    const values = Object.fromEntries(
      Object.entries(fields)
        .filter(([, kind]) => kind !== 'nested')
        .map(([key]) => [key, 'value']),
    );
    const msg = { type, ...values };
    const qualified = mapFields(msg, fields, prefix);
    for (const [key, kind] of Object.entries(fields)) {
      if (kind === 'nested') continue;
      expect(Reflect.get(qualified, key), `${type}.${key}`).toBe(
        // An address keeps its own machine: router-reparent.test.ts.
        ['relative', 'text', 'space', 'address'].includes(kind) ? 'value' : prefix('value'),
      );
    }
    expect(mapFields(qualified, fields, (v) => v.slice(prefix('').length))).toEqual(msg);
  }
});
it('every nested field has a handler', () => {
  const keys = [];
  for (const [type, rule] of [...Object.entries(HOST_RULES), ...Object.entries(EMIT_RULES)]) {
    if ('fields' in rule)
      for (const [key, kind] of Object.entries(rule.fields))
        if (kind === 'nested') keys.push(`${type}.${key}`);
  }
  expect(Object.keys(nested).sort()).toEqual(keys.sort());
});
it('local messages are the same object', () => {
  const msg = { type: 'watchFiles', paths: ['/a', '/b'] } as const;
  const local = { ...msg, paths: [...msg.paths] };
  expect(routeMessage(local).message).toBe(local);
  const event = { type: 'fileChanged', path: '/a' } as const;
  expect(qualifyMessage(null, event)).toBe(event);
});
it('a Windows path keeps its drive', () => {
  const path = String.raw`C:\Users\a:b`;
  expect(routeMessage({ type: 'readDir', path: prefix(path) })).toEqual({
    machine,
    message: { type: 'readDir', path },
  });
});
it('rejects two machines in one message including inside nested fields', () => {
  expect(() =>
    routeMessage({ type: 'fsMove', from: prefix('/a'), to: qualify(crypto.randomUUID(), '/b') }),
  ).toThrow();
  expect(() => routeMessage({ type: 'fsCopy', from: prefix('/a'), to: '/b' })).toThrow();
  expect(() =>
    routeMessage({
      type: 'mcp:replay',
      requestId: 1,
      expectedToken: '',
      draft: { point: { kind: 'session', sessionId: prefix(prefix('a')) }, assignment: null },
    }),
  ).toThrow();
});
it('qualifies map keys and nested ids, leaving text alone', () => {
  expect(
    qualifyMessage(machine, {
      type: 'repoDelta',
      sessionId: 's',
      full: true,
      repos: { '/repo': { removed: true } },
    }),
  ).toEqual({
    type: 'repoDelta',
    sessionId: prefix('s'),
    full: true,
    repos: { [prefix('/repo')]: { removed: true } },
  });
  const schedule = {
    sessionId: prefix('s'),
    message: prefix('plain text'),
    trigger: { kind: 'in', delayMs: 1 },
  } as const;
  expect(routeMessage({ type: 'timer:set', schedule })).toMatchObject({
    machine,
    message: { schedule: { sessionId: 's', message: schedule.message } },
  });
});
it('preserves cloud spaces and refuses remote shell paths', () => {
  expect(
    routeMessage({
      type: 'session:setProject',
      sessionId: prefix('a'),
      projectId: 'space',
      confirmedGains: [],
    }),
  ).toMatchObject({ machine, message: { sessionId: 'a', projectId: 'space' } });
  expect(routeMessage({ type: 'revealInExplorer', path: prefix('/a') }).refused).toBeTruthy();
});
it('of all that stays on this computer, only a log line may name another machine', () => {
  const passed = Object.entries(HOST_RULES)
    .filter(([, rule]) => rule.owner !== 'engine')
    .map(([type]) => ({ type, data: { sessionId: prefix('s') } }) as unknown as WebviewToHost)
    .filter((message) => !routeMessage(message).refused);
  expect(passed.map(({ type }) => type)).toEqual(['log']);
});
it.each(['git:commitDiffResult', 'git:rangeDiffResult'] as const)(
  'preserves relative files for %s',
  (type) => {
    const msg = { type, files: [{ path: 'a' }] };
    expect(mapFields(msg, EMIT_RULES[type].fields, prefix)).toEqual(msg);
  },
);
it('qualifies session folders, MCP lookups and path candidates', () => {
  const mapped = (type: keyof typeof EMIT_RULES, fields: object) =>
    mapFields({ type, ...fields }, EMIT_RULES[type].fields, prefix);
  const sessions = (v: string) => [
    {
      id: v,
      home: v,
      roots: [v],
      repos: [{ folder: v }],
      agentScope: { unseen: [v], stillSeen: [v], typeable: [v], pasted: v },
    },
  ];
  const state = (v: string) => ({
    requests: { open: [{ requester: v, thread: v, messageId: v, supersededBy: v }] },
    sessions: { [v]: { handle: v } },
    attention: [{ handle: v, id: v }],
    threads: [{ unreadFor: [v, 'you'] }],
  });
  const results = (v: string) => [{ candidates: [{ absPath: v, repoRoot: v }] }];
  expect(mapped('state', { sessions: sessions('s') })).toMatchObject({
    sessions: sessions(prefix('s')),
  });
  expect(mapped('mcp:state', { state: state('s') })).toMatchObject({ state: state(prefix('s')) });
  expect(mapped('resolvePathTokenResult', { results: results('s') })).toMatchObject({
    results: results(prefix('s')),
  });
});
it('keeps conduit and you as people-facing words in remote requests, asks and threads', () => {
  const map = (type: keyof typeof EMIT_RULES, fields: object) =>
    mapFields({ type, ...fields }, EMIT_RULES[type].fields, prefix);
  expect(
    map('mcp:state', {
      state: {
        requests: {
          open: [
            { requester: 'conduit', withdrawnBy: 'conduit' },
            { requester: 'you' },
            { requester: 'claude-1', withdrawnBy: 'requester' },
          ],
        },
        threads: [{ participants: ['conduit', 'you', 'claude-1'], unreadFor: ['you'] }],
      },
    }),
  ).toMatchObject({
    state: {
      requests: {
        open: [
          { requester: 'conduit', withdrawnBy: 'conduit' },
          { requester: 'you' },
          { requester: prefix('claude-1'), withdrawnBy: 'requester' },
        ],
      },
      threads: [{ participants: ['conduit', 'you', prefix('claude-1')], unreadFor: ['you'] }],
    },
  });
  expect(
    map('mcp:asksSnapshot', {
      asks: [{ callerHandle: 'conduit' }, { callerHandle: 'you' }, { callerHandle: 'claude-1' }],
    }),
  ).toMatchObject({
    asks: [
      { callerHandle: 'conduit' },
      { callerHandle: 'you' },
      { callerHandle: prefix('claude-1') },
    ],
  });
  expect(
    map('mcp:thread', {
      thread: {
        messages: [
          {
            from: 'conduit',
            to: ['you', 'claude-1'],
            recipients: { conduit: {}, you: {}, 'claude-1': {} },
          },
        ],
      },
    }),
  ).toMatchObject({
    thread: {
      messages: [
        {
          from: 'conduit',
          to: ['you', prefix('claude-1')],
          recipients: { conduit: {}, you: {}, [prefix('claude-1')]: {} },
        },
      ],
    },
  });
});

it('merges sessions only from the sending machine, even before the first local snapshot', async () => {
  const { createStateMerger } = await import('./router');
  const merge = createStateMerger<{ sessions: { id: string }[]; settings: string }>(true);
  const local = { sessions: [{ id: 'l' }], settings: 'this' };
  const remote = { sessions: [{ id: prefix('r') }], settings: 'other' };
  expect(merge(remote, machine)).toBeNull();
  expect(merge(local, null)).toEqual({
    ...local,
    sessions: [...local.sessions, ...remote.sessions],
  });
  expect(merge({ ...remote, sessions: [] }, machine)).toEqual(local);
});
it('uses a remote base without a local engine', async () => {
  const { createStateMerger } = await import('./router');
  const first = { sessions: [{ id: 'x' }] };
  expect(createStateMerger()(first, machine)).toEqual(first);
});

it('sends Mark all read to the machine it names, or to the one of its agent', () => {
  const call = { type: 'mcp:markAllRead', requestId: 1, upTo: '2026-12-28T10:00:00.000Z' } as const;
  expect(routeMessage(call)).toEqual({ machine: null, message: call });
  expect(routeMessage({ ...call, machine })).toEqual({ machine, message: call });
  expect(routeMessage({ ...call, sessionId: prefix('s') })).toEqual({
    machine,
    message: { ...call, sessionId: 's' },
  });
  expect(() =>
    routeMessage({ ...call, machine: crypto.randomUUID(), sessionId: prefix('s') }),
  ).toThrow('Multiple machines');
});

it('takes the machine off what names an agent or an item there', () => {
  const sent = routeMessage({
    type: 'attention:seen',
    episodes: [{ sessionId: prefix('s'), episode: 1 }],
  });
  expect(sent).toEqual({
    machine,
    message: { type: 'attention:seen', episodes: [{ sessionId: 's', episode: 1 }] },
  });
  const quiet = routeMessage({
    type: 'attention:quiet',
    target: { threadId: prefix('t') },
    until: null,
  });
  expect(quiet).toMatchObject({ machine, message: { target: { threadId: 't' } } });
});
