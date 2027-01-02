import { type Channel, ChannelClosed, createChannels } from '@conduit/protocol/network/channel';
import type { NetworkEvent } from '@conduit/protocol/network/directory';
import { networkErrorCode } from '@conduit/protocol/network/result';
import { DOWNLOAD_CHUNK_BYTES } from '@conduit/workspace/contracts/download';
import { qualify } from '@conduit/workspace/contracts/machine-id';
import type { WebviewToHost } from '@conduit/workspace/protocol';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { subscribeMachineBack } from './machine-store';
import { reason } from './remote-session';
import { createTransport } from './transport';

const machine = crypto.randomUUID();
const sessionId = qualify(machine, 'one');
const settled = () => new Promise((done) => setTimeout(done, 5));
function setup(
  online: boolean | 'connecting' | 'reading' = true,
  here: string | null = null,
  machineListed = true,
  owner = false,
  log?: Parameters<typeof createTransport>[0]['log'],
) {
  let event: (e: NetworkEvent) => void = () => {};
  const received = vi.fn();
  const closed = vi.fn();
  const accepted = new Set<Channel>();
  const server = createChannels({
    first: false,
    post: (f) => client.receive(f),
    accept(ch: Channel) {
      ch.onClose(closed);
      accepted.add(ch);
      ch.onMessage((body) => received(JSON.parse(body), ch));
    },
  });
  const client = createChannels({
    first: true,
    post: (f) => server.receive(f),
    accept: () => {
      throw Error();
    },
  });
  const opens = async (_to: string, kind: Channel['kind'], name: string) => client.open(kind, name);
  const open = vi.fn(opens);
  const closeViews = vi.fn();
  const terminal = vi.fn();
  const closeSession = vi.fn();
  const askDirectory = vi.fn();
  const left = vi.fn();
  const offState = vi.fn(),
    offEvent = vi.fn();
  let change = () => {};
  const transport = createTransport({
    log,
    askDirectory,
    terminal,
    closeSession,
    left,
    owner: () => owner,
    here,
    peer: {
      open,
      state: () => (online === 'connecting' ? online : online ? 'online' : 'offline'),
      onState: (cb) => {
        change = cb;
        return offState;
      },
      onEvent: (cb) => {
        event = cb;
        return offEvent;
      },
    },
    online: () => online === true && machineListed,
    closeViews,
  });
  const emit = vi.fn();
  transport.subscribe(emit);
  return {
    transport,
    event,
    emit,
    left,
    received,
    closed,
    open,
    opens,
    closeViews,
    terminal,
    closeSession,
    askDirectory,
    offState,
    offEvent,
    closeChannels() {
      for (const ch of accepted) ch.close('machine_offline');
    },
    state(value: typeof online) {
      online = value;
      change();
    },
  };
}
afterEach(() => vi.useRealTimers());
it('a revoke event closes open views and rejects pending calls', async () => {
  const { transport, event, closeViews, closed } = setup();
  transport.post({ type: 'term:start', sessionId, cols: 80, rows: 24 });
  const pending = transport.calls(machine).writeFile('/x', 'secret');
  await Promise.resolve();
  event({
    t: 'directory',
    from: 1,
    to: 2,
    changed: {},
    removed: { machines: [machine], sessions: [], people: [], networks: [], spaces: [] },
  });
  expect(await pending).toEqual({ ok: false, error: 'You no longer have access' });
  expect(closeViews).toHaveBeenCalledWith(machine, 'You no longer have access');
  expect(closed).toHaveBeenCalledTimes(2);
});
it('an offline machine returns offline immediately without opening a channel', async () => {
  const { transport, open } = setup(false);
  expect(await transport.calls(machine).folders.recent()).toEqual({ ok: false, error: 'offline' });
  expect(open).not.toHaveBeenCalled();
});
it('a silent folder request times out at 10 s', async () => {
  vi.useFakeTimers();
  const { transport } = setup();
  const reply = vi.fn();
  const pending = transport.calls(machine).folders.list({ path: null, hidden: false }).then(reply);
  await vi.advanceTimersByTimeAsync(9999);
  expect(reply).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(reply).toHaveBeenCalledWith({ ok: false, error: 'timeout' });
  await pending;
});
it('multiplexes calls and routes events with their machine', async () => {
  const { transport, received, emit } = setup();
  const calls = transport.calls(machine);
  const a = calls.previewOrigin('/first');
  const b = calls.previewOrigin('/second');
  await vi.waitFor(() => expect(received).toHaveBeenCalledTimes(2));
  for (const [msg, ch] of received.mock.calls.reverse()) {
    expect(msg.call).toBe('previewOrigin');
    await ch.send(
      JSON.stringify({ id: msg.id, ok: true, value: { origin: msg.args[0], token: 'token' } }),
    );
  }
  expect((await a).origin).toBe('/first');
  expect((await b).origin).toBe('/second');
  await received.mock.calls[0][1].send(
    JSON.stringify({ message: { type: 'fileChanged', path: '/x' } }),
  );
  expect(emit).toHaveBeenCalledWith({ type: 'fileChanged', path: qualify(machine, '/x') }, machine);
});
it('attaches on demand and drops input after disconnection', async () => {
  const { transport, received, open, emit } = setup();
  expect(open).not.toHaveBeenCalled();
  transport.post({ type: 'term:start', sessionId, cols: 80, rows: 24 });
  await vi.waitFor(() => expect(received).toHaveBeenCalledTimes(1));
  const [msg, ch] = received.mock.calls[0];
  expect(msg).toEqual({ t: 'attach', cols: 80, rows: 24 });
  await ch.send(JSON.stringify({ t: 'output', data: 'hello' }));
  expect(emit).toHaveBeenCalledWith({ type: 'term:data', sessionId, data: 'hello' }, machine);
  ch.close('machine_offline');
  transport.post({ type: 'term:input', sessionId, data: 'x' });
  expect(open).toHaveBeenCalledTimes(1);
});
it('says when a request left, and on which connection', async () => {
  const { transport, received, left } = setup();
  transport.post({ type: 'readFile', path: qualify(machine, '/x') });
  transport.post({ type: 'term:start', sessionId, cols: 80, rows: 24 });
  expect(left).not.toHaveBeenCalled();
  await vi.waitFor(() => expect(received).toHaveBeenCalledTimes(2));
  const sent = left.mock.calls.map(([to, message, connection]) => [to, message.type, connection]);
  const ids = received.mock.calls.map(([, ch]) => ch.connectionId);
  expect(sent).toHaveLength(2);
  expect(sent).toContainEqual([machine, 'readFile', expect.any(String)]);
  expect(sent).toContainEqual([machine, 'term:start', expect.any(String)]);
  expect(new Set(sent.map(([, , connection]) => connection))).toEqual(new Set(ids));
  expect(left).toHaveBeenCalledWith(machine, { type: 'readFile', path: '/x' }, expect.any(String));
});
it('allows the engine its full ten seconds to search before the 12 s deadline', async () => {
  vi.useFakeTimers();
  const { transport } = setup();
  const reply = vi.fn();
  const pending = transport
    .calls(machine)
    .folders.search({ id: crypto.randomUUID(), under: '/home', text: 'a', hidden: false })
    .then(reply);
  await vi.advanceTimersByTimeAsync(11999);
  expect(reply).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  await pending;
  expect(reply).toHaveBeenCalledWith({ ok: false, error: 'timeout' });
});

const start = { type: 'term:start', sessionId, cols: 90, rows: 22 } as const;
const gone = (
  sessions: string[] = [],
  machines: string[] = [],
): Extract<NetworkEvent, { t: 'directory' }> => ({
  t: 'directory',
  from: 1,
  to: 2,
  changed: {},
  removed: {
    machines,
    sessions: sessions.map((session) => ({ machine, session })),
    people: [],
    networks: [],
    spaces: [],
  },
});
async function attach(s: ReturnType<typeof setup>, id = sessionId): Promise<Channel> {
  const n = s.received.mock.calls.length;
  s.transport.post({ ...start, sessionId: id });
  await vi.waitFor(() => expect(s.received.mock.calls.length).toBeGreaterThan(n));
  return s.received.mock.calls[n][1];
}
it.each(['visible', 'changes:subscribe', 'watchFiles'] as const)(
  'splits %s by machine and clears stale sets',
  async (type) => {
    const s = setup();
    const field = type === 'visible' ? 'ids' : type === 'watchFiles' ? 'paths' : 'sessionIds';
    const message = (values: string[]) =>
      type === 'visible'
        ? { type, ids: values }
        : type === 'watchFiles'
          ? { type, paths: values }
          : { type, sessionIds: values };
    s.transport.post(message(['local', sessionId, qualify(crypto.randomUUID(), 'other')]));
    await vi.waitFor(() => expect(s.received).toHaveBeenCalledTimes(2));
    expect(s.received.mock.calls.map(([m]) => m.post[field])).toEqual([['one'], ['other']]);
    s.transport.post(message([]));
    await vi.waitFor(() => expect(s.received).toHaveBeenCalledTimes(4));
    expect(s.received.mock.calls.slice(2).map(([m]) => m.post[field])).toEqual([[], []]);
  },
);
it.each(['removed', 'refused', 'closed'])('ends only the affected session on %s', async (kind) => {
  const s = setup();
  const first = await attach(s);
  const second = await attach(s, qualify(machine, 'two'));
  const save = s.transport.calls(machine).writeFile('/f', '');
  await vi.waitFor(() => expect(s.received).toHaveBeenCalledTimes(3));
  if (kind === 'removed') s.event(gone(['two']));
  else if (kind === 'closed') second.close('no_access');
  else
    await expect(
      second.send(JSON.stringify({ t: 'refused', error: 'no_access' })),
    ).rejects.toMatchObject({ code: 'no_access' });
  expect(s.closeSession).toHaveBeenCalledWith(
    qualify(machine, 'two'),
    kind === 'removed' ? 'This session is no longer available' : 'You no longer have access',
  );
  expect(s.closeViews).not.toHaveBeenCalled();
  await first.send(JSON.stringify({ t: 'output', data: 'live' }));
  const [msg, ch] = s.received.mock.calls[2];
  await ch.send(JSON.stringify({ id: msg.id, ok: true, value: { ok: true, path: '/f' } }));
  expect(await save).toEqual({ ok: true, path: '/f' });
});
it('splits oversized input without splitting a Unicode scalar', async () => {
  const s = setup();
  await attach(s);
  const data = `${'x'.repeat(1048575)}🥝z`;
  s.transport.post({ type: 'term:input', sessionId, data });
  await vi.waitFor(() => expect(s.received.mock.calls.length).toBe(18));
  expect(s.received.mock.calls.slice(1).map(([m]) => m.data.length)).toEqual([
    ...Array(15).fill(65_536),
    65_535,
    3,
  ]);
  expect(
    s.received.mock.calls
      .slice(1)
      .map(([m]) => m.data)
      .join(''),
  ).toBe(data);
});
it.each(['presence', 'peer'])(
  'restores sizes and watches without replaying input on %s recovery',
  async (kind) => {
    const s = setup();
    await attach(s);
    s.transport.post({ type: 'term:resize', sessionId, cols: 100, rows: 40 });
    s.transport.post({ type: 'watchFiles', paths: [qualify(machine, '/a')] });
    await vi.waitFor(() => expect(s.received).toHaveBeenCalledTimes(3));
    const change = (online: boolean) =>
      kind === 'peer' ? s.state(online) : s.event({ t: 'presence', machine, online, at: 5 });
    change(false);
    expect(s.terminal).toHaveBeenCalledWith(sessionId, {
      t: 'refused',
      error: kind === 'peer' ? 'cloud_unreachable' : 'machine_offline',
    });
    s.transport.post({ type: 'term:input', sessionId, data: 'never' });
    expect(s.open).toHaveBeenCalledTimes(2);
    change(true);
    await vi.waitFor(() => expect(s.received).toHaveBeenCalledTimes(5));
    const messages = s.received.mock.calls.map(([m]) => m);
    expect(messages[1]).toEqual({ t: 'resize', cols: 100, rows: 40 });
    expect(messages.slice(3)).toEqual(
      expect.arrayContaining([
        { t: 'attach', cols: 100, rows: 40 },
        { post: { type: 'watchFiles', paths: ['/a'] } },
      ]),
    );
  },
);
it('changes the held terminal reason between machine presence and Cloud reachability', async () => {
  const s = setup();
  await attach(s);
  const presence = (online: boolean) => s.event({ t: 'presence', machine, online, at: 5 });

  presence(false);
  expect(s.terminal).toHaveBeenLastCalledWith(sessionId, {
    t: 'refused',
    error: 'machine_offline',
  });

  s.state(false);
  expect(s.terminal).toHaveBeenLastCalledWith(sessionId, {
    t: 'refused',
    error: 'cloud_unreachable',
  });

  s.state(true);
  expect(s.terminal).toHaveBeenLastCalledWith(sessionId, {
    t: 'refused',
    error: 'machine_offline',
  });
  expect(s.closeViews).not.toHaveBeenCalled();

  presence(true);
  await vi.waitFor(() => expect(s.received).toHaveBeenCalledTimes(2));
  expect(s.received.mock.calls[1][0]).toEqual({ t: 'attach', cols: 90, rows: 22 });
});
it('a revoke while offline still closes views', async () => {
  const s = setup();
  await attach(s);
  s.state(false);
  s.event(gone([], [machine]));
  expect(s.closeViews).toHaveBeenCalledWith(machine, 'You no longer have access');
  s.state(true);
  expect(s.open).toHaveBeenCalledTimes(1);
});
it('settles a silent save after 30s and never sends a late call', async () => {
  vi.useFakeTimers();
  const s = setup();
  let accept: (ch: Channel) => void = () => {};
  const send = vi.fn();
  s.open.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        accept = resolve;
      }),
  );
  const saved = vi.fn();
  void s.transport.calls(machine).writeFile('/a', '').then(saved);
  await vi.advanceTimersByTimeAsync(30000);
  expect(saved).toHaveBeenCalledWith({ ok: false, error: 'The machine took too long to respond' });
  accept({
    kind: 'rpc',
    name: 'workbench',
    connectionId: '',
    send,
    onClose: vi.fn(),
    close: vi.fn(),
    onMessage: vi.fn(),
  });
  await vi.advanceTimersByTimeAsync(1);
  expect(send).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
});
it('filters owner events, unsolicited replies and duplicates', async () => {
  const s = setup();
  s.transport.post({ type: 'md:image', requestId: 7, path: qualify(machine, '/file') });
  await vi.waitFor(() => expect(s.received).toHaveBeenCalledTimes(1));
  const ch = s.received.mock.calls[0][1];
  for (const message of [
    { type: 'library:state' },
    { type: 'md:imageResult', requestId: 9 },
    { type: 'md:imageResult', requestId: 7 },
    { type: 'md:imageResult', requestId: 7 },
  ])
    await ch.send(JSON.stringify({ message }));
  expect(s.emit.mock.calls).toEqual([[{ type: 'md:imageResult', requestId: 7 }, machine]]);
});
it.each(['win:list', 'remote:state', 'made-up'])(
  'refuses %s from a remote channel',
  async (type) => {
    const s = setup();
    s.transport.post({ type: 'readDir', path: qualify(machine, '/a'), auto: true });
    await vi.waitFor(() => expect(s.received).toHaveBeenCalledTimes(1));
    await expect(
      s.received.mock.calls[0][1].send(JSON.stringify({ message: { type } })),
    ).rejects.toMatchObject({ code: 'invalid' });
    // Only the folder that was waiting hears that no list is coming.
    expect(s.emit.mock.calls.map(([message]) => message.type)).toEqual(['dirEntries']);
  },
);
it('replaces the terminal and ignores stale input, reports replay and exit', async () => {
  const s = setup();
  await attach(s);
  s.transport.post({ type: 'term:input', sessionId, data: 'stale' });
  const ch = await attach(s);
  expect(s.closed).toHaveBeenCalledTimes(1);
  expect(s.received).toHaveBeenCalledTimes(2);
  await ch.send(JSON.stringify({ t: 'snapshot', data: 'ab', cols: 100, rows: 20 }));
  expect(s.emit).toHaveBeenCalledWith(
    {
      type: 'term:data',
      sessionId,
      data: 'ab',
      replay: [{ length: 2, geometry: { cols: 100, rows: 20 } }],
    },
    machine,
  );
  await expect(ch.send(JSON.stringify({ t: 'ended', code: 4 }))).rejects.toMatchObject({
    code: null,
  });
  expect(s.emit).toHaveBeenCalledWith({ type: 'term:exit', sessionId, code: 4 }, machine);
});
it('closes a late terminal and cleans up peer and event listeners', async () => {
  const s = setup();
  const listener = vi.fn();
  s.transport.subscribe(listener)();
  s.transport.post(start);
  s.transport.post({ type: 'term:dispose', sessionId });
  await vi.waitFor(() => expect(s.closed).toHaveBeenCalledTimes(1));
  await (await attach(s)).send(JSON.stringify({ t: 'output', data: 'test' }));
  expect(listener).not.toHaveBeenCalled();
  s.transport.close();
  expect(s.offState).toHaveBeenCalledTimes(1);
  expect(s.offEvent).toHaveBeenCalledTimes(1);
  expect(s.closeViews).not.toHaveBeenCalled();
});
it('validates folder listings, clears deadlines and distinguishes denied from offline', async () => {
  vi.useFakeTimers();
  const s = setup();
  const folders = s.transport.calls(machine).folders;
  for (const response of [
    { ok: true, value: { ok: true, value: { path: '/a' } } },
    { ok: false, error: 'no_access' },
  ]) {
    const answer = folders.list({ path: null, hidden: false });
    await vi.advanceTimersByTimeAsync(1);
    const [msg, ch] = s.received.mock.calls.at(-1) ?? [];
    await ch.send(JSON.stringify({ id: msg.id, ...response }));
    expect(await answer).toEqual({ ok: false, error: response.ok ? 'blocked' : 'denied' });
    expect(vi.getTimerCount()).toBe(0);
  }
});
it('reports an rpc failure to a post sender', async () => {
  const s = setup();
  s.open.mockRejectedValueOnce(new Error());
  s.transport.post({ type: 'readDir', path: qualify(machine, '/a') });
  await vi.waitFor(() =>
    expect(s.emit).toHaveBeenCalledWith({ type: 'error', message: expect.any(String) }, machine),
  );
});
it.each(['locked', 'disabled', 'signed-out'])('closes open work on %s', async (kind) => {
  const s = setup();
  await attach(s);
  if (kind === 'signed-out') s.event({ t: 'signed-out' });
  else
    s.event({
      t: 'directory',
      from: 1,
      to: 2,
      removed: { machines: [], sessions: [], spaces: [], people: [], networks: [] },
      changed: {
        machines: [
          kind === 'locked'
            ? { id: machine, name: 'X', access: 'locked', owner: machine }
            : {
                id: machine,
                name: 'X',
                access: 'owner',
                owner: machine,
                online: true,
                remoteAccess: false,
                version: '1',
                form: 'full',
                system: 'linux',
                lastSeen: 1,
                agents: [],
              },
        ],
      },
    });
  expect(s.closed).toHaveBeenCalledTimes(1);
  if (kind === 'signed-out')
    expect(s.closeViews).not.toHaveBeenCalledWith(machine, 'You no longer have access');
  else
    expect(s.closeViews).toHaveBeenCalledWith(
      machine,
      reason(kind === 'disabled' ? 'remote_off' : 'no_access'),
    );
});
it('returns a network failure for offline machine settings', async () => {
  expect(await setup(true, null, false).transport.calls(machine).machine.settings()).toEqual({
    ok: false,
    error: 'machine_offline',
  });
});
it('tells an RPC caller when Cloud is already unreachable', async () => {
  expect(await setup(false).transport.calls(machine).machine.settings()).toEqual({
    ok: false,
    error: 'cloud_unreachable',
  });
});
it('rejects an invalid machine settings response', async () => {
  const s = setup();
  const result = s.transport.calls(machine).machine.settings();
  await vi.waitFor(() => expect(s.received).toHaveBeenCalledTimes(1));
  const [msg, ch] = s.received.mock.calls[0];
  await ch.send(
    JSON.stringify({ id: msg.id, ok: true, value: { ok: true, value: { name: 'A' } } }),
  );
  expect(await result).toEqual({ ok: false, error: 'invalid' });
});
it('rejects a reply with a missing or wrong correlation key', async () => {
  const s = setup();
  s.transport.post({ type: 'md:image', requestId: 3, path: qualify(machine, '/a') });
  await vi.waitFor(() => expect(s.received).toHaveBeenCalledTimes(1));
  const ch = s.received.mock.calls[0][1];
  for (const message of [{ type: 'md:imageResult' }, { type: 'git:headBlobResult', requestId: 3 }])
    await ch.send(JSON.stringify({ message }));
  expect(s.emit).not.toHaveBeenCalled();
});
it('resends facts on reconnect and reports a null exit without claiming success', async () => {
  const s = setup();
  await attach(s);
  s.transport.post({ type: 'term:facts', sessionId, facts: { cell: [10, 20] } });
  await vi.waitFor(() => expect(s.received).toHaveBeenCalledTimes(2));
  s.state(false);
  s.state(true);
  await vi.waitFor(() => expect(s.received).toHaveBeenCalledTimes(4));
  expect(s.received.mock.calls[3][0]).toEqual({
    post: { type: 'term:facts', sessionId: 'one', facts: { cell: [10, 20] } },
  });
  const ch = s.received.mock.calls[2][1];
  await expect(ch.send(JSON.stringify({ t: 'ended', code: null }))).rejects.toMatchObject({
    code: null,
  });
  expect(s.terminal).toHaveBeenCalledWith(sessionId, { t: 'ended', code: null });
  expect(s.emit).toHaveBeenCalledWith({ type: 'term:exit', sessionId, code: -1 }, machine);
});
it('reports a remote post to an offline machine', () => {
  const s = setup(true, null, false);
  s.transport.post({ type: 'readDir', path: qualify(machine, '/a') });
  expect(s.emit).toHaveBeenCalledWith(
    { type: 'error', message: 'The machine is offline' },
    machine,
  );
});
it('answers a question’s Send at once when its machine is offline', () => {
  const { transport, emit } = setup(true, null, false);
  transport.post({
    type: 'mcp:requestAnswer',
    requestId: qualify(machine, 'r_1'),
    answer: { outcome: 'answered', text: 'Later' },
  });
  expect(emit.mock.calls.map(([message]) => message)).toEqual([
    {
      type: 'mcp:requestResult',
      requestId: qualify(machine, 'r_1'),
      result: {
        ok: false,
        reason: 'peer_unreachable',
        message: 'Not sent. The machine is offline',
        request: null,
      },
    },
  ]);
});
it('removes revoked rows from later state merges without waiting for another remote update', async () => {
  const s = setup();
  s.transport.post({ type: 'readDir', path: qualify(machine, '/a') });
  await vi.waitFor(() => expect(s.received).toHaveBeenCalledTimes(1));
  const ch = s.received.mock.calls[0][1];
  await ch.send(
    JSON.stringify({ message: { type: 'state', sessions: [{ id: 'one' }, { id: 'two' }] } }),
  );
  s.event(gone(['two']));
  expect(s.emit).toHaveBeenLastCalledWith(
    { type: 'state', sessions: [{ id: sessionId }] },
    machine,
  );
  s.event(gone([], [machine]));
  expect(s.emit).toHaveBeenLastCalledWith({ type: 'state', sessions: [] }, machine);
});
it('attaches on demand without replacing other visible sessions or opening a terminal', async () => {
  const s = setup();
  s.transport.post({ type: 'visible', ids: [qualify(machine, 'two')] });
  const attached = s.transport.attachSession(sessionId);
  await vi.waitFor(() => expect(s.received).toHaveBeenCalledTimes(2));
  const [msg, ch] = s.received.mock.calls[1];
  expect(msg.post).toEqual({ type: 'visible', ids: ['two', 'one'] });
  expect(s.open).toHaveBeenCalledTimes(1);
  await ch.send(JSON.stringify({ message: { type: 'state', sessions: [{ id: 'one' }] } }));
  expect(await attached).toBe(true);
  expect(await s.transport.attachSession(sessionId)).toBe(true);
  expect(s.received).toHaveBeenCalledTimes(2);
});
it.each(['machine_offline', 'cloud_unreachable'] as const)(
  'keeps a tab restoration pending after a %s dial while the directory stays ready',
  async (code) => {
    vi.useFakeTimers();
    const s = setup();
    s.transport.refresh(shared());
    s.open.mockRejectedValueOnce(new ChannelClosed(code));
    const completed = vi.fn();
    void s.transport.attachSession(sessionId, 'restore').then(completed);
    await vi.advanceTimersByTimeAsync(0);
    expect(completed).not.toHaveBeenCalled();
    expect(s.received).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(500);
    expect(s.open).toHaveBeenCalledTimes(2);
    expect(s.received).toHaveBeenCalledTimes(1);
    const [message, workbench] = s.received.mock.calls[0];
    expect(message.post).toEqual({ type: 'visible', ids: ['one'] });
    await workbench.send(JSON.stringify({ message: { type: 'state', sessions: [{ id: 'one' }] } }));
    expect(completed).toHaveBeenCalledExactlyOnceWith(true);
    expect(await s.transport.attachSession(sessionId, 'restore')).toBe(true);
    expect(s.received).toHaveBeenCalledTimes(1);
    s.transport.close();
  },
);

it('keeps the opening click pending through a first machine_offline dial', async () => {
  vi.useFakeTimers();
  const s = setup();
  s.transport.refresh(shared());
  s.open.mockRejectedValueOnce(new ChannelClosed('machine_offline'));
  const opened = vi.fn();
  void s.transport.attachSession(sessionId, 'person').then(opened);
  await vi.advanceTimersByTimeAsync(0);
  expect(opened).not.toHaveBeenCalled();
  expect(s.received).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(500);
  const [message, workbench] = s.received.mock.calls[0];
  expect(message.post).toEqual({ type: 'visible', ids: ['one'] });
  await workbench.send(JSON.stringify({ message: { type: 'state', sessions: [{ id: 'one' }] } }));
  expect(opened).toHaveBeenCalledExactlyOnceWith(true);
  expect(s.open).toHaveBeenCalledTimes(2);
  expect(s.received).toHaveBeenCalledTimes(1);
  s.transport.close();
});

it('ends a pressed deadline without taking a saved tab out of the workbench queue', async () => {
  vi.useFakeTimers();
  const s = setup();
  s.transport.refresh(shared());
  s.open.mockRejectedValueOnce(new ChannelClosed('machine_offline'));
  const restored = vi.fn();
  const opened = vi.fn();
  void s.transport.attachSession(sessionId, 'restore').then(restored);
  void s.transport.attachSession(sessionId, 'person').then(opened);
  await vi.advanceTimersByTimeAsync(0);
  s.event({ t: 'presence', machine, online: false, at: 1 });
  await vi.advanceTimersByTimeAsync(30_000);
  expect(opened).toHaveBeenCalledExactlyOnceWith(false);
  expect(restored).not.toHaveBeenCalled();
  s.event({ t: 'presence', machine, online: true, at: 2 });
  await vi.advanceTimersByTimeAsync(1);
  expect(s.received).toHaveBeenCalledTimes(1);
  const [, workbench] = s.received.mock.calls[0];
  await workbench.send(JSON.stringify({ message: { type: 'state', sessions: [{ id: 'one' }] } }));
  expect(restored).toHaveBeenCalledExactlyOnceWith(true);
  s.transport.close();
});

it('cancels the saved-tab caller without taking a person’s press out of the queue', async () => {
  vi.useFakeTimers();
  const s = setup();
  s.transport.refresh(shared());
  s.open.mockRejectedValueOnce(new ChannelClosed('machine_offline'));
  const controller = new AbortController();
  const restored = vi.fn();
  const opened = vi.fn();
  void s.transport.attachSession(sessionId, 'restore', controller.signal).then(restored);
  void s.transport.attachSession(sessionId, 'person').then(opened);
  await vi.advanceTimersByTimeAsync(0);
  controller.abort();
  await vi.advanceTimersByTimeAsync(0);
  expect(restored).toHaveBeenCalledExactlyOnceWith(false);
  expect(opened).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(500);
  expect(s.received).toHaveBeenCalledTimes(1);
  const [, workbench] = s.received.mock.calls[0];
  await workbench.send(JSON.stringify({ message: { type: 'state', sessions: [{ id: 'one' }] } }));
  expect(opened).toHaveBeenCalledExactlyOnceWith(true);
  s.transport.close();
});

it.each(['machine_offline', 'cloud_unreachable'] as const)(
  'reports %s once when a Dashboard click reaches its deadline',
  async (code) => {
    vi.useFakeTimers();
    const s = setup();
    s.transport.refresh(shared());
    s.open.mockRejectedValue(new ChannelClosed(code));
    const opened = vi.fn();
    const notices = () =>
      s.emit.mock.calls
        .map(([message]) => message)
        .filter((message) => message.type === 'session:attachTimedOut');
    void s.transport.attachSession(sessionId, 'person').then(opened);
    await vi.advanceTimersByTimeAsync(29_999);
    expect(opened).not.toHaveBeenCalled();
    expect(notices()).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(opened).toHaveBeenCalledExactlyOnceWith(false);
    expect(notices()).toEqual([
      { type: 'session:attachTimedOut', sessionId, message: reason(code) },
    ]);
    const dials = s.open.mock.calls.length;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(s.open).toHaveBeenCalledTimes(dials);
    expect(s.received).not.toHaveBeenCalled();
    expect(notices()).toHaveLength(1);
    s.transport.close();
  },
);

it('says a machine is slow, and not offline, when it was reached and never answered', async () => {
  vi.useFakeTimers();
  const s = setup();
  s.transport.refresh(shared());
  void s.transport.attachSession(sessionId, 'person');
  await vi.advanceTimersByTimeAsync(30_000);
  expect(s.received).toHaveBeenCalled();
  expect(
    s.emit.mock.calls.map(([m]) => m).filter((m) => m.type === 'session:attachTimedOut'),
  ).toEqual([{ type: 'session:attachTimedOut', sessionId, message: reason('timeout') }]);
  s.transport.close();
});

it.each(['no_access', 'not_found', 'session_ended'] as const)(
  'settles a restored tab without dialing again after %s',
  async (code) => {
    vi.useFakeTimers();
    const s = setup();
    s.transport.refresh(shared());
    s.open.mockRejectedValueOnce(new ChannelClosed(code));
    const result = s.transport.attachSession(sessionId, 'restore');
    await vi.advanceTimersByTimeAsync(0);
    expect(await result).toBe(false);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(s.open).toHaveBeenCalledTimes(1);
    s.transport.close();
  },
);

it.each(['closed', 'access removed'] as const)(
  'drops a waiting restore when its tab is %s',
  async (reason) => {
    vi.useFakeTimers();
    const s = setup();
    s.transport.refresh(shared());
    s.open.mockRejectedValueOnce(new ChannelClosed('machine_offline'));
    const view = new AbortController();
    const result = s.transport.attachSession(sessionId, 'restore', view.signal);
    await vi.advanceTimersByTimeAsync(0);
    if (reason === 'closed') view.abort();
    else s.event(gone([], [machine]));
    expect(await result).toBe(false);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(s.open).toHaveBeenCalledTimes(1);
    expect(s.received).not.toHaveBeenCalled();
    s.transport.close();
  },
);

it('an agent asked for while the connection is still being made comes once it is', async () => {
  const s = setup('connecting');
  const attached = s.transport.attachSession(sessionId);
  const again = s.transport.attachSession(sessionId);
  expect(s.open).not.toHaveBeenCalled();
  s.state(true);
  await vi.waitFor(() => expect(s.received).toHaveBeenCalled());
  const [msg, ch] = s.received.mock.calls[0];
  expect(msg.post).toEqual({ type: 'visible', ids: ['one'] });
  await ch.send(JSON.stringify({ message: { type: 'state', sessions: [{ id: 'one' }] } }));
  expect(await attached).toBe(true);
  expect(await again).toBe(true);
});
it('asks for it together with what is already shown', async () => {
  const s = setup('connecting');
  s.transport.post({ type: 'visible', ids: [qualify(machine, 'two')] });
  void s.transport.attachSession(sessionId);
  s.state(true);
  await vi.waitFor(() => expect(s.received).toHaveBeenCalled());
  expect(s.received.mock.calls.map(([v]) => v.post)).toEqual([
    { type: 'visible', ids: ['two', 'one'] },
  ]);
  s.transport.close();
});
it('says no at once when the connection fails, or the machine is known to be offline', async () => {
  const s = setup();
  s.transport.refresh(shared());
  s.state('connecting');
  const attached = s.transport.attachSession(sessionId);
  s.state(false);
  expect(await attached).toBe(false);
  const other = setup('connecting');
  other.event({ t: 'presence', machine, online: false, at: 1 });
  expect(await other.transport.attachSession(sessionId)).toBe(false);
});
it('asks for one agent at a time: the one asked for last', async () => {
  const s = setup();
  const first = s.transport.attachSession(sessionId, 'person');
  const second = s.transport.attachSession(qualify(machine, 'two'), 'person');
  expect(await first).toBe(false);
  await vi.waitFor(() => expect(s.received).toHaveBeenCalledTimes(2));
  const [msg, ch] = s.received.mock.calls[1];
  expect(msg.post).toEqual({ type: 'visible', ids: ['two'] });
  await ch.send(JSON.stringify({ message: { type: 'state', sessions: [{ id: 'two' }] } }));
  expect(await second).toBe(true);
});
it('stops asking a machine for the agent that was left for one of another machine', async () => {
  const s = setup();
  const first = s.transport.attachSession(sessionId, 'person');
  await vi.waitFor(() => expect(s.received).toHaveBeenCalledOnce());
  void s.transport.attachSession(qualify(crypto.randomUUID(), 'one'), 'person');
  expect(await first).toBe(false);
  await vi.waitFor(() =>
    expect(s.received.mock.calls.map(([v]) => v.post.ids)).toEqual([['one'], [], ['one']]),
  );
  s.transport.close();
});
describe('an agent the app asks for by itself', () => {
  const two = qualify(machine, 'two');
  const bring = (s: ReturnType<typeof setup>, ...ids: string[]) =>
    s.received.mock.calls[0][1].send(
      JSON.stringify({ message: { type: 'state', sessions: ids.map((id) => ({ id })) } }),
    );
  it('waits beside the one a person opens, whichever came first', async () => {
    const s = setup();
    const before = s.transport.attachSession(two);
    const opened = s.transport.attachSession(sessionId, 'person');
    const after = s.transport.attachSession(qualify(machine, 'three'));
    await vi.waitFor(() => expect(s.received).toHaveBeenCalledTimes(3));
    expect(s.received.mock.calls[2][0].post.ids.toSorted()).toEqual(['one', 'three', 'two']);
    await bring(s, 'one', 'two', 'three');
    expect(await Promise.all([before, opened, after])).toEqual([true, true, true]);
  });
  it('still comes when the person wanted it too and then opened another', async () => {
    const s = setup();
    const kept = s.transport.attachSession(two);
    void s.transport.attachSession(two, 'person');
    const opened = s.transport.attachSession(sessionId, 'person');
    await vi.waitFor(() =>
      expect(s.received.mock.lastCall?.[0].post.ids.toSorted()).toEqual(['one', 'two']),
    );
    await bring(s, 'one', 'two');
    expect(await Promise.all([kept, opened])).toEqual([true, true]);
  });
  it('leaves the person half a minute of their own', async () => {
    vi.useFakeTimers();
    const s = setup(false);
    const said = vi.fn();
    void s.transport.attachSession(sessionId);
    await vi.advanceTimersByTimeAsync(20_000);
    void s.transport.attachSession(sessionId, 'person').then(said);
    await vi.advanceTimersByTimeAsync(29_000);
    expect(said).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1000);
    expect(said).toHaveBeenCalledExactlyOnceWith(false);
  });
  it('does not make a machine that refuses be asked more often', async () => {
    vi.useFakeTimers();
    const s = setup();
    s.received.mockImplementation((_msg, ch: Channel) => ch.close('no_access'));
    s.transport.refresh(shared());
    void s.transport.attachSession(sessionId);
    await vi.advanceTimersByTimeAsync(5000);
    const asked = s.open.mock.calls.length;
    for (let i = 0; i < 5; i++) void s.transport.attachSession(qualify(machine, `s${i}`));
    await vi.advanceTimersByTimeAsync(1);
    expect(s.open).toHaveBeenCalledTimes(asked);
    s.transport.close();
  });
});
it('settles an on-demand attachment on revocation', async () => {
  const s = setup();
  const attached = s.transport.attachSession(sessionId);
  s.event(gone([], [machine]));
  expect(await attached).toBe(false);
});

it('clears an unanswered on-demand attachment at the deadline and restores current visibility', async () => {
  vi.useFakeTimers();
  const s = setup();
  const attaching = s.transport.attachSession(sessionId);
  await vi.advanceTimersByTimeAsync(1000);
  s.transport.post({ type: 'visible', ids: [qualify(machine, 'other')] });
  await vi.advanceTimersByTimeAsync(29000);
  expect(await attaching).toBe(false);
  expect(s.received.mock.calls.map(([v]) => v.post.ids)).toEqual([
    ['one'],
    ['other', 'one'],
    ['other'],
  ]);
  expect(vi.getTimerCount()).toBe(0);
});
it('reconciles missed presence, access loss and restoration from snapshots', () => {
  const s = setup();
  const entry = { id: machine, access: 'owner', online: true, remoteAccess: true } as const;
  const refresh = () => s.transport.refresh({ machines: [entry], sessions: [] });
  refresh();
  s.event({ t: 'presence', machine, online: false, at: 1 });
  refresh();
  s.transport.post(start);
  expect(s.open).toHaveBeenCalledTimes(1);
  s.transport.refresh({ machines: [], sessions: [] });
  expect(s.closeViews).toHaveBeenCalledTimes(1);
  refresh();
  s.transport.post(start);
  expect(s.open).toHaveBeenCalledTimes(2);
  s.transport.close();
});
it.each(['the channel', 'the whole line'])(
  'asks for the list again after %s dropped while none of its agents is on screen',
  async (what) => {
    vi.useFakeTimers();
    const s = setup();
    const list = (name: string) =>
      s.received.mock.lastCall?.[1].send(
        JSON.stringify({ message: { type: 'state', sessions: [{ id: 'one', name }] } }),
      );
    s.transport.refresh(shared());
    s.transport.post({ type: 'visible', ids: [sessionId] });
    await vi.advanceTimersByTimeAsync(0);
    await list('Old name');
    s.transport.post({ type: 'visible', ids: [] });
    await vi.advanceTimersByTimeAsync(0);
    s.received.mockClear();
    if (what === 'the channel') s.closeChannels();
    else {
      s.state(false);
      s.state(true);
      s.transport.refresh(shared());
    }
    await vi.advanceTimersByTimeAsync(1000);
    expect(s.received.mock.calls.map(([message]) => message)).toEqual([
      { post: { type: 'visible', ids: [] } },
    ]);
    await list('New name');
    expect(s.emit).toHaveBeenLastCalledWith(
      expect.objectContaining({ sessions: [{ id: sessionId, name: 'New name' }] }),
      machine,
    );
    s.transport.close();
  },
);
it('still asks for the list after a drop when another agent there is no longer waited for', async () => {
  vi.useFakeTimers();
  const s = setup();
  const two = { machine, session: 'two', access: 'control' as const };
  const directory = { machines: shared().machines, sessions: [...shared().sessions, two] };
  s.transport.refresh(directory);
  s.transport.post({ type: 'visible', ids: [sessionId] });
  await vi.advanceTimersByTimeAsync(0);
  await s.received.mock.lastCall?.[1].send(
    JSON.stringify({ message: { type: 'state', sessions: [{ id: 'one' }] } }),
  );
  s.transport.post({ type: 'visible', ids: [] });
  s.state(false);
  const controller = new AbortController();
  void s.transport.attachSession(qualify(machine, 'two'), 'restore', controller.signal);
  controller.abort();
  await vi.advanceTimersByTimeAsync(0);
  s.received.mockClear();
  s.state(true);
  s.transport.refresh({ ...directory });
  await vi.advanceTimersByTimeAsync(1000);
  expect(s.received.mock.calls.map(([message]) => message)).toEqual([
    { post: { type: 'visible', ids: [] } },
  ]);
  s.transport.close();
});
it('silently restores automatic facts after reconnect', async () => {
  const s = setup(false);
  s.transport.post({ type: 'term:facts', sessionId, facts: { cell: [10, 20] } });
  expect(s.emit).not.toHaveBeenCalled();
  s.state(true);
  await vi.waitFor(() => expect(s.received).toHaveBeenCalledOnce());
});
it('retries only the lost terminal and keeps the healthy channel', async () => {
  const s = setup();
  const first = await attach(s);
  await attach(s, qualify(machine, 'other'));
  first.close();
  s.transport.refresh();
  await vi.waitFor(() => expect(s.open).toHaveBeenCalledTimes(3));
  expect(s.open).toHaveBeenLastCalledWith(machine, 'terminal', 'one');
  s.transport.close();
});
describe('after a sleep, while the person is still signed in', () => {
  const attaches = (s: ReturnType<typeof setup>) =>
    s.received.mock.calls.filter(([m]) => m.t === 'attach').length;
  it.each(['signed_out', 'timeout', 'stale', 'limit', 'expired'] as const)(
    'a terminal refused with %s comes back by itself',
    async (code) => {
      vi.useFakeTimers();
      const s = setup();
      s.open.mockRejectedValueOnce(new ChannelClosed(code));
      s.transport.post({ ...start, sessionId });
      await vi.advanceTimersByTimeAsync(1);
      expect(attaches(s)).toBe(0);
      expect(s.terminal).not.toHaveBeenCalledWith(sessionId, { t: 'refused', error: 'signed_out' });
      await vi.advanceTimersByTimeAsync(600);
      expect(attaches(s)).toBe(1);
      s.transport.close();
    },
  );
  it('a terminal that was still opening comes back when its workbench is refused', async () => {
    vi.useFakeTimers();
    const s = setup();
    const opening = Promise.withResolvers<Channel>();
    s.open.mockImplementationOnce(() => opening.promise);
    s.transport.post({ ...start, sessionId });
    s.open.mockRejectedValueOnce(new ChannelClosed('signed_out'));
    s.transport.post({ type: 'visible', ids: [sessionId] });
    await vi.advanceTimersByTimeAsync(1);
    opening.reject(new ChannelClosed('signed_out'));
    await vi.advanceTimersByTimeAsync(2000);
    expect(attaches(s)).toBe(1);
    expect(errorsOf(s)).toEqual([]);
    expect(s.received.mock.calls.some(([m]) => m.post?.type === 'visible')).toBe(true);
    s.transport.close();
  });
  it('writes once why the line to a machine went, and who said so', async () => {
    vi.useFakeTimers();
    const log = { info: vi.fn(), warn: vi.fn(), debug: vi.fn() };
    const s = setup(true, null, true, false, log);
    s.open.mockRejectedValueOnce(new ChannelClosed('signed_out'));
    s.open.mockRejectedValueOnce(new ChannelClosed('signed_out'));
    s.transport.post({ type: 'visible', ids: [sessionId] });
    await vi.advanceTimersByTimeAsync(3000);
    const lost = 'The connection to another machine was lost';
    expect(log.warn.mock.calls).toEqual([
      ['network', lost, { connectionId: undefined, result: 'signed_out', by: 'opening' }],
    ]);
    expect(log.debug).toHaveBeenCalledOnce();
    const ch: Channel = s.received.mock.calls[0][1];
    ch.close('remote_off');
    await vi.advanceTimersByTimeAsync(1);
    expect(log.warn.mock.lastCall).toEqual([
      'network',
      'The connection to another machine ended',
      { connectionId: ch.connectionId, result: 'remote_off', by: 'channel' },
    ]);
    s.transport.close();
  });
  it('a real sign-out closes everything at once and nothing comes back', async () => {
    vi.useFakeTimers();
    const s = setup();
    s.transport.post({ ...start, sessionId });
    s.transport.post({ type: 'visible', ids: [sessionId] });
    await vi.advanceTimersByTimeAsync(1);
    const opened = s.open.mock.calls.length;
    s.event({ t: 'signed-out' });
    await vi.advanceTimersByTimeAsync(0);
    expect(s.closed).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(s.open).toHaveBeenCalledTimes(opened);
  });
});
it('retries workbench alone after 500 ms and backs off on failure', async () => {
  const s = setup();
  await attach(s);
  vi.useFakeTimers();
  s.transport.post({ type: 'visible', ids: [sessionId] });
  await vi.advanceTimersByTimeAsync(0);
  s.received.mock.calls[1][1].close();
  s.open.mockRejectedValueOnce(new Error());
  await vi.advanceTimersByTimeAsync(499);
  expect(s.open).toHaveBeenCalledTimes(2);
  await vi.advanceTimersByTimeAsync(1);
  expect(s.open).toHaveBeenCalledTimes(3);
  await vi.advanceTimersByTimeAsync(999);
  expect(s.open).toHaveBeenCalledTimes(3);
  await vi.advanceTimersByTimeAsync(1);
  expect(s.open).toHaveBeenCalledTimes(4);
  expect(s.closed).toHaveBeenCalledTimes(1);
  expect(s.emit).not.toHaveBeenCalled();
  s.transport.close();
});
it('caps workbench reconnects at thirty seconds', async () => {
  const s = setup();
  await attach(s);
  vi.useFakeTimers();
  s.transport.post({ type: 'visible', ids: [sessionId] });
  await vi.advanceTimersByTimeAsync(0);
  s.received.mock.calls[1][1].close();
  s.open.mockRejectedValue(new Error('offline'));
  let count = 2;
  for (const delay of [500, 1000, 2000, 4000, 8000, 16000, 30000, 30000]) {
    await vi.advanceTimersByTimeAsync(delay - 1);
    expect(s.open).toHaveBeenCalledTimes(count);
    await vi.advanceTimersByTimeAsync(1);
    expect(s.open).toHaveBeenCalledTimes(++count);
  }
  s.transport.close();
});
it('delivers unnumbered replies and slow searches with their origin', async () => {
  vi.useFakeTimers();
  const s = setup();
  s.transport.post({
    type: 'contentSearch',
    sessionId,
    root: qualify(machine, '/'),
    query: { text: 'x' },
    requestId: 2,
  });
  await vi.advanceTimersByTimeAsync(31000);
  const ch = s.received.mock.calls[0][1];
  for (const message of [
    { type: 'validateCommitsResult', sessionId: 'one', results: [] },
    { type: 'error', message: 'Failed' },
    { type: 'timer:error', message: 'Failed' },
    { type: 'contentSearchResults', requestId: 2, results: [], root: '/', truncated: false },
  ])
    await ch.send(JSON.stringify({ message }));
  expect(s.emit.mock.calls.map(([m, id]) => [m.type, id])).toEqual(
    ['validateCommitsResult', 'error', 'timer:error', 'contentSearchResults'].map((t) => [
      t,
      machine,
    ]),
  );
});
it('explains each connection failure', async () => {
  const { reason } = await import('./remote-session');
  expect(
    new Set(
      (
        [
          'machine_needs_update',
          'limit',
          'controlled_by_other',
          'cloud_unreachable',
          'machine_offline',
        ] as const
      ).map(reason),
    ).size,
  ).toBe(5);
});
it('discards stale input before an opening resolves and never opens for input', async () => {
  const s = setup();
  const input = { type: 'term:input', sessionId, data: 'x' } as const;
  s.transport.post(input);
  expect(s.open).not.toHaveBeenCalled();
  s.transport.post(start);
  s.transport.post(input);
  s.transport.post(start);
  await vi.waitFor(() => expect(s.received).toHaveBeenCalledOnce());
  expect(s.received.mock.calls[0][0].t).toBe('attach');
  s.transport.close();
});
it('matches sibling searches independently and supersedes only the same root', async () => {
  const { createReplies } = await import('./reply');
  const replies = createReplies();
  const search = (root: string, requestId: number) =>
    replies.sent({ type: 'contentSearch', root, requestId, sessionId, query: { text: 'x' } });
  const answer = (root: string, requestId: number) =>
    replies.accept({
      type: 'contentSearchResults',
      root,
      requestId,
      results: [],
      truncated: false,
    });
  search('/a', 1);
  search('/b', 1);
  search('/b', 2);
  expect(answer('/b', 1)).toBe(false);
  expect(answer('/a', 1)).toBe(true);
  expect(answer('/b', 2)).toBe(true);
});
it('keeps the workbench and terminal alive when one send exceeds the limit', async () => {
  const s = setup();
  await attach(s);
  const { ChannelClosed } = await import('@conduit/protocol/network/channel');
  const send = vi
    .fn()
    .mockRejectedValueOnce(new ChannelClosed('limit'))
    .mockResolvedValue(undefined);
  s.open.mockResolvedValueOnce({
    kind: 'rpc',
    name: 'workbench',
    connectionId: '',
    send,
    onClose: vi.fn(),
    onMessage: vi.fn(),
    close: vi.fn(),
  });
  expect(await s.transport.calls(machine).writeFile('/x', 'large')).toMatchObject({
    ok: false,
    error: expect.stringMatching(/limit/),
  });
  s.transport.post({ type: 'visible', ids: [sessionId] });
  await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(2));
  expect(s.open).toHaveBeenCalledTimes(2);
  expect(s.closed).not.toHaveBeenCalled();
  s.transport.close();
});
it('asks again for a lost launch reply with the same launch id and forwards checking', async () => {
  vi.useFakeTimers();
  const s = setup();
  const launchId = crypto.randomUUID();
  s.transport.post({
    type: 'openRepo',
    path: qualify(machine, '/a'),
    agentId: 'a',
    launchId,
    requestId: 82,
  });
  await vi.advanceTimersByTimeAsync(5000);
  expect(s.received).toHaveBeenCalledTimes(2);
  for (const [m] of s.received.mock.calls)
    expect(m.post).toMatchObject({ path: '/a', launchId, requestId: 82 });
  const message = { type: 'openRepo:result', requestId: 82, checking: true, droppedRoots: [] };
  await s.received.mock.calls[1][1].send(JSON.stringify({ message }));
  expect(s.emit).toHaveBeenCalledWith(message, machine);
  await vi.advanceTimersByTimeAsync(20000);
  expect(s.received).toHaveBeenCalledTimes(2);
  s.transport.close();
});
it.each(['machine_needs_update', 'limit', 'invalid'] as const)(
  'backs off after a workbench accepts then refuses with %s',
  async (code) => {
    vi.useFakeTimers();
    const s = setup();
    s.received.mockImplementation((_body, ch: Channel) => ch.close(code));
    s.transport.post({ type: 'visible', ids: [sessionId] });
    await vi.advanceTimersByTimeAsync(60000);
    expect(s.open.mock.calls.length).toBeLessThan(10);
    if (code === 'machine_needs_update') {
      expect(s.open).toHaveBeenCalledTimes(1);
      expect(s.emit).toHaveBeenCalledWith(
        { type: 'error', message: expect.stringContaining('Update') },
        machine,
      );
      // Updated without ever going away.
      const answered = letsIn(s);
      await vi.advanceTimersByTimeAsync(300_000);
      await answered();
      expect(s.open).toHaveBeenCalledTimes(2);
      expect(s.emit.mock.calls.filter(([m]) => m.type === 'error')).toHaveLength(1);
    }
    s.transport.close();
  },
);
it('delivers a numbered reply after thirty seconds exactly once', async () => {
  vi.useFakeTimers();
  const s = setup();
  s.transport.post({ type: 'session:relaunchBatch', sessionIds: [sessionId], requestId: 42 });
  await vi.advanceTimersByTimeAsync(60000);
  const channel = s.received.mock.calls[0][1];
  const body = JSON.stringify({
    message: { type: 'session:relaunchBatchResult', requestId: 42, relaunched: ['one'] },
  });
  await channel.send(body);
  await channel.send(body);
  expect(s.emit).toHaveBeenCalledExactlyOnceWith(
    { type: 'session:relaunchBatchResult', requestId: 42, relaunched: [sessionId] },
    machine,
  );
  s.transport.close();
});

const facts: WebviewToHost = { type: 'term:facts', sessionId, facts: { cell: [10, 20] } };
const entry = { id: machine, access: 'view', online: true, remoteAccess: true } as const;
const having = (access: 'view' | 'control') => ({
  machines: [entry],
  sessions: [{ machine, session: 'one', access }],
});
const bodies = (s: ReturnType<typeof setup>) => s.received.mock.calls.map(([body]) => body);
const sessionShare = (session: string, space: string | null = null) => ({
  machine,
  session,
  access: 'view' as const,
  space,
});
it.each([
  ['a direct share with no machine row', null, []],
  ['a direct share with a locked machine row', null, [{ id: machine, access: 'locked' as const }]],
  ['a shared space', crypto.randomUUID(), []],
] as const)(
  'opens a View terminal from %s without whole-machine access',
  async (_label, space, machines) => {
    const s = setup(true, null, false);
    s.transport.refresh({ machines: [...machines], sessions: [sessionShare('one', space)] });
    expect(await s.transport.attachSession(qualify(machine, 'private'), 'person')).toBe(false);
    expect(s.open).not.toHaveBeenCalled();
    const attached = s.transport.attachSession(sessionId, 'person');
    await vi.waitFor(() => expect(s.received).toHaveBeenCalledOnce());
    const [visible, workbench] = s.received.mock.calls[0];
    expect(visible).toEqual({ post: { type: 'visible', ids: ['one'] } });
    await workbench.send(JSON.stringify({ message: { type: 'state', sessions: [{ id: 'one' }] } }));
    expect(await attached).toBe(true);
    const terminal = await attach(s);
    await terminal.send(JSON.stringify({ t: 'output', data: 'shared text' }));
    expect(s.emit).toHaveBeenCalledWith(
      { type: 'term:data', sessionId, data: 'shared text' },
      machine,
    );
    expect(await s.transport.calls(machine).folders.recent()).toMatchObject({ ok: false });
    expect(s.open.mock.calls.map(([, kind]) => kind)).toEqual(['rpc', 'terminal']);
    s.transport.close();
  },
);
it('reports an offline shared session without dialing its hidden machine', async () => {
  const s = setup(true, null, false);
  s.transport.refresh({
    machines: [],
    sessions: [{ ...sessionShare('one'), online: false }],
  });
  expect(await s.transport.attachSession(sessionId, 'person')).toBe(false);
  expect(s.open).not.toHaveBeenCalled();
  s.transport.refresh({ machines: [], sessions: [{ ...sessionShare('one'), online: true }] });
  await attach(s);
  s.transport.close();
});

it.each(['refresh', 'delta'] as const)(
  'ends only the removed session when two sessions share a route, via %s',
  async (mode) => {
    const s = setup(true, null, false);
    const one = sessionShare('one');
    const two = sessionShare('two');
    const other = qualify(machine, 'two');
    s.transport.refresh({ machines: [], sessions: [one, two] });
    await attach(s);
    const remains = await attach(s, other);
    if (mode === 'refresh') s.transport.refresh({ machines: [], sessions: [two] });
    else s.event(gone(['one']));
    expect(s.closeSession.mock.calls.map(([id]) => id)).toEqual([sessionId]);
    expect(s.closeViews).not.toHaveBeenCalled();
    await remains.send(JSON.stringify({ t: 'output', data: 'still visible' }));
    expect(s.emit).toHaveBeenCalledWith(
      { type: 'term:data', sessionId: other, data: 'still visible' },
      machine,
    );
    if (mode === 'refresh') s.transport.refresh({ machines: [], sessions: [] });
    else s.event({ ...gone(['two']), from: 2, to: 3 });
    expect(s.closeViews).toHaveBeenCalledTimes(1);
    expect(await s.transport.attachSession(other, 'person')).toBe(false);
    s.transport.close();
  },
);

it('sends nothing for a guest who may only view, and keeps the terminal open', async () => {
  const s = setup();
  s.transport.refresh(having('view'));
  s.transport.post(facts);
  await attach(s);
  s.transport.post({ type: 'term:input', sessionId, data: 'ls' });
  s.transport.post({ type: 'term:resize', sessionId, cols: 90, rows: 30 });
  s.transport.control(sessionId, { t: 'take' });
  s.transport.post({ type: 'visible', ids: [sessionId] });
  await vi.waitFor(() =>
    expect(bodies(s).at(-1)).toEqual({ post: { type: 'visible', ids: ['one'] } }),
  );
  expect(bodies(s).map((body) => body.t ?? body.post.type)).toEqual(['attach', 'visible']);
  expect(s.closed).not.toHaveBeenCalled();
  expect(s.emit).not.toHaveBeenCalled();
  s.transport.close();
});
it('tells a guest who may only view when an action is refused', () => {
  const s = setup();
  s.transport.refresh(having('view'));
  s.transport.post({ type: 'rename', id: sessionId, name: 'New' });
  expect(s.open).not.toHaveBeenCalled();
  expect(s.emit).toHaveBeenCalledWith(
    { type: 'error', message: 'You can only view this agent.' },
    machine,
  );
});
it('does not send the facts of a viewer again after a reconnect', async () => {
  const s = setup(false);
  s.transport.refresh(having('view'));
  s.transport.post(facts);
  s.transport.post({ type: 'visible', ids: [sessionId] });
  s.state(true);
  await vi.waitFor(() => expect(s.received).toHaveBeenCalled());
  expect(bodies(s).map((body) => body.post.type)).toEqual(['visible']);
  s.transport.close();
});
it('sends the facts once a viewer may type', async () => {
  const s = setup();
  s.transport.refresh(having('view'));
  s.transport.post(facts);
  await attach(s);
  s.transport.refresh(having('control'));
  await vi.waitFor(() => expect(s.received).toHaveBeenCalledTimes(2));
  expect(bodies(s)).toContainEqual({ post: { ...facts, sessionId: 'one' } });
  s.transport.refresh(having('control'));
  s.transport.post({ type: 'term:input', sessionId, data: 'ls' });
  await vi.waitFor(() => expect(s.received).toHaveBeenCalledTimes(3));
  expect(bodies(s).at(-1)).toEqual({ t: 'input', data: 'ls' });
  s.transport.close();
});

it('stops resending an unanswered launch at the 25 second deadline', async () => {
  vi.useFakeTimers();
  const s = setup();
  try {
    s.transport.post({
      type: 'openRepo',
      path: qualify(machine, '/a'),
      agentId: 'a',
      requestId: 89,
    });
    await vi.advanceTimersByTimeAsync(20000);
    expect(s.received).toHaveBeenCalledTimes(5);
    const ids = s.received.mock.calls.map(([message]) => message.post.launchId);
    expect(ids[0]).toBeTruthy();
    expect(new Set(ids).size).toBe(1);
    await vi.advanceTimersByTimeAsync(5000);
    expect(s.received).toHaveBeenCalledTimes(5);
    await vi.advanceTimersByTimeAsync(60000);
    expect(s.received).toHaveBeenCalledTimes(5);
  } finally {
    s.transport.close();
  }
});

const OFFLINE = 'The machine is offline';
const CLOUD_UNREACHABLE = 'Can’t reach Conduit Cloud.';
it('reports an existing Cloud outage for a requested read and keeps background reads quiet', () => {
  const s = setup(false);
  const path = qualify(machine, '/a.ts');
  for (const type of ['readFile', 'readDir', 'readDiff', 'requestProject'] as const)
    s.transport.post({ type, path, auto: true });
  // The tree shows why it has no list. Nothing else says a word.
  expect(s.emit).toHaveBeenCalledExactlyOnceWith(
    { type: 'dirEntries', path, entries: [], error: CLOUD_UNREACHABLE },
    machine,
  );
  s.emit.mockClear();
  s.transport.post({ type: 'requestProject', path });
  expect(s.emit).toHaveBeenCalledExactlyOnceWith(
    { type: 'error', message: CLOUD_UNREACHABLE },
    machine,
  );
  s.transport.close();
});

const loadNotes: WebviewToHost = { type: 'review:loadNotes', root: qualify(machine, '/w') };
const notesAsked = (s: ReturnType<typeof setup>) =>
  bodies(s).filter((body) => body.post?.type === 'review:loadNotes').length;
it('asks for review notes again after a reconnect, also when it was offline at first', async () => {
  const s = setup(false);
  s.transport.post(loadNotes);
  s.state(true);
  await vi.waitFor(() => expect(notesAsked(s)).toBe(1));
  s.state(false);
  s.state(true);
  await vi.waitFor(() => expect(notesAsked(s)).toBe(2));
  s.transport.close();
});
it('asks for review notes again when access changes, and not otherwise', async () => {
  const s = setup();
  s.transport.refresh(having('view'));
  s.transport.post(loadNotes);
  await vi.waitFor(() => expect(notesAsked(s)).toBe(1));
  s.transport.refresh(having('view'));
  s.transport.refresh(having('control'));
  await vi.waitFor(() => expect(notesAsked(s)).toBe(2));
  s.transport.refresh({ machines: [], sessions: [] });
  s.transport.refresh(having('view'));
  await vi.waitFor(() => expect(notesAsked(s)).toBe(3));
  s.transport.close();
});

const image: WebviewToHost = { type: 'md:image', requestId: 7, path: qualify(machine, '/a.png') };
const page: WebviewToHost = {
  type: 'html:canPreview',
  requestId: 'h',
  path: qualify(machine, '/a'),
};
const failed = (message: string) => [
  [{ type: 'md:imageResult', requestId: 7, error: message }, machine],
  [
    {
      type: 'html:canPreviewResult',
      requestId: 'h',
      result: { ok: false, reason: 'unreadable', detail: message },
    },
    machine,
  ],
];
it('answers a picture and a page itself when the machine is offline or leaves', async () => {
  const s = setup(false);
  for (const message of [image, page]) s.transport.post(message);
  expect(s.emit.mock.calls).toEqual(failed(CLOUD_UNREACHABLE));
  s.emit.mockClear();
  s.state(true);
  for (const message of [image, page]) s.transport.post(message);
  await vi.waitFor(() => expect(s.received).toHaveBeenCalledTimes(2));
  expect(s.emit).not.toHaveBeenCalled();
  s.state(false);
  expect(s.emit.mock.calls).toEqual(failed(CLOUD_UNREACHABLE));
  s.transport.close();
});
it('answers a picture and a page itself when no answer comes, and only then', async () => {
  vi.useFakeTimers();
  const s = setup();
  for (const message of [image, page, { ...image, requestId: 8 } as WebviewToHost])
    s.transport.post(message);
  await vi.advanceTimersByTimeAsync(10);
  const answer = { type: 'md:imageResult', requestId: 8, dataUrl: 'data:,' };
  await s.received.mock.calls[0][1].send(JSON.stringify({ message: answer }));
  await vi.advanceTimersByTimeAsync(14_000);
  expect(s.emit.mock.calls).toEqual([[answer, machine]]);
  await vi.advanceTimersByTimeAsync(2000);
  expect(s.emit.mock.calls.slice(1)).toEqual(failed('The machine took too long to respond'));
  s.transport.post(image);
  s.transport.close();
  expect(vi.getTimerCount()).toBe(0);
});

const UNKNOWN = 'The connection was lost. What you did last may not have arrived.';
const at = (type: 'readFile' | 'readDir' | 'readDiff'): WebviewToHost => ({
  type,
  path: qualify(machine, '/a.ts'),
});
const drop = (s: ReturnType<typeof setup>, code: 'machine_offline') =>
  s.received.mock.calls[0][1].close(code);
const asked = (s: ReturnType<typeof setup>, type: string) =>
  bodies(s).filter((body) => body.post?.type === type).length;
const reply = (s: ReturnType<typeof setup>, message: unknown) =>
  s.received.mock.lastCall?.[1].send(JSON.stringify({ message }));
const unread = {
  type: 'fileContent',
  doc: { path: qualify(machine, '/a.ts'), content: '', error: OFFLINE },
};
const unreadDuringCloudLoss = { ...unread, doc: { ...unread.doc, error: CLOUD_UNREACHABLE } };
const undiffed = { type: 'fileDiff', doc: { path: qualify(machine, '/a.ts'), error: OFFLINE } };
const undiffedDuringCloudLoss = { ...undiffed, doc: { ...undiffed.doc, error: CLOUD_UNREACHABLE } };

it('fails what a person reads when the line drops, once, and asks again when it is back', async () => {
  const s = setup();
  const types = ['readFile', 'readDiff', 'readDir'] as const;
  for (const type of types) s.transport.post(at(type));
  await vi.waitFor(() => expect(s.received).toHaveBeenCalledTimes(3));
  s.state(false);
  expect(s.emit.mock.calls).toMatchObject([
    [unreadDuringCloudLoss, machine],
    [undiffedDuringCloudLoss, machine],
    [{ type: 'dirEntries', entries: [], error: CLOUD_UNREACHABLE }, machine],
  ]);
  s.state(true);
  for (const type of types) await vi.waitFor(() => expect(asked(s, type)).toBe(2));
  s.emit.mockClear();
  s.state(false);
  expect(s.emit).not.toHaveBeenCalled();
  s.transport.close();
});
it('says when a machine that dropped answers again', async () => {
  const s = setup();
  const back = vi.fn();
  const off = subscribeMachineBack(back);
  s.transport.post(at('readFile'));
  await vi.waitFor(() => expect(s.received).toHaveBeenCalledOnce());
  await reply(s, { type: 'fileContent', doc: { path: '/a.ts', content: 'x' } });
  await vi.waitFor(() => expect(back.mock.calls).toEqual([[machine]]));
  s.state(false);
  s.state(true);
  s.transport.post(at('readFile'));
  await vi.waitFor(() => expect(s.received).toHaveBeenCalledTimes(2));
  await reply(s, { type: 'fileContent', doc: { path: '/a.ts', content: 'y' } });
  await vi.waitFor(() => expect(back.mock.calls).toEqual([[machine], [machine]]));
  off();
  s.transport.close();
});
it('asks again also for what the app read by itself, without a word, and not for what it got', async () => {
  const s = setup(false);
  s.transport.post({ ...at('readFile'), auto: true } as WebviewToHost);
  s.transport.post({ ...at('readDiff'), auto: true } as WebviewToHost);
  expect(s.emit).not.toHaveBeenCalled();
  s.state(true);
  await vi.waitFor(() => expect(asked(s, 'readFile') + asked(s, 'readDiff')).toBe(2));
  await reply(s, { type: 'fileContent', doc: { path: '/a.ts', content: 'x' } });
  await vi.waitFor(() => expect(s.emit).toHaveBeenCalledOnce());
  s.state(false);
  s.state(true);
  await vi.waitFor(() => expect(asked(s, 'readDiff')).toBe(2));
  expect(asked(s, 'readFile')).toBe(1);
  s.transport.close();
});
it('keeps the scopes of one file apart', async () => {
  const s = setup();
  for (const base of ['head', 'index'] as const)
    s.transport.post({ ...at('readDiff'), base, side: 'worktree' } as WebviewToHost);
  await vi.waitFor(() => expect(s.received).toHaveBeenCalledTimes(2));
  const doc = { path: '/a.ts', head: '', work: '', binary: false };
  await reply(s, { type: 'fileDiff', doc, side: 'worktree', base: 'index' });
  await vi.waitFor(() => expect(s.emit).toHaveBeenCalledOnce());
  s.emit.mockClear();
  s.state(false);
  expect(s.emit.mock.calls).toMatchObject([
    [{ ...undiffedDuringCloudLoss, base: 'head' }, machine],
  ]);
  s.transport.close();
});
it('forgets what was read from a machine that takes access away', async () => {
  const s = setup();
  s.transport.refresh(having('view'));
  s.transport.post(at('readFile'));
  await vi.waitFor(() => expect(asked(s, 'readFile')).toBe(1));
  s.transport.refresh({ machines: [], sessions: [] });
  expect(s.emit.mock.calls).toMatchObject([
    [{ type: 'fileContent', doc: { error: 'You no longer have access' } }, machine],
  ]);
  s.transport.refresh(having('view'));
  s.transport.post(loadNotes);
  await vi.waitFor(() => expect(notesAsked(s)).toBe(1));
  s.state(false);
  s.state(true);
  await vi.waitFor(() => expect(notesAsked(s)).toBe(2));
  expect(asked(s, 'readFile')).toBe(1);
  s.transport.close();
});
it('says that a read takes too long, and shows it when it comes after all', async () => {
  vi.useFakeTimers();
  const s = setup();
  s.transport.post(at('readFile'));
  s.transport.post({ ...at('readDiff'), auto: true } as WebviewToHost);
  await vi.advanceTimersByTimeAsync(29_000);
  expect(s.emit).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(2000);
  expect(s.emit.mock.calls).toMatchObject([
    [{ type: 'fileContent', doc: { error: 'The machine took too long to respond' } }, machine],
  ]);
  await reply(s, { type: 'fileContent', doc: { path: '/a.ts', content: 'x' } });
  await vi.advanceTimersByTimeAsync(10);
  expect(s.emit).toHaveBeenLastCalledWith(
    expect.objectContaining({ doc: expect.objectContaining({ content: 'x' }) }),
    machine,
  );
  s.transport.close();
  expect(vi.getTimerCount()).toBe(0);
});

it('forgets the read of a file whose tab was closed before it came', async () => {
  vi.useFakeTimers();
  const s = setup();
  const path = qualify(machine, '/a.ts');
  const show = (paths: string[]) => s.transport.post({ type: 'watchFiles', paths });
  show([path]);
  s.transport.post(at('readFile'));
  await vi.advanceTimersByTimeAsync(10);
  expect(asked(s, 'readFile')).toBe(1);
  show([]);
  await vi.advanceTimersByTimeAsync(60_000);
  s.state(false);
  s.state(true);
  await vi.advanceTimersByTimeAsync(10_000);
  expect(s.emit).not.toHaveBeenCalled();
  expect(asked(s, 'readFile')).toBe(1);
  // Opened again, it is waited for as before.
  show([path]);
  s.transport.post(at('readFile'));
  await vi.advanceTimersByTimeAsync(31_000);
  expect(s.emit.mock.calls).toMatchObject([
    [{ type: 'fileContent', doc: { error: 'The machine took too long to respond' } }, machine],
  ]);
  s.transport.close();
});

it('puts the number of a request before anything long', async () => {
  const s = setup();
  s.transport.post({ type: 'rename', id: sessionId, name: 'x'.repeat(500), requestId: 7 });
  await vi.waitFor(() => expect(s.received).toHaveBeenCalledOnce());
  expect(JSON.stringify(bodies(s)[0]).slice(0, 128)).toContain('"requestId":7,');
  s.transport.close();
});
const kill: WebviewToHost = { type: 'kill', id: sessionId };
/** The machine doesn't confirm what it gets. */
const silent = (s: ReturnType<typeof setup>) => s.received.mockReturnValue(new Promise(() => {}));
it('says once that the result is unknown when the line drops after a press', async () => {
  const s = setup();
  silent(s);
  s.transport.post(kill);
  s.transport.post({ type: 'rename', id: sessionId, name: 'x' });
  s.transport.post({ type: 'requestProject', path: qualify(machine, '/w') });
  s.transport.post(at('readDir'));
  await vi.waitFor(() => expect(s.received).toHaveBeenCalledOnce());
  s.state(false);
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(s.emit.mock.calls).toEqual([
    [expect.objectContaining({ type: 'dirEntries', error: CLOUD_UNREACHABLE }), machine],
    [{ type: 'error', message: UNKNOWN }, machine],
  ]);
  s.emit.mockClear();
  s.state(true);
  s.state(false);
  expect(s.emit).not.toHaveBeenCalled();
  s.transport.close();
});
it.each(['before opening', 'after sending'] as const)(
  'returns a person-message failure without a generic error when the link drops %s',
  async (when) => {
    const s = setup();
    if (when === 'before opening')
      s.open.mockRejectedValueOnce(new ChannelClosed('machine_offline'));
    else silent(s);
    const requestId = crypto.randomUUID();
    s.transport.post({
      type: 'mcp:personMessage',
      requestId,
      sessionId,
      command: { op: 'send', message: crypto.randomUUID(), text: 'Queue this message' },
    });
    if (when === 'after sending') {
      await vi.waitFor(() => expect(s.received).toHaveBeenCalledOnce());
      s.state(false);
    }
    await vi.waitFor(() => {
      expect(s.emit.mock.calls).toEqual([
        [
          {
            type: 'mcp:personMessageResult',
            requestId,
            result: {
              ok: false,
              error: when === 'after sending' ? 'cloud_unreachable' : 'machine_offline',
              message: when === 'after sending' ? CLOUD_UNREACHABLE : OFFLINE,
            },
          },
          machine,
        ],
      ]);
    });
    s.transport.close();
  },
);
it('uses the typed person-message result when Cloud is already unreachable', () => {
  const s = setup(false);
  const requestId = crypto.randomUUID();
  s.transport.post({
    type: 'mcp:personMessage',
    requestId,
    sessionId,
    command: { op: 'send', message: crypto.randomUUID(), text: 'Check the draft' },
  });
  expect(s.emit).toHaveBeenCalledExactlyOnceWith(
    {
      type: 'mcp:personMessageResult',
      requestId,
      result: { ok: false, error: 'cloud_unreachable', message: CLOUD_UNREACHABLE },
    },
    machine,
  );
  expect(s.open).not.toHaveBeenCalled();
  s.transport.close();
});
it('says that Cloud cannot be reached when only a read was lost', async () => {
  const s = setup();
  silent(s);
  s.transport.post({ type: 'requestProject', path: qualify(machine, '/w') });
  await vi.waitFor(() => expect(s.received).toHaveBeenCalledOnce());
  s.state(false);
  expect(s.emit.mock.calls).toEqual([[{ type: 'error', message: CLOUD_UNREACHABLE }, machine]]);
  s.transport.close();
});
it('says nothing about a press that the machine has confirmed', async () => {
  const s = setup();
  s.transport.post(kill);
  s.transport.post({ ...kill, requestId: 5 } as WebviewToHost);
  await vi.waitFor(() => expect(s.received).toHaveBeenCalledTimes(2));
  await reply(s, { type: 'session:opResult', requestId: 5, ok: true });
  await vi.waitFor(() => expect(s.emit).toHaveBeenCalledOnce());
  s.emit.mockClear();
  s.state(false);
  expect(s.emit).not.toHaveBeenCalled();
  s.transport.close();
});
it.each([
  [29_000, 1],
  [31_000, 0],
])('waits %i ms for a promised answer', async (ms, words) => {
  vi.useFakeTimers();
  const s = setup();
  s.transport.post({ ...kill, requestId: 5 } as WebviewToHost);
  await vi.advanceTimersByTimeAsync(ms);
  s.state(false);
  expect(s.emit).toHaveBeenCalledTimes(words);
  s.transport.close();
});
it('keeps a paste far below the size of one message, however it is written', async () => {
  const s = setup();
  await attach(s);
  const data = '\u001b'.repeat(300_000);
  s.transport.post({ type: 'term:input', sessionId, data });
  await vi.waitFor(() => {
    const sent = s.received.mock.calls.slice(1).map(([m]) => m);
    expect(sent.map((m) => m.data).join('')).toBe(data);
    for (const m of sent) expect(JSON.stringify(m).length).toBeLessThan(512 * 1024);
  });
  s.transport.close();
});
it('does not take an answer to something else for the answer to a press', async () => {
  const s = setup();
  s.transport.post({ ...kill, requestId: 5 } as WebviewToHost);
  s.transport.post({ type: 'folder:probe', requestId: 5, paths: [qualify(machine, '/w')] });
  await vi.waitFor(() => expect(s.received).toHaveBeenCalledTimes(2));
  await reply(s, { type: 'folder:probeResult', requestId: 5, results: [] });
  await vi.waitFor(() => expect(s.emit).toHaveBeenCalledOnce());
  s.state(false);
  expect(s.emit).toHaveBeenLastCalledWith({ type: 'error', message: UNKNOWN }, machine);
  s.transport.close();
});
it('answers a launch that was never sent, so that nobody waits for it', () => {
  const s = setup(false);
  const launch = { type: 'openRepo', path: qualify(machine, '/w'), requestId: 3 };
  s.transport.post(launch as WebviewToHost);
  expect(s.emit.mock.calls).toMatchObject([
    [{ type: 'openRepo:result', requestId: 3, error: 'server-unavailable' }, machine],
  ]);
  s.transport.close();
});
it('says of a lost settings change whether the machine can have it', async () => {
  vi.useFakeTimers();
  const s = setup();
  const save = () =>
    s.transport.calls(machine).config({ op: 'launchers.add', commandLine: 'demo', label: null });
  const unanswered = save();
  await vi.advanceTimersByTimeAsync(31_000);
  expect(await unanswered).toMatchObject({ ok: false, error: 'no_answer' });
  const dropped = save();
  await vi.advanceTimersByTimeAsync(10);
  s.state(false);
  expect(await dropped).toMatchObject({ ok: false, error: 'no_answer', message: UNKNOWN });
  expect(await save()).toMatchObject({
    ok: false,
    error: 'peer_unreachable',
    message: CLOUD_UNREACHABLE,
  });
  s.transport.close();
});

it('tells a person who read a file that the app read again meanwhile', async () => {
  const s = setup();
  s.transport.post(at('readFile'));
  s.transport.post({ ...at('readFile'), auto: true } as WebviewToHost);
  await vi.waitFor(() => expect(s.received).toHaveBeenCalledTimes(2));
  s.state(false);
  expect(s.emit.mock.calls).toMatchObject([[unreadDuringCloudLoss, machine]]);
  s.transport.close();
});
it.each(['silent', 'unreachable'])('fails a read in its own place only: %s', async (kind) => {
  const s = setup();
  if (kind === 'silent') silent(s);
  else s.open.mockRejectedValue(new ChannelClosed('machine_offline'));
  s.transport.post(at('readFile'));
  if (kind === 'silent') {
    await vi.waitFor(() => expect(s.received).toHaveBeenCalledOnce());
    s.state(false);
  }
  await vi.waitFor(() => expect(s.emit).toHaveBeenCalled());
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(s.emit.mock.calls).toMatchObject([
    [kind === 'silent' ? unreadDuringCloudLoss : unread, machine],
  ]);
  s.transport.close();
});
it('counts a settings change as lost also before the machine confirmed it', async () => {
  const s = setup();
  silent(s);
  const saved = s.transport
    .calls(machine)
    .config({ op: 'launchers.add', commandLine: 'demo', label: null });
  await vi.waitFor(() => expect(s.received).toHaveBeenCalledOnce());
  s.state(false);
  expect(await saved).toMatchObject({ error: 'no_answer', message: UNKNOWN });
  s.transport.close();
});

const shared = () => ({ machines: [{ ...entry }], sessions: [] });
it('an agent opened before its machine has heard of the new access comes once it has', async () => {
  vi.useFakeTimers();
  const s = setup();
  s.transport.refresh(shared());
  const attached = s.transport.attachSession(sessionId);
  await vi.advanceTimersByTimeAsync(1);
  s.received.mock.calls[0][1].close('no_access');
  await vi.advanceTimersByTimeAsync(600);
  expect(s.closeViews).not.toHaveBeenCalled();
  const [msg, ch] = s.received.mock.calls[1];
  expect(msg.post).toEqual({ type: 'visible', ids: ['one'] });
  void ch.send(JSON.stringify({ message: { type: 'state', sessions: [{ id: 'one' }] } }));
  await vi.advanceTimersByTimeAsync(1);
  expect(await attached).toBe(true);
  s.transport.close();
});
const refuses = (s: ReturnType<typeof setup>, code: 'no_access' | 'remote_off' = 'no_access') =>
  s.received.mockImplementation((_msg, ch: Channel) => ch.close(code));
/**
 * From now on the machine has heard of the access. Returns the wait for its answers to arrive: closing a
 * channel rejects what is still on its way, so a test waits before it closes one.
 */
function letsIn(s: ReturnType<typeof setup>) {
  const sent: Promise<void>[] = [];
  s.received.mockImplementation((msg, ch: Channel) => {
    if (msg.post?.type === 'visible')
      sent.push(ch.send(JSON.stringify({ message: { type: 'state', sessions: [{ id: 'one' }] } })));
  });
  return () => Promise.all(sent);
}
const errorsOf = (s: ReturnType<typeof setup>) =>
  s.emit.mock.calls.flatMap(([m]) => (m.type === 'error' ? [m.message] : []));
it('a machine that goes on refusing is asked for half a minute, and again when the person asks again', async () => {
  vi.useFakeTimers();
  const s = setup();
  refuses(s);
  s.transport.refresh(shared());
  const attached = s.transport.attachSession(sessionId, 'person');
  await vi.advanceTimersByTimeAsync(60_000);
  expect(await attached).toBe(false);
  const asked = s.open.mock.calls.length;
  expect(asked).toBeLessThan(13);
  await vi.advanceTimersByTimeAsync(600_000);
  expect(s.open).toHaveBeenCalledTimes(asked);
  expect(s.closeViews).not.toHaveBeenCalled();
  // The click that waited hears it from its own answer.
  expect(errorsOf(s)).toEqual([]);
  const again = s.transport.attachSession(sessionId, 'person');
  await vi.advanceTimersByTimeAsync(600);
  letsIn(s);
  await vi.advanceTimersByTimeAsync(1000);
  expect(await again).toBe(true);
  s.transport.refresh({ machines: [], sessions: [] });
  expect(s.closeViews).toHaveBeenCalledExactlyOnceWith(machine, 'You no longer have access');
  expect(vi.getTimerCount()).toBe(0);
});
it('opens an agent of a machine that hears of the access late in that half minute', async () => {
  vi.useFakeTimers();
  const s = setup();
  refuses(s);
  s.transport.refresh(shared());
  const attached = s.transport.attachSession(sessionId, 'person');
  await vi.advanceTimersByTimeAsync(16_000);
  letsIn(s);
  await vi.advanceTimersByTimeAsync(4000);
  expect(await Promise.race([attached, 'still waiting'])).toBe(true);
  s.transport.close();
});
describe('an agent on screen whose machine refused for half a minute', () => {
  async function dead() {
    vi.useFakeTimers();
    const s = setup();
    refuses(s);
    s.transport.refresh(shared());
    s.transport.post({ type: 'visible', ids: [sessionId] });
    await vi.advanceTimersByTimeAsync(60_000);
    return s;
  }
  const back = (s: ReturnType<typeof setup>) =>
    s.emit.mock.calls.some(([m]) => m.type === 'state' && m.sessions.length === 1);
  it('is said to have failed, once', async () => {
    const s = await dead();
    expect(errorsOf(s)).toEqual(['The machine could not complete the request']);
    s.transport.refresh(shared());
    await vi.advanceTimersByTimeAsync(60_000);
    expect(errorsOf(s)).toHaveLength(1);
    s.transport.close();
  });
  it.each<[string, (s: ReturnType<typeof setup>) => void]>([
    ['directory', (s) => s.transport.refresh(shared())],
    [
      'presence',
      (s) => {
        s.event({ t: 'presence', machine, online: false, at: 1 });
        s.event({ t: 'presence', machine, online: true, at: 2 });
      },
    ],
    [
      'connection',
      (s) => {
        s.state(false);
        s.state(true);
      },
    ],
  ])('comes back with the next change of the %s', async (_, change) => {
    const s = await dead();
    letsIn(s);
    change(s);
    await vi.advanceTimersByTimeAsync(1);
    expect(back(s)).toBe(true);
    s.transport.close();
  });
  it('is not said to have failed again after a click on another agent there heard it', async () => {
    vi.useFakeTimers();
    const s = setup();
    refuses(s);
    s.transport.refresh(shared());
    s.transport.post({ type: 'visible', ids: [qualify(machine, 'two')] });
    const attached = s.transport.attachSession(sessionId, 'person');
    await vi.advanceTimersByTimeAsync(60_000);
    expect(await attached).toBe(false);
    expect(errorsOf(s)).toEqual([]);
    s.transport.close();
  });
  it('asks once more for the first directory after it, and not for changes elsewhere', async () => {
    const s = await dead();
    const asked = s.open.mock.calls.length;
    for (let second = 0; second < 240; second++) {
      s.transport.refresh(shared());
      await vi.advanceTimersByTimeAsync(1000);
    }
    expect(s.open).toHaveBeenCalledTimes(asked + 1);
    s.transport.close();
  });
  it.each<[string, (s: ReturnType<typeof setup>) => void]>([
    [
      'other access',
      (s) => s.transport.refresh({ machines: [{ ...entry, access: 'control' }], sessions: [] }),
    ],
    [
      'a machine that was away',
      (s) => {
        s.event({ t: 'presence', machine, online: false, at: 1 });
        s.event({ t: 'presence', machine, online: true, at: 2 });
      },
    ],
    [
      'a new connection',
      (s) => {
        s.state(false);
        s.state(true);
      },
    ],
  ])('gives %s its own half minute to be heard of', async (_, change) => {
    const s = await dead();
    change(s);
    await vi.advanceTimersByTimeAsync(20_000);
    letsIn(s);
    await vi.advanceTimersByTimeAsync(4000);
    expect(back(s)).toBe(true);
    s.transport.close();
  });
});
it('an action that meets the last refusal is said not to have happened, once', async () => {
  vi.useFakeTimers();
  const s = setup();
  refuses(s);
  s.transport.refresh(shared());
  void s.transport.attachSession(sessionId);
  await vi.advanceTimersByTimeAsync(30_200);
  expect(errorsOf(s)).toEqual([]);
  s.transport.post({ type: 'session:relaunchBatch', sessionIds: [sessionId], requestId: 42 });
  await vi.advanceTimersByTimeAsync(10_000);
  expect(errorsOf(s)).toEqual(['The machine could not complete the request']);
  s.transport.close();
});
describe('a terminal whose machine refuses the first try after a reconnect', () => {
  const terminals = (s: ReturnType<typeof setup>) =>
    s.received.mock.calls.filter(([m]) => m.t === 'attach');
  async function running() {
    vi.useFakeTimers();
    const s = setup();
    letsIn(s);
    s.transport.refresh(shared());
    s.transport.post({ type: 'visible', ids: [sessionId] });
    await vi.advanceTimersByTimeAsync(1);
    s.transport.post({ type: 'term:start', sessionId, cols: 80, rows: 24 });
    await vi.advanceTimersByTimeAsync(1);
    expect(terminals(s)).toHaveLength(1);
    s.state(false);
    s.received.mockClear();
    return s;
  }
  it.each(['workbench', 'terminal and workbench'])('starts again, when the %s', async (what) => {
    const s = await running();
    s.received.mockImplementation((msg, ch: Channel) => {
      if (what !== 'workbench' || msg.t !== 'attach') ch.close('no_access');
    });
    s.state(true);
    s.transport.refresh(shared());
    await vi.advanceTimersByTimeAsync(400);
    expect(s.closeSession).not.toHaveBeenCalled();
    s.received.mockClear();
    letsIn(s);
    await vi.advanceTimersByTimeAsync(5000);
    expect(terminals(s)).toHaveLength(1);
    s.transport.post({ type: 'term:input', sessionId, data: 'x' });
    await vi.advanceTimersByTimeAsync(1);
    expect(s.received.mock.lastCall?.[0]).toEqual({ t: 'input', data: 'x' });
    s.transport.close();
  });
  it('is not asked for again by each directory while the machine still refuses', async () => {
    const s = await running();
    refuses(s);
    s.state(true);
    await vi.advanceTimersByTimeAsync(100);
    const asked = s.open.mock.calls.length;
    for (let i = 0; i < 5; i++) s.transport.refresh(shared());
    await vi.advanceTimersByTimeAsync(1);
    expect(s.open).toHaveBeenCalledTimes(asked);
    s.transport.close();
  });
  it('is closed when it alone is refused by a machine that lets the person in', async () => {
    const s = await running();
    s.received.mockImplementation((msg, ch: Channel) => {
      if (msg.t === 'attach') ch.close('no_access');
      else void ch.send(JSON.stringify({ message: { type: 'state', sessions: [{ id: 'one' }] } }));
    });
    s.state(true);
    s.transport.refresh(shared());
    // One no can pass: the machine may have started just now.
    await vi.advanceTimersByTimeAsync(10_000);
    expect(s.closeSession).not.toHaveBeenCalled();
    expect(s.askDirectory).toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(s.closeSession).toHaveBeenCalledExactlyOnceWith(sessionId, 'You no longer have access');
    s.transport.close();
  });
  it.each(['no_access', 'limit'] as const)(
    'is asked for no more often after %s because the directory changes elsewhere',
    async (code) => {
      async function asked(changes: boolean) {
        const s = await running();
        s.received.mockImplementation((msg, ch: Channel) => {
          if (msg.t === 'attach') ch.close(code);
          else
            void ch.send(JSON.stringify({ message: { type: 'state', sessions: [{ id: 'one' }] } }));
        });
        s.state(true);
        s.transport.refresh(shared());
        for (let second = 0; second < 20; second++) {
          await vi.advanceTimersByTimeAsync(1000);
          if (changes) s.transport.refresh(shared());
        }
        expect(s.closeSession).not.toHaveBeenCalled();
        s.transport.close();
        return terminals(s).length;
      }
      const quiet = await asked(false);
      expect(quiet).toBeGreaterThan(2);
      expect(await asked(true)).toBe(quiet);
    },
  );
  it.each(['the line dropped', 'the computer slept'])(
    'is not closed for a second refusal long after the first, when %s in between',
    async (what) => {
      const s = await running();
      s.received.mockImplementation((msg, ch: Channel) => {
        if (msg.t === 'attach') ch.close('no_access');
        else
          void ch.send(JSON.stringify({ message: { type: 'state', sessions: [{ id: 'one' }] } }));
      });
      s.state(true);
      s.transport.refresh(shared());
      await vi.advanceTimersByTimeAsync(400);
      expect(terminals(s).length).toBeGreaterThan(0);
      if (what === 'the line dropped') {
        s.state(false);
        await vi.advanceTimersByTimeAsync(600_000);
        s.state(true);
        s.transport.refresh(shared());
      } else vi.setSystemTime(Date.now() + 600_000);
      const before = terminals(s).length;
      await vi.advanceTimersByTimeAsync(3000);
      expect(terminals(s).length).toBeGreaterThan(before);
      expect(s.closeSession).not.toHaveBeenCalled();
      s.transport.close();
    },
  );
  it('is asked for less and less while the machine is at its limit', async () => {
    const s = await running();
    s.received.mockImplementation((msg, ch: Channel) => {
      if (msg.t === 'attach') ch.close('limit');
      else void ch.send(JSON.stringify({ message: { type: 'state', sessions: [{ id: 'one' }] } }));
    });
    s.state(true);
    s.transport.refresh(shared());
    await vi.advanceTimersByTimeAsync(600_000);
    expect(terminals(s).length).toBeGreaterThan(15);
    expect(terminals(s).length).toBeLessThan(40);
    expect(s.closeSession).not.toHaveBeenCalled();
    s.transport.close();
  });
});
it('a machine that had let the person in and refuses them now has taken it back once the directory says so', async () => {
  const s = setup();
  s.transport.refresh(shared());
  s.transport.post({ type: 'visible', ids: [sessionId] });
  await vi.waitFor(() => expect(s.received).toHaveBeenCalledOnce());
  const [, ch] = s.received.mock.calls[0];
  await ch.send(JSON.stringify({ message: { type: 'state', sessions: [{ id: 'one' }] } }));
  ch.close('no_access');
  await vi.waitFor(() => expect(s.askDirectory).toHaveBeenCalledOnce());
  expect(s.closeViews).not.toHaveBeenCalled();
  s.transport.refresh({ machines: [], sessions: [] });
  expect(s.closeViews).toHaveBeenCalledExactlyOnceWith(machine, 'You no longer have access');
});
it.each(['no_access', 'remote_off'] as const)(
  'one %s from a machine the directory still lists closes nothing, and everything comes back',
  async (code) => {
    vi.useFakeTimers();
    const s = setup();
    letsIn(s);
    s.transport.refresh(shared());
    s.transport.post({ type: 'visible', ids: [sessionId] });
    s.transport.post({ type: 'changes:subscribe', sessionIds: [sessionId] });
    s.transport.post({ ...start, sessionId });
    await vi.advanceTimersByTimeAsync(1);
    const [, workbench] = s.received.mock.calls.find(([m]) => m.post) ?? [];
    const [, terminal] = s.received.mock.calls.find(([m]) => m.t === 'attach') ?? [];
    silent(s);
    s.transport.post({ type: 'term:input', sessionId, data: 'kept' });
    await vi.advanceTimersByTimeAsync(1);
    refuses(s, code);
    terminal.close(code);
    workbench.close(code);
    await vi.advanceTimersByTimeAsync(1000);
    expect(unsent(s).join('')).toBe('kept');
    s.received.mockClear();
    letsIn(s);
    // The answer to the question that the refusal made this window ask the Cloud.
    s.transport.refresh(shared());
    await vi.advanceTimersByTimeAsync(5000);
    const asked = s.received.mock.calls.map(([m]) => m.t ?? m.post.type);
    expect(asked).toEqual(expect.arrayContaining(['attach', 'visible', 'changes:subscribe']));
    expect(s.closeViews).not.toHaveBeenCalled();
    expect(s.closeSession).not.toHaveBeenCalled();
    s.transport.close();
  },
);
it('a machine that had let the person in and goes on refusing is still asked now and then', async () => {
  vi.useFakeTimers();
  const s = await switchedOff('no_access');
  s.transport.post({ type: 'visible', ids: [sessionId] });
  s.open.mockRejectedValue(new ChannelClosed('no_access'));
  await vi.advanceTimersByTimeAsync(600_000);
  const tries = s.open.mock.calls.length;
  expect(tries).toBeGreaterThan(15);
  expect(tries).toBeLessThan(40);
  expect(errorsOf(s)).toHaveLength(1);
  expect(s.closeViews).not.toHaveBeenCalled();
  s.transport.close();
});
it('says that an action did not happen while the machine has not heard yet, and asks for a file again', async () => {
  vi.useFakeTimers();
  const s = setup();
  s.transport.refresh(shared());
  s.received.mockImplementationOnce((_msg, ch: Channel) => ch.close('no_access'));
  s.transport.post({ type: 'session:relaunchBatch', sessionIds: [sessionId], requestId: 42 });
  s.transport.post({ type: 'readFile', path: qualify(machine, '/a') });
  await vi.advanceTimersByTimeAsync(600);
  const asked = s.received.mock.calls.slice(1).map(([m]) => m.post.type);
  expect(asked).toEqual(['readFile']);
  const said = s.emit.mock.calls.map(([m]) => JSON.stringify(m)).join();
  expect(said).toContain('The machine could not complete the request');
  expect(said).not.toContain('no longer have access');
  s.transport.close();
});
/** Without news, a machine that goes on refusing is asked once in this time, however often a view asks. */
const ASKED_AGAIN_MS = 5 * 60_000;
it('a view that keeps asking a machine that refuses gets a plain answer in the end', async () => {
  vi.useFakeTimers();
  const s = setup();
  s.received.mockImplementation((_msg, ch: Channel) => ch.close('no_access'));
  s.transport.refresh(shared());
  s.transport.post({ type: 'visible', ids: [sessionId] });
  await vi.advanceTimersByTimeAsync(120_000);
  const asked = s.received.mock.calls.length;
  expect(asked).toBeLessThan(13);
  await vi.advanceTimersByTimeAsync(2 * ASKED_AGAIN_MS);
  expect(s.received.mock.calls.length - asked).toBeLessThanOrEqual(2);
  s.transport.close();
  expect(vi.getTimerCount()).toBe(0);
});
it('believes a refusal at once where the directory gives no access', async () => {
  const s = setup();
  s.received.mockImplementation((_msg, ch: Channel) => ch.close('no_access'));
  expect(await s.transport.attachSession(sessionId)).toBe(false);
  expect(s.open).toHaveBeenCalledOnce();
  expect(s.closeViews).toHaveBeenCalledExactlyOnceWith(machine, 'You no longer have access');
});
it('access that ends before the machine first answered is not asked for again', async () => {
  vi.useFakeTimers();
  const s = setup();
  s.transport.refresh(shared());
  const attached = s.transport.attachSession(sessionId);
  await vi.advanceTimersByTimeAsync(1);
  s.transport.refresh({ machines: [], sessions: [] });
  expect(await attached).toBe(false);
  expect(vi.getTimerCount()).toBe(0);
});
describe('an agent asked for before anything is known about its machine', () => {
  const comes = async (s: ReturnType<typeof setup>, attached: Promise<boolean>) => {
    await vi.waitFor(() => expect(s.received).toHaveBeenCalledOnce());
    const [msg, ch] = s.received.mock.calls[0];
    expect(msg.post).toEqual({ type: 'visible', ids: ['one'] });
    await ch.send(JSON.stringify({ message: { type: 'state', sessions: [{ id: 'one' }] } }));
    expect(await attached).toBe(true);
    s.transport.close();
  };
  it('comes when the first try to connect fails and a later one succeeds', async () => {
    const s = setup('connecting');
    const attached = s.transport.attachSession(sessionId);
    s.state(false);
    s.state('connecting');
    s.state(true);
    s.transport.refresh(shared());
    await comes(s, attached);
  });
  it('comes when it is asked for between two tries', async () => {
    const s = setup(false);
    const attached = s.transport.attachSession(sessionId);
    s.state('connecting');
    s.state(true);
    s.transport.refresh(shared());
    await comes(s, attached);
  });
  it.each(['at first', 'after a reconnect'])(
    'comes when the line is up and the directory is still being read, %s',
    async (when) => {
      const s = setup();
      if (when === 'after a reconnect') {
        s.transport.refresh(shared());
        s.state(false);
        s.transport.refresh(null);
      }
      s.state('reading');
      const attached = s.transport.attachSession(sessionId);
      s.state(true);
      s.transport.refresh(shared());
      await comes(s, attached);
    },
  );
  it.each([
    ['is offline', [{ ...entry, online: false }]],
    ['is not listed', []],
  ] as const)(
    'gets a plain no as soon as the directory says that its machine %s',
    async (_, machines) => {
      const s = setup('reading');
      const attached = s.transport.attachSession(sessionId);
      s.transport.refresh({ machines: [...machines], sessions: [] });
      expect(await attached).toBe(false);
      expect(s.open).not.toHaveBeenCalled();
    },
  );
  it('gets a plain no after half a minute without a connection', async () => {
    vi.useFakeTimers();
    const s = setup(false);
    const attached = s.transport.attachSession(sessionId);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(await attached).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });
});
describe('an action that still waits for the connection when the machine refuses it', () => {
  const act = (requestId: number) =>
    ({ type: 'session:relaunchBatch', sessionIds: [sessionId], requestId }) satisfies WebviewToHost;
  const errors = (s: ReturnType<typeof setup>) =>
    s.emit.mock.calls.flatMap(([m]) => (m.type === 'error' ? [m.message] : []));
  function refusing(s: ReturnType<typeof setup>) {
    let refuse = () => {};
    s.open.mockImplementationOnce(
      () =>
        new Promise((_, reject) => {
          refuse = () => reject(new ChannelClosed('no_access'));
        }),
    );
    return () => refuse();
  }
  it('is said not to have happened, once for all of them', async () => {
    vi.useFakeTimers();
    const s = setup();
    s.transport.refresh(shared());
    const refuse = refusing(s);
    s.transport.post(act(42));
    s.transport.post(act(43));
    refuse();
    await vi.advanceTimersByTimeAsync(600);
    expect(errors(s)).toEqual(['The machine could not complete the request']);
    expect(JSON.stringify(s.received.mock.calls)).not.toContain('relaunchBatch');
    s.transport.close();
  });
  it('is not mentioned beside the news that the access is gone', async () => {
    const s = setup();
    const refuse = refusing(s);
    s.transport.post(act(42));
    refuse();
    await vi.waitFor(() => expect(s.closeViews).toHaveBeenCalledOnce());
    expect(errors(s)).toEqual([]);
  });
  it('is silent about what the app sent by itself', async () => {
    vi.useFakeTimers();
    const s = setup();
    s.transport.refresh(shared());
    const refuse = refusing(s);
    s.transport.post({ type: 'visible', ids: [sessionId] });
    refuse();
    await vi.advanceTimersByTimeAsync(600);
    expect(errors(s)).toEqual([]);
    s.transport.close();
  });
});

describe('a question on a machine where nothing is open', () => {
  const here = crypto.randomUUID();
  const other = crypto.randomUUID();
  type View = NonNullable<Parameters<ReturnType<typeof setup>['transport']['refresh']>[0]>;
  type Row = View['sessions'][number];
  const row = (state: Row['state'], access: Row['access'] = 'control', on = machine): Row => ({
    machine: on,
    session: 'one',
    access,
    state,
  });
  const directory = (...sessions: Row[]): View => ({
    machines: [machine, other, here].map((id) => ({
      id,
      access: 'control' as const,
      online: true,
      remoteAccess: true,
    })),
    sessions,
  });
  const listed = {
    type: 'state',
    sessions: [{ id: 'one', name: 'one' }],
    projects: [],
    agents: [],
  };
  const ask = { askId: 'a1', callerSessionId: 'one', callerHandle: 'claude-1' };
  const say = (received: ReturnType<typeof setup>['received'], message: unknown) =>
    received.mock.lastCall?.[1].send(JSON.stringify({ message }));
  const types = (emit: ReturnType<typeof setup>['emit']) => emit.mock.calls.map(([m]) => m.type);

  it.each(['control', 'owner'] as const)('is heard with access %s', async (access) => {
    const { transport, open, received, emit } = setup(true, here);
    transport.refresh(directory(row('working', access)));
    await settled();
    expect(open).not.toHaveBeenCalled();
    transport.refresh(directory(row('needs_you', access)));
    await settled();
    expect(open.mock.calls).toEqual([[machine, 'rpc', 'workbench']]);
    expect(received.mock.calls.map(([m]) => m)).toEqual([{ post: { type: 'visible', ids: [] } }]);
    say(received, { type: 'mcp:asksSnapshot', asks: [ask] });
    await settled();
    expect(emit).toHaveBeenLastCalledWith(
      expect.objectContaining({
        asks: [expect.objectContaining({ askId: qualify(machine, 'a1') })],
      }),
      machine,
    );
  });

  it('is not asked for where the person may only look, nor on this computer', async () => {
    const { transport, open } = setup(true, here);
    transport.refresh(directory(row('needs_you', 'view'), row('needs_you', 'owner', here)));
    await settled();
    expect(open).not.toHaveBeenCalled();
  });

  it('uses one connection for each machine, however often the directory is read', async () => {
    const { transport, open, received } = setup(true, here);
    for (let read = 0; read < 3; read += 1) {
      transport.refresh(
        directory(
          row('needs_you'),
          { ...row('needs_you'), session: 'two' },
          row('needs_you', 'control', other),
        ),
      );
      await settled();
    }
    expect(open.mock.calls.map(([to]) => to)).toEqual([machine, other]);
    expect(received).toHaveBeenCalledTimes(2);
  });

  it('lets go once nobody waits there, and hears the next one', async () => {
    const { transport, open, received, closed } = setup(true, here);
    transport.refresh(directory(row('needs_you')));
    await settled();
    transport.post({ type: 'mcp:askAnswer', askId: qualify(machine, 'a1'), answer: 'approve' });
    await settled();
    expect(received.mock.lastCall?.[0].post).toMatchObject({ askId: 'a1', answer: 'approve' });
    transport.refresh(directory(row('working')));
    await settled();
    expect(closed).toHaveBeenCalledOnce();
    transport.refresh(directory(row('working')));
    await settled();
    expect(open).toHaveBeenCalledOnce();
    transport.refresh(directory(row('needs_you')));
    await settled();
    expect(open).toHaveBeenCalledTimes(2);
  });

  it('keeps the agents of that machine out of the list until one is opened, and then stays', async () => {
    const { transport, received, emit, closed, open } = setup(true, here);
    transport.refresh(directory(row('needs_you')));
    await settled();
    say(received, listed);
    await settled();
    expect(types(emit)).not.toContain('state');
    expect(await transport.attachSession(sessionId, 'person')).toBe(true);
    expect(emit).toHaveBeenLastCalledWith(
      expect.objectContaining({ sessions: [expect.objectContaining({ id: sessionId })] }),
      machine,
    );
    transport.refresh(directory(row('working')));
    await settled();
    expect(closed).not.toHaveBeenCalled();
    expect(open).toHaveBeenCalledOnce();
  });

  it('is asked for on a connection that is there already', async () => {
    const { transport, open, received, closed } = setup(true, here);
    void transport.calls(machine).config({ op: 'settings.get' });
    await settled();
    transport.refresh(directory(row('needs_you')));
    await settled();
    expect(received.mock.lastCall?.[0]).toEqual({ post: { type: 'visible', ids: [] } });
    transport.refresh(directory(row('working')));
    await settled();
    expect(open).toHaveBeenCalledOnce();
    expect(closed).not.toHaveBeenCalled();
  });

  it('comes back by itself after the line dropped', async () => {
    const { transport, open, received, state } = setup(true, here);
    transport.refresh(directory(row('needs_you')));
    await settled();
    state(false);
    state(true);
    transport.refresh(directory(row('needs_you')));
    await settled();
    expect(open).toHaveBeenCalledTimes(2);
    expect(received).toHaveBeenCalledTimes(2);
    expect(received.mock.lastCall?.[0]).toEqual({ post: { type: 'visible', ids: [] } });
  });

  it.each(['no_access', 'remote_off'] as const)(
    'hears a pending question again after %s when the directory still lists it',
    async (reason) => {
      const { transport, open, received, emit } = setup(true, here);
      transport.refresh(directory(row('needs_you')));
      await settled();
      await say(received, listed);
      await settled();
      received.mock.lastCall?.[1].close(reason);
      await settled();
      transport.refresh(directory(row('needs_you')));
      await vi.waitFor(() => expect(open).toHaveBeenCalledTimes(2));
      await settled();
      await say(received, { type: 'mcp:asksSnapshot', asks: [ask] });
      await settled();
      expect(emit).toHaveBeenLastCalledWith(
        expect.objectContaining({
          asks: [expect.objectContaining({ askId: qualify(machine, 'a1') })],
        }),
        machine,
      );
    },
  );

  it('is asked for now and then, without a word, on a machine that refuses, until nobody needs it', async () => {
    vi.useFakeTimers();
    const { transport, open, emit, received } = setup(true, here);
    received.mockImplementation((_body, ch: Channel) => ch.close('no_access'));
    transport.refresh(directory(row('needs_you')));
    await vi.advanceTimersByTimeAsync(60_000);
    const tries = open.mock.calls.length;
    expect(tries).toBeLessThan(15);
    await vi.advanceTimersByTimeAsync(2 * ASKED_AGAIN_MS);
    const later = open.mock.calls.length;
    expect(later - tries).toBeLessThanOrEqual(2);
    expect(types(emit)).not.toContain('error');
    transport.refresh(directory(row('working')));
    await vi.advanceTimersByTimeAsync(2 * ASKED_AGAIN_MS);
    transport.refresh(directory(row('working')));
    await vi.advanceTimersByTimeAsync(1000);
    expect(open).toHaveBeenCalledTimes(later);
  });

  it('says nothing of a machine that is too old or full', async () => {
    const { transport, emit, received } = setup(true, here);
    received.mockImplementation((_body, ch: Channel) => ch.close('machine_needs_update'));
    transport.refresh(directory(row('needs_you')));
    await settled();
    expect(types(emit)).not.toContain('error');
  });
});

it('accepts a restart result exactly once for the request that asked for it', async () => {
  const { createReplies } = await import('./reply');
  const replies = createReplies();
  replies.sent({ type: 'session:restart', sessionId, requestId: 43 });
  const restored = { type: 'agentScope:result', sessionId, requestId: 43, ok: true } as const;
  expect(replies.accept(restored)).toBe(true);
  expect(replies.accept(restored)).toBe(false);
});

async function attachSubmitTerminal(s: ReturnType<typeof setup>, supported = true) {
  const attachAgent = s.transport.attachSession(sessionId);
  await vi.waitFor(() => expect(s.received).toHaveBeenCalledTimes(1));
  await s.received.mock.calls[0][1].send(
    JSON.stringify({
      message: {
        type: 'state',
        sessions: [{ id: 'one' }],
        ...(supported && { terminalSubmit: true }),
      },
    }),
  );
  expect(await attachAgent).toBe(true);
  return attach(s);
}

it.each([false, true])(
  'negotiates submit before it can affect the terminal channel (support: %s)',
  async (supported) => {
    const s = setup();
    const channel = await attachSubmitTerminal(s, supported);
    const draft = '\x1b[200~one\rtwo\x1b[201~';
    s.transport.post({ type: 'term:submit', sessionId, requestId: 5, data: draft });
    if (supported) {
      await vi.waitFor(() =>
        expect(bodies(s).at(-1)).toEqual({ t: 'submit', requestId: 5, data: draft }),
      );
      await channel.send(JSON.stringify({ t: 'submitted', requestId: 5, status: 'interrupted' }));
    } else {
      expect(bodies(s).at(-1)?.t).toBe('attach');
    }
    expect(s.emit).toHaveBeenCalledWith(
      {
        type: 'term:submitted',
        requestId: 5,
        status: supported ? 'interrupted' : 'needs_update',
      },
      machine,
    );
    await channel.send(JSON.stringify({ t: 'output', data: 'still connected' }));
    expect(s.emit).toHaveBeenCalledWith(
      { type: 'term:data', sessionId, data: 'still connected' },
      machine,
    );
    expect(s.closed).not.toHaveBeenCalled();
    s.transport.close();
  },
);

it.each(['denied', 'no_access', 'session_ended', 'closed', 'replaced'] as const)(
  'settles an outstanding submit exactly once when %s',
  async (how) => {
    const s = setup();
    const channel = await attachSubmitTerminal(s);
    const request = { type: 'term:submit', sessionId, requestId: 8, data: 'draft' } as const;
    s.transport.post(request);
    await vi.waitFor(() => expect(bodies(s).at(-1)).toMatchObject({ t: 'submit', requestId: 8 }));

    if (how === 'denied') {
      await channel.send(JSON.stringify({ t: 'submitted', requestId: 8, status: 'unavailable' }));
      await channel.send(JSON.stringify({ t: 'submitted', requestId: 8, status: 'sent' }));
    } else if (how === 'replaced') {
      const fresh = await attach(s);
      await fresh.send(JSON.stringify({ t: 'submitted', requestId: 8, status: 'sent' }));
    } else if (how === 'closed') channel.close('machine_offline');
    else await channel.send(JSON.stringify({ t: 'refused', error: how })).catch(() => {});

    const replies = () =>
      s.emit.mock.calls.map(([event]) => event).filter(({ type }) => type === 'term:submitted');
    await vi.waitFor(() =>
      expect(replies()).toEqual([
        {
          type: 'term:submitted',
          requestId: 8,
          status: how === 'denied' ? 'unavailable' : 'unknown',
        },
      ]),
    );
    s.transport.close();
    expect(replies()).toHaveLength(1);
  },
);

/** The workbench channel a machine's messages come down, once something has opened it. */
async function workbenchOf(s: ReturnType<typeof setup>, opened = 0): Promise<Channel> {
  await vi.waitFor(() => expect(s.received.mock.calls.length).toBeGreaterThan(opened));
  return s.received.mock.calls[opened][1];
}
const says = (ch: Channel, message: object) => ch.send(JSON.stringify({ message }));

it.each([false, true])(
  'lets only the person’s own machine take their attention (own: %s)',
  async (own) => {
    const s = setup(true, null, true, own);
    s.transport.post({ type: 'visible', ids: [sessionId] });
    const ch = await workbenchOf(s);
    await says(ch, { type: 'activateSession', sessionId: 'one' });
    const action = { kind: 'openUrl', url: 'http://x', focus: true };
    await says(ch, { type: 'mcp:ui', requestId: 'r', sessionId: 'one', action });
    const events = () => s.emit.mock.calls.map(([event]) => event);
    await vi.waitFor(() => expect(events().some((e) => e.type === 'mcp:ui')).toBe(true));
    expect(events().some((e) => e.type === 'activateSession')).toBe(own);
    expect(events().find((e) => e.type === 'mcp:ui')).toMatchObject({ action: { focus: own } });
  },
);

it('says which window is looked at only to an engine that takes it, again after a reconnect', async () => {
  const s = setup();
  const focusPosts = () =>
    s.received.mock.calls.filter(([m]) => m.post?.type === 'window:focus').length;
  s.transport.post({ type: 'visible', ids: [sessionId] });
  const old = await workbenchOf(s);
  await says(old, { type: 'state', sessions: [{ id: 'one' }] });
  await settled();
  expect(focusPosts()).toBe(0);
  await says(old, { type: 'state', sessions: [{ id: 'one' }], windowFocus: true });
  await vi.waitFor(() => expect(focusPosts()).toBe(1));
  await says(old, { type: 'state', sessions: [{ id: 'one' }], windowFocus: true });
  await settled();
  expect(focusPosts()).toBe(1);

  const before = s.received.mock.calls.length;
  old.close('machine_offline');
  await vi.waitFor(() => expect(s.received.mock.calls.length).toBeGreaterThan(before), {
    timeout: 3000,
  });
  const again = await workbenchOf(s, before);
  await says(again, { type: 'state', sessions: [{ id: 'one' }], windowFocus: true });
  await vi.waitFor(() => expect(focusPosts()).toBe(2));
});

describe.each([
  ['machine_offline', OFFLINE, (s: ReturnType<typeof setup>) => drop(s, 'machine_offline')],
  ['cloud_unreachable', CLOUD_UNREACHABLE, (s: ReturnType<typeof setup>) => s.state(false)],
] as const)('a line lost to %s', (_, why, lose) => {
  const dialogs = (s: ReturnType<typeof setup>) =>
    s.emit.mock.calls.filter(([message]) => message.type === 'error');

  it.each([
    ['asked for by the person', false],
    ['asked for again by the app before an answer', true],
  ])('raises no dialog over a folder %s', async (_how, askedAgain) => {
    const s = setup();
    const path = qualify(machine, '/work');
    s.transport.post({ type: 'readDir', path });
    await vi.waitFor(() => expect(s.received).toHaveBeenCalledTimes(1));
    if (askedAgain) {
      s.transport.post({ type: 'readDir', path, auto: true });
      await vi.waitFor(() => expect(s.received).toHaveBeenCalledTimes(2));
    }
    lose(s);
    await settled();
    expect(dialogs(s)).toEqual([]);
    s.transport.close();
  });
  it('tells a person that their press may not have arrived', async () => {
    const s = setup();
    silent(s);
    s.transport.post(kill);
    await vi.waitFor(() => expect(s.received).toHaveBeenCalledOnce());
    lose(s);
    await settled();
    expect(dialogs(s)).toEqual([[{ type: 'error', message: UNKNOWN }, machine]]);
    s.transport.close();
  });
  it('fails a save that is under way', async () => {
    const s = setup();
    silent(s);
    const saved = s.transport.calls(machine).writeFile('/a', 'text');
    await vi.waitFor(() => expect(s.received).toHaveBeenCalledOnce());
    lose(s);
    expect(await saved).toEqual({ ok: false, error: why });
    s.transport.close();
  });
  it('fails a read that nothing asks again in the view that asked', async () => {
    const s = setup();
    silent(s);
    s.transport.post({ ...at('readFile'), requestId: 4 } as WebviewToHost);
    await vi.waitFor(() => expect(s.received).toHaveBeenCalledOnce());
    lose(s);
    await settled();
    expect(s.emit.mock.calls).toMatchObject([
      [{ type: 'fileContent', doc: { error: why } }, machine],
    ]);
    s.transport.close();
  });
  it('says why a project could not be read, which has no view to fail in', async () => {
    const s = setup();
    silent(s);
    s.transport.post({ type: 'requestProject', path: qualify(machine, '/w') });
    await vi.waitFor(() => expect(s.received).toHaveBeenCalledOnce());
    lose(s);
    await settled();
    expect(dialogs(s)).toEqual([[{ type: 'error', message: why }, machine]]);
    s.transport.close();
  });
});

it.each(['remote_off', 'no_access'] as const)(
  'asks a machine that closed with %s again when its agent is clicked, though the directory never changed',
  async (code) => {
    const s = setup();
    const answered = letsIn(s);
    const view = shared();
    s.transport.refresh(view);
    expect(await s.transport.attachSession(sessionId, 'person')).toBe(true);
    await answered();
    s.received.mock.calls[0][1].close(code);
    await settled();
    // Nothing but the click dials again at once.
    const dials = s.open.mock.calls.length;
    s.transport.refresh(view);
    await settled();
    expect(s.open).toHaveBeenCalledTimes(dials);
    s.received.mockClear();
    expect(await s.transport.attachSession(sessionId, 'person')).toBe(true);
    // The agent is still on screen, so only the call shows that the click reached the machine.
    await vi.waitFor(() => expect(s.received).toHaveBeenCalled());
    await answered();
    s.transport.close();
  },
);
it('a click on a machine whose remote access is still off is refused again', async () => {
  const s = setup();
  const answered = letsIn(s);
  s.transport.refresh(shared());
  await s.transport.attachSession(sessionId, 'person');
  await answered();
  s.received.mock.calls[0][1].close('remote_off');
  await settled();
  s.open.mockRejectedValue(new ChannelClosed('remote_off'));
  // The one that was open is still shown, and says so in its place.
  const other = qualify(machine, 'two');
  expect(await s.transport.attachSession(other, 'person')).toBe(false);
  expect(s.closeViews).not.toHaveBeenCalled();
  s.transport.close();
});

/** A machine that was let in and then closed with "off", while the directory stays as it was. */
async function switchedOff(code: 'remote_off' | 'no_access' = 'remote_off') {
  const s = setup();
  const answered = letsIn(s);
  const view = shared();
  s.transport.refresh(view);
  await s.transport.attachSession(sessionId, 'person');
  await answered();
  s.received.mock.calls[0][1].close(code);
  await vi.waitFor(() => expect(s.askDirectory).toHaveBeenCalledOnce());
  s.received.mockClear();
  s.open.mockClear();
  return { ...s, answered };
}
const repo: WebviewToHost = { type: 'openRepo', path: qualify(machine, '/w'), agentId: 'shell' };
const sentTo = (s: ReturnType<typeof setup>) =>
  s.received.mock.calls.map(([body]) => body.post?.type ?? body.call);
it.each([
  ['is off', 'remote_off', true, ASKED_AGAIN_MS],
  ['is off, at the first try', 'remote_off', false, ASKED_AGAIN_MS],
  // It let them in before, so it is more likely to do so again soon.
  ['has no access for them, after it had let them in', 'no_access', true, 30_000],
  ['has no access for them, at the first try', 'no_access', false, ASKED_AGAIN_MS],
] as const)(
  'a machine that says it %s is not dialled more often for views that go on asking',
  async (_label, code, letInBefore, pause) => {
    vi.useFakeTimers();
    const s = letInBefore ? await switchedOff(code) : setup();
    s.open.mockRejectedValue(new ChannelClosed(code));
    if (!letInBefore) s.transport.refresh(shared());
    const calls = s.transport.calls(machine);
    const views = () => {
      s.transport.post({ type: 'visible', ids: [sessionId] });
      s.transport.post({ type: 'readDir', path: qualify(machine, '/w'), auto: true });
      void calls.folders.list({ path: null, hidden: false });
      void calls.machine.settings().catch(() => {});
      void calls.config({ op: 'launchers.get' });
      void calls.permissions({ op: 'native.get' });
    };
    const goOn = async (ms: number) => {
      for (let time = 0; time < ms; time += 2000) {
        views();
        await vi.advanceTimersByTimeAsync(2000);
      }
    };
    // It has its half minute first.
    await goOn(60_000);
    const settled = s.open.mock.calls.length;
    await goOn(2 * ASKED_AGAIN_MS);
    const more = s.open.mock.calls.length - settled;
    expect(more).toBeGreaterThan(0);
    expect(more).toBeLessThanOrEqual((2 * ASKED_AGAIN_MS) / pause);
    // News of the machine is another matter.
    const before = s.open.mock.calls.length;
    s.transport.refresh(shared());
    await vi.advanceTimersByTimeAsync(1);
    if (code === 'remote_off') expect(s.open).toHaveBeenCalledTimes(before + 1);
    s.transport.close();
  },
);
describe('a machine that says no for a while and changes its mind, when no news comes and nobody clicks', () => {
  it.each(
    [
      ['off for 5 seconds', 'remote_off', false, 5000],
      ['refused for 20 seconds after the line was lost', 'no_access', true, 20_000],
      ['refused for a minute after the line was lost', 'no_access', true, 60_000],
      ['refused for ten minutes after the line was lost', 'no_access', true, 600_000],
    ].flatMap(([label, ...rest]) => [
      [`${label}, while views ask`, ...rest, true],
      [`${label}, while nothing asks`, ...rest, false],
    ]) as [string, 'remote_off' | 'no_access', boolean, number, boolean][],
  )('%s', async (_label, code, lineLost, ms, viewsAsk) => {
    vi.useFakeTimers();
    const s = setup();
    let answered = letsIn(s);
    s.transport.refresh(shared());
    s.transport.post({ type: 'visible', ids: [sessionId] });
    await vi.advanceTimersByTimeAsync(100);
    await answered();
    if (lineLost) {
      s.state(false);
      await vi.advanceTimersByTimeAsync(45_000);
      s.open.mockRejectedValue(new ChannelClosed(code));
      s.state(true);
    } else {
      s.open.mockRejectedValue(new ChannelClosed(code));
      s.received.mock.calls[0][1].close(code);
    }
    const pass = async (time: number) => {
      for (let done = 0; done < time; done += 1000) {
        if (viewsAsk)
          s.transport.post({ type: 'readDir', path: qualify(machine, '/w'), auto: true });
        await vi.advanceTimersByTimeAsync(1000);
      }
    };
    await pass(ms);
    s.open.mockReset();
    s.open.mockImplementation(s.opens);
    answered = letsIn(s);
    s.emit.mockClear();
    await pass(ASKED_AGAIN_MS + 5000);
    await answered();
    expect(s.emit.mock.calls.some(([m]) => m.type === 'state' && m.sessions.length === 1)).toBe(
      true,
    );
    s.transport.close();
  });
  it('is reached at once by a click on an agent that is still on screen', async () => {
    vi.useFakeTimers();
    const s = setup();
    let answered = letsIn(s);
    s.transport.refresh(shared());
    s.transport.post({ type: 'visible', ids: [sessionId] });
    await vi.advanceTimersByTimeAsync(100);
    await answered();
    s.open.mockRejectedValue(new ChannelClosed('remote_off'));
    s.received.mock.calls[0][1].close('remote_off');
    await vi.advanceTimersByTimeAsync(10_000);
    s.open.mockReset();
    s.open.mockImplementation(s.opens);
    answered = letsIn(s);
    s.received.mockClear();
    expect(await s.transport.attachSession(sessionId, 'person')).toBe(true);
    await vi.advanceTimersByTimeAsync(100);
    expect(s.received).toHaveBeenCalled();
    await answered();
    s.transport.close();
  });
});
describe('a machine that rests after its no', () => {
  it('is asked at once when it comes back, for a person who only has an agent of it', async () => {
    vi.useFakeTimers();
    const s = setup(true, null, false);
    const row = (online: boolean) => ({
      machines: [],
      sessions: [{ ...sessionShare('one'), online }],
    });
    s.open.mockRejectedValue(new ChannelClosed('remote_off'));
    s.transport.refresh(row(true));
    s.transport.post({ type: 'visible', ids: [sessionId] });
    await vi.advanceTimersByTimeAsync(1000);
    s.transport.refresh(row(true));
    await vi.advanceTimersByTimeAsync(10_000);
    s.transport.refresh(row(false));
    await vi.advanceTimersByTimeAsync(10_000);
    s.open.mockClear();
    s.transport.refresh(row(true));
    await vi.advanceTimersByTimeAsync(1000);
    expect(s.open).toHaveBeenCalled();
    s.transport.close();
  });
  it('is asked when a person opens something for it, and again by itself after another no', async () => {
    vi.useFakeTimers();
    const s = setup();
    s.open.mockRejectedValue(new ChannelClosed('remote_off'));
    s.transport.refresh(shared());
    s.transport.post({ type: 'visible', ids: [sessionId] });
    await vi.advanceTimersByTimeAsync(10_000);
    s.open.mockClear();
    s.transport.personAsks(machine);
    await vi.advanceTimersByTimeAsync(1000);
    expect(s.open).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(ASKED_AGAIN_MS);
    expect(s.open).toHaveBeenCalledTimes(2);
    s.transport.close();
  });
});
it('sends New agent to a machine that had said it was off', async () => {
  const s = await switchedOff();
  s.transport.post(repo);
  await vi.waitFor(() => expect(sentTo(s)).toContain('openRepo'));
  await s.answered();
  s.transport.close();
});
it.each([
  ['a new folder', (s) => s.transport.calls(machine).folders.create({ parent: '/w', name: 'a' })],
  ['a settings change', (s) => s.transport.calls(machine).machine.change({ set: 'name', to: 'b' })],
  [
    'a saved setting',
    (s) =>
      s.transport.calls(machine).config({ op: 'launchers.add', commandLine: 'demo', label: null }),
  ],
] as [string, (s: ReturnType<typeof setup>) => Promise<unknown>][])(
  'asks a machine that had said it was off for %s',
  async (_label, ask) => {
    const s = await switchedOff('no_access');
    void ask(s);
    await vi.waitFor(() => expect(s.received).toHaveBeenCalled());
    await s.answered();
    s.transport.close();
  },
);
it('does not dial a machine that said it was off for what the app sends or repeats by itself', async () => {
  const s = await switchedOff();
  const calls = s.transport.calls(machine);
  s.transport.post({ type: 'readDir', path: qualify(machine, '/w'), auto: true });
  s.transport.post({ type: 'term:resize', sessionId, cols: 80, rows: 24 });
  s.transport.post({ type: 'visible', ids: [sessionId] });
  await calls.folders.recent();
  await calls.folders.list({ path: null, hidden: false });
  await calls.machine.settings();
  await calls.config({ op: 'launchers.get' });
  await calls.permissions({ op: 'native.get' });
  await settled();
  expect(s.open).not.toHaveBeenCalled();
  await s.answered();
  s.transport.close();
});
it('keeps a machine the directory removed blocked for what a person asks', async () => {
  const s = await switchedOff();
  s.transport.refresh({ machines: [], sessions: [] });
  s.transport.post(repo);
  s.transport.post({ type: 'kill', id: sessionId });
  await s.transport.calls(machine).folders.create({ parent: '/w', name: 'a' });
  await settled();
  expect(s.open).not.toHaveBeenCalled();
  await s.answered();
  s.transport.close();
});
it.each(['remote_off', 'no_access'] as const)(
  'raises a dialog over an unanswered folder read at %s only when a person asked for it',
  async (code) => {
    for (const auto of [true, false]) {
      const s = setup();
      silent(s);
      s.transport.post({ type: 'readDir', path: qualify(machine, '/w'), ...(auto && { auto }) });
      await vi.waitFor(() => expect(s.received).toHaveBeenCalledOnce());
      s.received.mock.calls[0][1].close(code);
      await settled();
      expect(errorsOf(s)).toEqual(auto ? [] : [reason(code)]);
      s.transport.close();
    }
  },
);
const attachNotices = (s: ReturnType<typeof setup>) =>
  s.emit.mock.calls.flatMap(([m]) => (m.type === 'session:attachTimedOut' ? [m.message] : []));
it('says remote access is off when a click finds it still off', async () => {
  const s = await switchedOff();
  s.open.mockRejectedValue(new ChannelClosed('remote_off'));
  // The one that was open is still shown, and says so in its place.
  const other = qualify(machine, 'two');
  expect(await s.transport.attachSession(other, 'person')).toBe(false);
  expect(attachNotices(s)).toEqual([reason('remote_off')]);
  await s.answered();
  s.transport.close();
});
it('says access is gone when a clicked machine goes on refusing', async () => {
  vi.useFakeTimers();
  const s = setup();
  refuses(s);
  s.transport.refresh(shared());
  const attached = s.transport.attachSession(sessionId, 'person');
  await vi.advanceTimersByTimeAsync(60_000);
  expect(await attached).toBe(false);
  expect(attachNotices(s)).toEqual([reason('no_access')]);
  s.transport.close();
});
it('keeps a machine the directory removed blocked when something is opened for it', async () => {
  const s = await switchedOff();
  s.transport.refresh({ machines: [], sessions: [] });
  s.transport.personAsks(machine);
  await s.transport.calls(machine).folders.recent();
  await settled();
  expect(s.open).not.toHaveBeenCalled();
  await s.answered();
  s.transport.close();
});

const unsent = (s: ReturnType<typeof setup>) =>
  s.terminal.mock.calls.flatMap(([, event]) => (event.t === 'unsent' ? [event.data] : []));
const type = (s: ReturnType<typeof setup>, data: string) =>
  s.transport.post({ type: 'term:input', sessionId, data });

it('keeps what was typed into a connection that dropped before the machine had it', async () => {
  const s = setup();
  const ch = await attach(s);
  silent(s);
  type(s, 'm');
  type(s, '-');
  await settled();
  ch.close('machine_offline');
  type(s, 'o');
  await vi.waitFor(() => expect(unsent(s).join('')).toBe('m-o'));
});
it('keeps what was typed while the machine refused it', async () => {
  const s = setup();
  const ch = await attach(s);
  s.received.mockImplementation((body) =>
    body.t === 'input'
      ? ch.send(JSON.stringify({ t: 'refused', error: 'controlled_by_other' }))
      : undefined,
  );
  type(s, 'l');
  type(s, 's');
  await vi.waitFor(() => expect(unsent(s).join('')).toBe('ls'));
});
it('keeps nothing the machine took, and no reply of the terminal itself', async () => {
  const s = setup();
  const ch = await attach(s);
  type(s, 'ls');
  await settled();
  ch.close('machine_offline');
  type(s, '\x1b[I');
  await settled();
  expect(unsent(s)).toEqual([]);
});

it('keeps nothing of a terminal that was closed', async () => {
  const s = setup();
  await attach(s);
  silent(s);
  type(s, 'ls');
  await settled();
  s.transport.post({ type: 'term:dispose', sessionId });
  await settled();
  expect(unsent(s)).toEqual([]);
});
it('neither drops nor repeats what was under way when a terminal is opened again', async () => {
  const s = setup();
  await attach(s);
  type(s, 'arrived');
  await settled();
  silent(s);
  type(s, 'a');
  type(s, 'b');
  await settled();
  s.received.mockReset();
  s.transport.post(start);
  await vi.waitFor(() => expect(unsent(s).join('')).toBe('ab'));
  type(s, 'c');
  const sent = () => bodies(s).flatMap((body) => (body.t === 'input' ? [body.data] : []));
  await vi.waitFor(() => expect(sent()).toContain('c'));
  await settled();
  expect(sent()).toEqual(['c']);
  expect(unsent(s).join('')).toBe('ab');
});
it('sends what is typed during a re-attach in the order it was typed', async () => {
  const s = setup();
  await attach(s);
  s.transport.post(start);
  type(s, 'kept');
  type(s, 'later');
  await vi.waitFor(() =>
    expect(bodies(s).flatMap((body) => (body.t === 'input' ? [body.data] : []))).toEqual([
      'kept',
      'later',
    ]),
  );
});

const inputs = (s: ReturnType<typeof setup>) =>
  bodies(s).flatMap((body) => (body.t === 'input' ? [body.data] : []));
/** The machine gets keys and answers only when told to. */
async function slow() {
  const s = setup();
  const ch = await attach(s);
  const answers: (() => void)[] = [];
  s.received.mockImplementation((body) =>
    body.t === 'input' ? new Promise<void>((done) => answers.push(done)) : undefined,
  );
  return { s, ch, answer: () => answers.shift()?.() };
}
it('joins keys only while earlier ones are still under way', async () => {
  const { s, answer } = await slow();
  for (const key of 'abcdefgh') type(s, key);
  await settled();
  answer();
  await vi.waitFor(() => expect(inputs(s)).toEqual(['a', 'b']));
  for (let i = 0; i < 4; i++) {
    await settled();
    answer();
  }
  await vi.waitFor(() => expect(inputs(s)).toEqual(['a', 'b', 'c', 'd', 'efgh']));
  const events = s.terminal.mock.calls.map(([, event]) => event);
  const seqs = events.flatMap((event) => (event.t === 'typing' ? [event.seq] : []));
  answer();
  await vi.waitFor(() =>
    expect(s.terminal.mock.calls.at(-1)?.[1]).toEqual({
      t: 'typed',
      seq: seqs.at(-1),
    }),
  );
});
it('never joins Enter to the text before it, and keeps a resize in its place', async () => {
  const { s, answer } = await slow();
  for (const key of ['a', 'b', 'c', 'd', 'e', 'f', '\r', 'g', 'h']) type(s, key);
  s.transport.post({ type: 'term:resize', sessionId, cols: 90, rows: 20 });
  type(s, 'i');
  for (let i = 0; i < 12; i++) {
    await settled();
    answer();
  }
  await vi.waitFor(() =>
    expect(
      bodies(s).flatMap((b) => (b.t === 'input' ? [b.data] : b.t === 'resize' ? [b.cols] : [])),
    ).toEqual(['a', 'b', 'c', 'd', 'ef', '\r', 'gh', 90, 'i']),
  );
});
it('gives back joined keys that never left, in order', async () => {
  const { s, ch } = await slow();
  for (const key of 'abcdefgh') type(s, key);
  await settled();
  ch.close('machine_offline');
  await vi.waitFor(() => expect(unsent(s).join('')).toBe('abcdefgh'));
  await settled();
  expect(unsent(s).join('')).toBe('abcdefgh');
});

it('asks only a machine that is connected and can for a tree, and never connects or complains for it', async () => {
  const s = setup();
  const tree = () => s.transport.calls(machine).readTree({ path: '/work', maxBytes: 1 });
  expect(await tree()).toMatchObject({ ok: false });
  await settled();
  expect(s.received).not.toHaveBeenCalled();
  void s.transport.attachSession(sessionId);
  await vi.waitFor(() => expect(s.received).toHaveBeenCalledTimes(1));
  const channel = s.received.mock.calls[0][1];
  const state = (more: object) =>
    channel.send(
      JSON.stringify({ message: { type: 'state', sessions: [{ id: 'one' }], ...more } }),
    );
  await state({});
  expect(await tree()).toMatchObject({ ok: false });
  expect(s.received).toHaveBeenCalledTimes(1);
  await state({ readsAhead: true });
  const diff = { path: qualify(machine, '/work/a'), auto: true, maxBytes: 5 } as const;
  s.transport.post({ type: 'readDiff', ...diff });
  await vi.waitFor(() => expect(s.received).toHaveBeenCalledTimes(2));
  const asked = tree();
  await vi.waitFor(() => expect(s.received).toHaveBeenCalledTimes(3));
  drop(s, 'machine_offline');
  expect(await asked).toMatchObject({ ok: false });
  expect(await tree()).toMatchObject({ ok: false });
  s.transport.post({ type: 'readDiff', ...diff });
  expect(s.emit.mock.calls.map(([message]) => message.type)).not.toContain('error');
  expect(s.emit.mock.calls.map(([message]) => message.type)).not.toContain('fileDiff');
  s.transport.close();
});

it('never connects to a machine to stop a search there', async () => {
  const s = setup();
  const stopped = await s.transport.calls(machine).find({ do: 'stop', id: 'one' });
  expect(stopped).toMatchObject({ end: 'stopped' });
  await settled();
  expect(s.received).not.toHaveBeenCalled();
  s.transport.close();
});

it('numbers a read only for a machine that takes the number: an older one refuses it', async () => {
  const s = setup();
  const reads = () =>
    s.received.mock.calls.flatMap(([{ post }]) => (post?.type === 'readFile' ? [post] : []));
  const read = () => s.transport.post({ type: 'readFile', path: qualify(machine, '/a.md') });
  read();
  await vi.waitFor(() => expect(reads()).toEqual([{ type: 'readFile', path: '/a.md' }]));
  const channel: Channel = s.received.mock.calls[0][1];
  const state = { type: 'state', sessions: [{ id: 'one' }], readsAsked: true };
  await channel.send(JSON.stringify({ message: state }));
  read();
  await vi.waitFor(() => expect(reads()[1]).toMatchObject({ asked: expect.any(Number) }));
  s.transport.close();
});
it('opens a large image in parts only on a machine that serves them, and waits while parts come', async () => {
  const s = setup();
  const path = '/work/a.png';
  const image = Buffer.alloc(3 * DOWNLOAD_CHUNK_BYTES, 1);
  const read = () => s.transport.post({ type: 'readFile', path: qualify(machine, path) });
  const requests = () => s.received.mock.calls.map(([body]) => body);
  read();
  await vi.waitFor(() => expect(requests()).toEqual([{ post: { type: 'readFile', path } }]));
  const channel: Channel = s.received.mock.calls[0][1];
  const answer = (message: object) => channel.send(JSON.stringify({ message }));
  await answer({ type: 'state', sessions: [], fileParts: 8 });
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  onTestFinished(() => void vi.useRealTimers());
  s.received.mockClear();
  read();
  await vi.waitFor(() =>
    expect(requests()).toEqual([{ post: { type: 'readFile', path, parts: true } }]),
  );
  const part = (offset: number) => ({
    version: 'v1',
    size: image.length,
    base64: image.subarray(offset, offset + DOWNLOAD_CHUNK_BYTES).toString('base64'),
  });
  const doc = { path, content: '', language: 'plaintext', truncated: false, binary: true };
  await answer({ type: 'fileContent', doc, first: part(0) });
  await vi.waitFor(() => expect(s.received).toHaveBeenCalledTimes(3));
  const shown = () =>
    s.emit.mock.calls.flatMap(([message]) => (message.type === 'fileContent' ? [message.doc] : []));
  for (const { id, args } of requests().slice(1)) {
    await vi.advanceTimersByTimeAsync(20_000);
    expect(shown()).toEqual([]);
    await channel.send(
      JSON.stringify({ id, ok: true, value: { ok: true, ...part(args[0].offset) } }),
    );
  }
  await vi.waitFor(() => expect(shown()).toHaveLength(1));
  expect(shown()[0]).toMatchObject({
    path: qualify(machine, path),
    image: { bytes: image.length, dataUrl: `data:image/png;base64,${image.toString('base64')}` },
  });
  await vi.advanceTimersByTimeAsync(60_000);
  expect(shown()).toHaveLength(1);
  s.transport.close();
});

it('asks for an image on a new connection once the list has told how, and not when its tab is closed', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  onTestFinished(() => void vi.useRealTimers());
  const s = setup();
  const at = (path: string) => qualify(machine, path);
  const posts = () =>
    s.received.mock.calls.flatMap(([{ post }]) => (post?.type === 'readFile' ? [post] : []));
  const read = (path: string) => s.transport.post({ type: 'readFile', path: at(path) });
  s.transport.post({ type: 'visible', ids: [sessionId] });
  for (const path of ['/a.png', '/closed.png', '/a.md']) read(path);
  s.transport.post({ type: 'watchFiles', paths: ['/a.png', '/a.md'].map(at) });
  await vi.waitFor(() => expect(posts()).toEqual([{ type: 'readFile', path: '/a.md' }]));
  const channel: Channel = s.received.mock.calls[0][1];
  const state = { type: 'state', sessions: [{ id: 'one' }], fileParts: 8 };
  await channel.send(JSON.stringify({ message: state }));
  await vi.waitFor(() => expect(posts()).toHaveLength(2));
  expect(posts()[1]).toEqual({ type: 'readFile', path: '/a.png', parts: true });

  s.closeChannels();
  s.received.mockClear();
  await vi.advanceTimersByTimeAsync(1000);
  read('/late.png');
  await vi.waitFor(() => expect(s.received).toHaveBeenCalled());
  expect(posts().some(({ path }) => path === '/late.png')).toBe(false);
  await vi.advanceTimersByTimeAsync(2000);
  await vi.waitFor(() => expect(posts()).toContainEqual({ type: 'readFile', path: '/late.png' }));
  s.transport.close();
});

describe('a code that is answered once and never again', () => {
  // The machine speaks for its own agent, and with the last one the terminal is still attached.
  const says = networkErrorCode.options.filter(
    (code) => code !== 'session_ended' && code !== 'controlled_by_other',
  );
  it.each(says)(
    '%s: the terminal and the workbench come back, and nothing is lost',
    async (code) => {
      vi.useFakeTimers();
      const s = setup();
      letsIn(s);
      s.transport.refresh(shared());
      s.transport.post({ type: 'visible', ids: [sessionId] });
      s.transport.post({ ...start, sessionId });
      await vi.advanceTimersByTimeAsync(1);
      const [, workbench] = s.received.mock.calls.find(([m]) => m.post) ?? [];
      const [, terminal] = s.received.mock.calls.find(([m]) => m.t === 'attach') ?? [];
      silent(s);
      s.transport.post({ type: 'term:input', sessionId, data: 'kept' });
      await vi.advanceTimersByTimeAsync(1);
      s.received.mockClear();
      letsIn(s);
      terminal.close(code);
      workbench.close(code);
      await vi.advanceTimersByTimeAsync(1000);
      s.transport.refresh(shared());
      await vi.advanceTimersByTimeAsync(10 * 60_000);
      const asked = s.received.mock.calls.map(([m]) => m.t ?? m.post?.type);
      expect(asked).toEqual(expect.arrayContaining(['attach', 'visible']));
      expect(unsent(s).join('')).toBe('kept');
      expect(s.closeViews).not.toHaveBeenCalled();
      expect(s.closeSession).not.toHaveBeenCalled();
      s.transport.close();
    },
  );
});
it('goes on saying that remote access is off once the directory has said so', async () => {
  const s = setup();
  s.transport.refresh({ machines: [{ ...entry, remoteAccess: false }], sessions: [] });
  const failed = s.transport
    .calls(machine)
    .config({ op: 'launchers.add', commandLine: 'demo', label: null });
  expect(await failed).toMatchObject({ message: 'Remote access is off on that machine' });
  s.transport.post({ ...start, sessionId });
  expect(s.terminal).toHaveBeenLastCalledWith(sessionId, { t: 'refused', error: 'remote_off' });
  s.transport.close();
});
