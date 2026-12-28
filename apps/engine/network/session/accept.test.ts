import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { RemoteAction } from '@conduit/protocol/network/access';
import {
  type AcceptedChannel,
  type Channel,
  createChannels,
} from '@conduit/protocol/network/channel';
import { agentDown } from '@conduit/protocol/network/channel-messages';
import type { DeviceCertificate } from '@conduit/protocol/network/identity';
import { expect, it, onTestFinished, vi } from 'vitest';
import { testTempDir } from '../../../../test/helpers/temp-roots';
import { openAuditLog } from '../audit-log';
import { acceptChannel, CALL_MS } from './accept';
import { UnreadableCall } from './dispatch';
import { createRefusedAudit, type RefusedAudit } from './refused-audit';

const machine = randomUUID(),
  device = randomUUID(),
  person = randomUUID();
const publicKey = { kty: 'EC', crv: 'P-256', x: 'A'.repeat(43), y: 'B'.repeat(43) } as const;
const cert: DeviceCertificate = {
  iss: 'https://cloud.test',
  sub: device,
  person,
  kind: 'client',
  sign: publicKey,
  encrypt: publicKey,
  iat: 0,
  exp: Date.now() + 86400000,
  serial: randomUUID(),
};
function setup(kind: Channel['kind'], name: string, from = cert, refusedAudit?: RefusedAudit) {
  let listener: Parameters<Channel['onMessage']>[0] | undefined;
  let ended: Parameters<Channel['onClose']>[0] | undefined;
  const send = vi.fn(async (_body: string) => {});
  const close = vi.fn<Channel['close']>((error) => ended?.(error ?? null));
  const channel: AcceptedChannel = {
    kind,
    name,
    connectionId: '',
    onMessage: (cb) => {
      listener = cb;
    },
    onClose: (cb) => {
      ended = cb;
    },
    mayStillSend: () => {},
    send,
    close,
  };
  const allowed = new Set<RemoteAction>(['view', 'type']);
  const watchers = new Set<() => void>();
  let off = false;
  const access: Parameters<typeof acceptChannel>[0]['access'] = {
    blocked: () => (off ? 'remote_off' : null),
    reaches: () => allowed.size > 0,
    decide: (who, action) =>
      allowed.has(action) && who.person === person && who.device === device
        ? { ok: true, files: 'filtered' }
        : { ok: false, error: 'no_access' },
    apply: async () => ({ ok: true, value: undefined }),
    onChanged: (cb) => {
      watchers.add(cb);
      return () => watchers.delete(cb);
    },
  };
  const resolve = vi.fn<import('./dispatch').Resolver>(() => [
    { kind: 'session', session: 'abc', machine },
  ]);
  const handle = vi.fn<import('./accept').ChannelHandler['handle']>(async () => {});
  const dispose = vi.fn();
  const restrict = vi.fn();
  const dropped = vi.fn();
  /** What a handler sends its answers through. */
  let reply: (text: string) => Promise<void> = async () => {};
  const open: Parameters<typeof acceptChannel>[0]['open'] = (channel) => {
    reply = (text) => channel.send(text);
    return { handle, dispose, restrict };
  };
  acceptChannel({ machine, access, open, resolve, dropped, refusedAudit }, from, channel);
  const accept = (lane: AcceptedChannel) =>
    acceptChannel({ machine, access, open, resolve, dropped, refusedAudit }, from, lane);
  return {
    resolve,
    accept,
    reply: (value: unknown) => reply(JSON.stringify(value)),
    raw: (body: string) => listener?.(body),
    deliver: (value: unknown) => listener?.(JSON.stringify(value)),
    close,
    send,
    allowed,
    handle,
    dispose,
    restrict,
    dropped,
    off() {
      off = true;
      for (const cb of watchers) cb();
    },
    change() {
      for (const cb of watchers) cb();
    },
    watchers,
  };
}
it('refuses a principal that is not the certificate person before any handler runs', async () => {
  const s = setup('terminal', 'local-1');
  await s.deliver({ t: 'attach', cols: 80, rows: 24, person: randomUUID() });
  expect(s.handle).not.toHaveBeenCalled();
  expect(s.close).toHaveBeenCalled();
});
it('answers a denied submit with its id before it can reach the terminal handler', async () => {
  const s = setup('terminal', 'local-1');
  await s.deliver({ t: 'attach', cols: 80, rows: 24 });
  s.allowed.delete('type');
  await s.deliver({ t: 'submit', requestId: 7, data: 'draft' });
  expect(s.handle).toHaveBeenCalledOnce();
  expect(s.send).toHaveBeenCalledWith(
    JSON.stringify({ t: 'submitted', requestId: 7, status: 'unavailable' }),
  );
  expect(s.close).not.toHaveBeenCalled();
});
it('lowering Control to View stops typing on an open terminal immediately', async () => {
  const s = setup('terminal', 'local-1');
  await s.deliver({ t: 'attach', cols: 80, rows: 24 });
  await s.deliver({ t: 'input', data: 'x' });
  expect(s.handle).toHaveBeenCalledTimes(2);
  s.allowed.delete('type');
  s.change();
  expect(s.restrict).toHaveBeenCalled();
  await s.deliver({ t: 'input', data: 'y' });
  expect(s.handle).toHaveBeenCalledTimes(2);
  s.allowed.clear();
  s.change();
  expect(s.dispose).toHaveBeenCalledTimes(1);
  expect(s.watchers.size).toBe(0);
});
it('says that it could not read a call, not that access is gone', async () => {
  const s = setup('rpc', 'workbench');
  const id = randomUUID();
  s.resolve.mockImplementation(() => {
    throw new UnreadableCall(id);
  });
  await s.deliver({ id, call: 'writeFile', args: ['/f', 'x', null] });
  expect(s.send).toHaveBeenCalledWith(JSON.stringify({ id, ok: false, error: 'invalid' }));
  expect(s.handle).not.toHaveBeenCalled();
  expect(s.close).not.toHaveBeenCalled();
});
it('does not answer a running call because of an unreadable one with its id', async () => {
  const s = setup('rpc', 'workbench');
  s.allowed.add('folders.browse');
  const running = hung();
  s.handle.mockImplementationOnce(running.handle);
  const id = randomUUID();
  void s.deliver({ id, call: 'folders.list', args: [{ path: null, hidden: false }] });
  await vi.waitFor(() => expect(s.handle).toHaveBeenCalledOnce());
  s.resolve.mockImplementation(() => {
    throw new UnreadableCall(id);
  });
  await s.deliver({ id, call: 'writeFile', args: ['/f', 'x', null] });
  expect(s.send).not.toHaveBeenCalled();
  running.finish();
});
it('refuses folder calls from someone who cannot start agents', async () => {
  const s = setup('rpc', 'workbench');
  const id = randomUUID();
  await s.deliver({ id, call: 'folders.list', args: [{ path: null, hidden: false }] });
  expect(s.handle).not.toHaveBeenCalled();
  expect(s.send).toHaveBeenCalledWith(JSON.stringify({ id, ok: false, error: 'no_access' }));
  s.allowed.add('folders.browse');
  await s.deliver({
    id: randomUUID(),
    call: 'folders.list',
    args: [{ path: null, hidden: false }],
  });
  expect(s.handle).toHaveBeenCalledOnce();
});
it('binds an agent source machine to its verified engine certificate', async () => {
  const s = setup('rpc', 'agent', { ...cert, kind: 'engine' });
  s.allowed.add('message');
  await s.deliver({
    id: randomUUID(),
    task: null,
    from: { machine: randomUUID(), session: 'a' },
    body: { tool: 'send_message', to: { machine, session: 'b' }, text: 'hi' },
  });
  expect(s.handle).not.toHaveBeenCalled();
  expect(s.close).toHaveBeenCalled();
});
const attach = { t: 'attach', cols: 80, rows: 20 };
it.each([
  ['preview', 'x'.repeat(18), { id: randomUUID(), path: 'hello' }, 'files.read'],
  ['events', randomUUID(), { cancel: true }, 'view'],
  [
    'localhost',
    'abc/8000',
    { t: 'http', method: 'GET', path: '/', headers: {}, id: randomUUID() },
    'localhost',
  ],
  ['rpc', 'workbench', { post: { type: 'visible', ids: ['abc'] } }, 'view'],
] as const)(
  'rechecks %s on remote-off and supplies the file scope',
  async (kind, name, body, action) => {
    const s = setup(kind, name);
    s.allowed.add(action);
    await s.deliver(body);
    expect(s.handle.mock.lastCall?.[2]).toBe('filtered');
    s.allowed.clear();
    s.change();
    expect(s.close).toHaveBeenCalledWith('no_access');
    expect(s.watchers.size).toBe(0);
  },
);
it('requires attach before any other terminal action, exactly once', async () => {
  for (const body of [{ t: 'release' }, { t: 'take' }, { t: 'input', data: 'hi' }]) {
    const s = setup('terminal', 'abc');
    await s.deliver(body);
    expect(s.close).toHaveBeenCalledWith('invalid');
  }
  const s = setup('terminal', 'abc');
  await s.deliver(attach);
  await s.deliver(attach);
  expect(s.handle).toHaveBeenCalledOnce();
  expect(s.close).toHaveBeenCalledWith('invalid');
});
it.each([
  { t: 'answer', person, allow: true },
  { t: 'resize', cols: 2, rows: 3 },
])('view cannot issue $t', async (body) => {
  const s = setup('terminal', 'abc');
  s.allowed.delete('type');
  await s.deliver(attach);
  await s.deliver(body);
  expect(s.handle).toHaveBeenCalledOnce();
});
const run = (name: string) => ({
  id: randomUUID(),
  task: null,
  from: { machine: device, session: 'raw' },
  body: { tool: 'run', name, args: {} },
});
it('does not exchange client and engine certificates', async () => {
  const client = setup('rpc', 'agent');
  await client.deliver(run('send_input'));
  expect(client.handle).not.toHaveBeenCalled();
  const engine = setup('terminal', 'abc', { ...cert, kind: 'engine' });
  await engine.deliver(attach);
  expect(engine.handle).not.toHaveBeenCalled();
});
it.each([
  ['send_input', 'type'],
  ['attach_folder', 'machine.settings'],
  ['read_screen', 'view'],
  ['close_session', 'stop'],
  ['open_terminal', 'session.start'],
  ['list_agents', 'list'],
] as const)('checks %s against %s', async (name, action) => {
  const s = setup('rpc', 'agent', { ...cert, kind: 'engine' });
  s.allowed.clear();
  s.allowed.add('folders.browse');
  if (action !== 'view') s.allowed.add('view');
  await s.deliver(run(name));
  expect(s.handle).not.toHaveBeenCalled();
  const ok = setup('rpc', 'agent', { ...cert, kind: 'engine' });
  ok.allowed.add(action);
  await ok.deliver(run(name));
  expect(ok.handle).toHaveBeenCalledOnce();
});
it.each(['ready', 'mcp:revokeGrant', '__proto__', 'constructor'])(
  'rejects shell and removed posts %s',
  async (type) => {
    const s = setup('rpc', 'workbench');
    await s.deliver({ post: { type } });
    expect(s.handle).not.toHaveBeenCalled();
  },
);
it('clearing empty subscriptions is valid, but unresolved resources fail closed by id', async () => {
  const s = setup('rpc', 'workbench');
  s.allowed.add('files.read');
  s.resolve.mockReturnValue([]);
  await s.deliver({ post: { type: 'visible', ids: [] } });
  await s.deliver({ post: { type: 'watchFiles', paths: [] } });
  expect(s.handle).toHaveBeenCalledTimes(2);
  s.resolve.mockReturnValue(null);
  const id = randomUUID();
  await s.deliver({ id, call: 'writeFile', args: [] });
  expect(s.send).toHaveBeenCalledWith(JSON.stringify({ id, ok: false, error: 'no_access' }));
  expect(s.close).not.toHaveBeenCalled();
  expect(s.handle).toHaveBeenCalledTimes(2);
});
it.each([
  ['rpc', 'workbench', 2 * 1024 * 1024],
  ['terminal', 'abc', 1024 * 1024],
  ['events', randomUUID(), 65536],
  ['preview', 'x'.repeat(18), 65536],
  ['localhost', 'abc/8000', 1024 * 1024],
] as const)('limits %s before parsing even malformed JSON', async (kind, name, limit) => {
  const s = setup(kind, name);
  await s.raw('é'.repeat(limit / 2 + 1));
  expect(s.close).toHaveBeenCalledWith('limit');
});
it.each(['kill', 'rename'])('answers a %s that is too long by its number', async (type) => {
  const s = setup('rpc', 'workbench');
  const id = randomUUID();
  const name = 'é'.repeat(1024 * 1024);
  for (const post of [
    { type, requestId: 7, id, name },
    { type, id, requestId: 7, name },
  ])
    await s.raw(JSON.stringify({ post }));
  const said = s.send.mock.calls.map(([text]) => JSON.parse(text).message);
  const refused = {
    type: 'session:opResult',
    requestId: 7,
    ok: false,
    message: expect.any(String),
  };
  expect(said).toEqual([refused, refused]);
  // Only the message's own number counts.
  s.send.mockClear();
  await s.raw(JSON.stringify({ post: { type, by: { requestId: 8 }, name } }));
  expect(JSON.parse(s.send.mock.calls[0][0]).message).toMatchObject({ type: 'error' });
  expect(s.close).not.toHaveBeenCalled();
});
const words = (message: string) => JSON.stringify({ message: { type: 'error', message } });
const tooMuch = (id: string) => JSON.stringify({ id, ok: false, error: 'limit' });
function largeRequest(call: string) {
  const data = 'a'.repeat(2100000);
  const args =
    call === 'upload'
      ? [{ id: 'part', folder: '/work', name: 'a', base64: data, last: true, onConflict: 'refuse' }]
      : ['/work/a', data];
  return { id: randomUUID(), call, args };
}
it.each(['upload', 'writeFile'])(
  'checks write access before parsing large %s content',
  async (call) => {
    const request = largeRequest(call);
    const s = setup('rpc', 'workbench');
    await s.deliver(request);
    expect(s.send).toHaveBeenCalledWith(tooMuch(request.id));
    expect(s.handle).not.toHaveBeenCalled();
    const malformed = setup('rpc', 'workbench');
    await malformed.raw(JSON.stringify(request).slice(0, -1));
    expect(malformed.send).toHaveBeenCalledWith(tooMuch(request.id));
    const unresolved = setup('rpc', 'workbench');
    unresolved.allowed.add('files.write');
    unresolved.resolve.mockReturnValue([]);
    await unresolved.deliver(request);
    expect(unresolved.send).toHaveBeenCalledWith(tooMuch(request.id));
    for (const { close } of [s, malformed, unresolved]) expect(close).not.toHaveBeenCalled();
  },
);
it.each(['upload', 'writeFile'])('allows a larger %s part only for its own call', async (call) => {
  const s = setup('rpc', 'workbench');
  s.allowed.add('files.write');
  await s.deliver(largeRequest(call));
  expect(s.handle).toHaveBeenCalledOnce();
  const other = setup('rpc', 'workbench');
  const id = randomUUID();
  await other.deliver({
    id,
    call: 'folders.recent',
    args: [call, 'a'.repeat(2100000)],
  });
  expect(other.send).toHaveBeenCalledExactlyOnceWith(tooMuch(id));
  expect(other.close).not.toHaveBeenCalled();
});

it.each([
  ['send_message', 'message'],
  ['submit_worker_report', 'task.report'],
] as const)('only routes %s to the addressed Engine with permission', async (tool, action) => {
  const make = (target: string) => ({
    ...run(''),
    body: { tool, to: { machine: target, session: 'abc' }, text: 'hello' },
  });
  const local = setup('rpc', 'agent', { ...cert, kind: 'engine' });
  local.allowed.add(action);
  await local.deliver(make(machine));
  expect(local.handle).toHaveBeenCalledOnce();
  local.allowed.delete(action);
  await local.deliver(make(machine));
  expect(local.handle).toHaveBeenCalledOnce();
  const foreign = setup('rpc', 'agent', { ...cert, kind: 'engine' });
  foreign.allowed.add(action);
  await foreign.deliver(make(randomUUID()));
  expect(foreign.handle).not.toHaveBeenCalled();
  expect(foreign.resolve).not.toHaveBeenCalled();
});
it.each([
  [{ tool: 'open_session', args: { path: '/project', agent: 'codex' } }, 'session.start'],
  [{ tool: 'cancel_task' }, 'task.cancel'],
] as const)('requires $1 for $0.tool', async (body, action) => {
  const s = setup('rpc', 'agent', { ...cert, kind: 'engine' });
  s.allowed.add(action);
  await s.deliver({ ...run(''), body });
  expect(s.handle).toHaveBeenCalledOnce();
  s.allowed.delete(action);
  await s.deliver({ ...run(''), body });
  expect(s.handle).toHaveBeenCalledOnce();
});
it('accepts a cancellation naming no resources with filtered scope', async () => {
  const s = setup('events', randomUUID());
  s.resolve.mockReturnValue([]);
  await s.deliver({ cancel: true });
  expect(s.handle.mock.lastCall?.[2]).toBe('filtered');
});
it('keeps the agent channel after a messaging task ends and checks the next call afresh', async () => {
  const s = setup('rpc', 'agent', { ...cert, kind: 'engine' });
  s.allowed.add('message');
  await s.deliver({
    ...run(''),
    body: { tool: 'send_message', to: { machine, session: 'abc' }, text: 'ok' },
  });
  s.allowed.delete('message');
  s.change();
  expect(s.close).not.toHaveBeenCalled();
  await s.deliver(run('read_screen'));
  expect(s.handle).toHaveBeenCalledTimes(2);
});
it('rechecks a write while pending but drops its guard on completion', async () => {
  for (const pending of [false, true]) {
    const s = setup('rpc', 'workbench');
    s.allowed.add('files.write');
    let finish = () => {};
    if (pending)
      s.handle.mockImplementationOnce(
        () =>
          new Promise<void>((resolve) => {
            finish = resolve;
          }),
      );
    const request = s.deliver({ id: randomUUID(), call: 'writeFile', args: ['/a', 'hello'] });
    if (!pending) await request;
    expect(s.handle).toHaveBeenCalledOnce();
    s.allowed.delete('files.write');
    s.change();
    finish();
    await request;
    expect(s.close).toHaveBeenCalledTimes(pending ? 1 : 0);
  }
});
it('clearing one subscription drops only its own guard', async () => {
  const s = setup('rpc', 'workbench');
  s.allowed.add('files.read');
  await s.deliver({ post: { type: 'visible', ids: ['abc'] } });
  await s.deliver({ post: { type: 'watchFiles', paths: ['/a'] } });
  s.resolve.mockReturnValue([]);
  await s.deliver({ post: { type: 'watchFiles', paths: [] } });
  s.allowed.delete('files.read');
  s.change();
  expect(s.close).not.toHaveBeenCalled();
  s.allowed.delete('view');
  s.change();
  expect(s.close).toHaveBeenCalledWith('stale');
});
it('rejects a dense 2 MiB RPC before allocating hundreds of thousands of objects', async () => {
  const s = setup('rpc', 'workbench');
  const text = `[${'{},'.repeat(699049)}{}]`;
  await s.raw(text);
  expect(s.close).toHaveBeenCalledWith('limit');
});
it('a workbench message over a limit ends nothing but itself', async () => {
  const s = setup('rpc', 'workbench');
  s.allowed.add('files.read');
  const many = (n: number) => Array.from({ length: n }, () => 'a');
  const call = (args: unknown[]) => ({ id: uuid(), call: 'folders.recent', args });
  for (const request of [call(['a'.repeat(3_000_000)]), call([many(70_000)])]) {
    await s.deliver(request);
    expect(s.send).toHaveBeenLastCalledWith(tooMuch(request.id));
  }
  const id = uuid();
  s.resolve.mockReturnValue(
    many(5000).map((_, i) => ({ kind: 'session', session: `s${i}`, machine })),
  );
  await s.deliver({ id, call: 'lsp:statusSnapshot', args: [] });
  expect(s.send).toHaveBeenLastCalledWith(tooMuch(id));
  await s.deliver({ post: { type: 'visible', ids: many(5) } });
  await s.deliver({ post: { type: 'watchFiles', paths: many(70_000) } });
  await s.deliver({ post: { type: 'watchFiles', paths: ['a'.repeat(3_000_000)] } });
  // Whoever sends it chooses what it is called, and that must not reach the log.
  await s.deliver({ post: { type: '/home/me/secret', text: 'a'.repeat(3_000_000) } });
  expect(s.dropped.mock.calls).toEqual([['visible'], ['watchFiles'], ['unknown']]);
  expect(s.handle).not.toHaveBeenCalled();
  s.resolve.mockReturnValue([{ kind: 'session', session: 'abc', machine }]);
  await s.deliver({ post: { type: 'visible', ids: ['abc'] } });
  expect(s.handle).toHaveBeenCalledOnce();
  expect(s.close).not.toHaveBeenCalled();
});
it('requires both start on this machine and access to the resolved space for openRepo', async () => {
  const s = setup('rpc', 'workbench');
  const post = { type: 'openRepo', path: '/work', space: randomUUID(), launchId: randomUUID() };
  s.allowed.add('session.start');
  s.resolve.mockReturnValue(null);
  await s.deliver({ post });
  expect(s.handle).not.toHaveBeenCalled();
  const allowed = setup('rpc', 'workbench');
  allowed.allowed.add('session.start');
  allowed.resolve.mockReturnValue([
    { kind: 'machine', id: machine },
    { kind: 'space', id: post.space },
  ]);
  await allowed.deliver({ post });
  expect(allowed.resolve).toHaveBeenCalledOnce();
  expect(allowed.handle).toHaveBeenCalledOnce();
});

it('answers a refused start, so nobody keeps asking for it', async () => {
  const s = setup('rpc', 'workbench');
  s.allowed.add('view');
  const post = { type: 'openRepo', path: '/work', launchId: randomUUID() };
  s.resolve.mockReturnValue([{ kind: 'machine', id: machine }]);
  await s.deliver({ post: { ...post, requestId: 7 } });
  expect(s.send.mock.calls.map(([text]) => JSON.parse(text))).toEqual([
    {
      message: {
        type: 'openRepo:result',
        requestId: 7,
        droppedRoots: [],
        error: 'access-ended',
      },
    },
  ]);
  // Without a number there is no result to answer with.
  await s.deliver({ post });
  expect(s.send).toHaveBeenCalledTimes(2);
  expect(s.send).toHaveBeenLastCalledWith(
    words('The agent could not be started from another device.'),
  );
  expect(s.handle).not.toHaveBeenCalled();
  expect(s.close).not.toHaveBeenCalled();
});

const uuid = () => randomUUID();
const list = () => ({ id: uuid(), call: 'folders.list', args: [{ path: null, hidden: false }] });
function hung() {
  let finish = () => {};
  const work = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const handle: import('./accept').ChannelHandler['handle'] = async (_frame, _who, _files, hold) =>
    hold(work);
  return { work, handle, finish: () => finish() };
}
it.each([
  ['folders.cancelSearch', { id: uuid(), call: 'folders.cancelSearch', args: [{ id: 'one' }] }],
  ['lsp:cancel', { id: uuid(), call: 'lsp:cancel', args: [{ type: 'lsp:cancel', id: 1 }] }],
  ['the end of a watch', { post: { type: 'watchFiles', paths: [] } }],
])('%s does not wait behind a running call', async (_name, cancel) => {
  const s = setup('rpc', 'workbench');
  s.allowed.add('folders.browse').add('files.read');
  const search = hung();
  s.handle.mockImplementationOnce(search.handle);
  await s.deliver(list());
  s.resolve.mockReturnValue([]);
  await s.deliver(cancel);
  expect(s.handle).toHaveBeenCalledTimes(2);
  search.finish();
});
it('guards work that is still running after later messages, and no longer than it runs', async () => {
  for (const finished of [false, true]) {
    const s = setup('rpc', 'workbench');
    s.allowed.add('folders.browse');
    const search = hung();
    s.handle.mockImplementationOnce(search.handle);
    await s.deliver(list());
    await s.deliver({ post: { type: 'visible', ids: ['abc'] } });
    if (finished) {
      search.finish();
      await new Promise(setImmediate);
    }
    s.allowed.delete('folders.browse');
    s.change();
    expect(s.close).toHaveBeenCalledTimes(finished ? 0 : 1);
  }
});
it.each(['held', 'awaited'])(
  'answers a hanging call at its time limit with its work %s, and guards it until it stops',
  async (how) => {
    vi.useFakeTimers();
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const s = setup('rpc', 'workbench');
    s.allowed.add('folders.browse');
    const search = hung();
    s.handle.mockImplementationOnce(how === 'held' ? search.handle : () => search.work);
    const call = list();
    const delivered = s.deliver(call);
    await vi.advanceTimersByTimeAsync(CALL_MS);
    expect(s.send).toHaveBeenCalledExactlyOnceWith(
      JSON.stringify({ id: call.id, ok: false, error: 'timeout' }),
    );
    await delivered;
    expect(s.close).not.toHaveBeenCalled();
    s.allowed.delete('folders.browse');
    s.change();
    expect(s.close).toHaveBeenCalledWith('stale');
  },
);
it('keeps the old guard of a subscription while its replacement is pending', async () => {
  const s = setup('rpc', 'workbench');
  s.allowed.add('files.read');
  await s.deliver({ post: { type: 'watchFiles', paths: ['/a'] } });
  s.resolve.mockReturnValue([]);
  const replacing = hung();
  s.handle.mockImplementationOnce(replacing.handle);
  await s.deliver({ post: { type: 'watchFiles', paths: [] } });
  s.allowed.delete('files.read');
  s.change();
  expect(s.close).toHaveBeenCalledWith('stale');
  replacing.finish();
});
it('limits the guards of all subscriptions and running calls together', async () => {
  const s = setup('rpc', 'workbench');
  s.allowed.add('files.read');
  const sessions = (prefix: string, n: number) =>
    Array.from({ length: n }, (_, i) => ({
      kind: 'session' as const,
      session: `${prefix}${i}`,
      machine,
    }));
  s.resolve.mockReturnValue(sessions('a', 3000));
  await s.deliver({ post: { type: 'watchFiles', paths: ['/a'] } });
  expect(s.close).not.toHaveBeenCalled();
  s.resolve.mockReturnValue(sessions('b', 1097));
  await s.deliver({ post: { type: 'visible', ids: ['abc'] } });
  expect(s.dropped).toHaveBeenCalledExactlyOnceWith('visible');
  expect(s.close).not.toHaveBeenCalled();
  expect(s.handle).toHaveBeenCalledOnce();
});
it("answers a refused agent call by id and still runs the other agents' calls", async () => {
  const s = setup('rpc', 'agent', { ...cert, kind: 'engine' });
  s.allowed.delete('type');
  const refused = run('send_input');
  await s.deliver(refused);
  const reply = agentDown.parse(JSON.parse(s.send.mock.lastCall?.[0] ?? ''));
  expect(reply).toMatchObject({ id: refused.id, ok: false, error: 'no_access' });
  expect(s.close).not.toHaveBeenCalled();
  await s.deliver(run('read_screen'));
  expect(s.handle).toHaveBeenCalledOnce();
});
it('accepts staging 40,000 paths, and text whose commas are only content', async () => {
  const s = setup('rpc', 'workbench');
  s.allowed.add('git.write').add('files.write');
  const paths = Array.from({ length: 40000 }, (_, i) => `src/file-${i}.ts`);
  await s.deliver({
    id: uuid(),
    call: 'gitAction',
    args: [{ root: '/a', op: 'stageAll', paths }],
  });
  await s.deliver({ id: uuid(), call: 'writeFile', args: ['/a', ',{['.repeat(100000)] });
  expect(s.close).not.toHaveBeenCalled();
  expect(s.handle).toHaveBeenCalledTimes(2);
});
it('accepts a large write that expects 64 KiB of text, and a large paste with Control', async () => {
  const s = setup('rpc', 'workbench');
  s.allowed.add('files.write');
  await s.deliver({
    id: uuid(),
    call: 'writeFile',
    args: ['/a', 'a'.repeat(2100000), { expected: 'line\n'.repeat(13108) }],
  });
  await s.deliver({
    id: uuid(),
    call: 'writeFile',
    args: ['/a', 'a'.repeat(2100000), { expected: 'a'.repeat(65500) }],
  });
  const paste = {
    id: uuid(),
    call: 'pasteFiles',
    args: [
      'abc',
      [3000000, 30000, 30000, 30000].map((size, i) => ({
        name: `${i}.png`,
        base64: 'a'.repeat(size),
      })),
    ],
  };
  await s.deliver(paste);
  expect(s.close).not.toHaveBeenCalled();
  expect(s.handle).toHaveBeenCalledTimes(3);
  const viewer = setup('rpc', 'workbench');
  viewer.allowed.delete('type');
  await viewer.deliver(paste);
  expect(viewer.send).toHaveBeenCalledExactlyOnceWith(tooMuch(paste.id));
  expect(viewer.close).not.toHaveBeenCalled();
});
it('a slow change of a subscription does not put back the guards of an earlier one', async () => {
  const s = setup('rpc', 'workbench');
  s.allowed.add('files.read');
  const slow = hung();
  s.handle.mockImplementationOnce(slow.handle);
  await s.deliver({ post: { type: 'watchFiles', paths: ['/a'] } });
  s.resolve.mockReturnValue([]);
  await s.deliver({ post: { type: 'watchFiles', paths: [] } });
  slow.finish();
  await new Promise(setImmediate);
  s.allowed.delete('files.read');
  s.change();
  expect(s.close).not.toHaveBeenCalled();
});
it('closes the channel when held work fails, and refuses work held too late', async () => {
  const s = setup('rpc', 'workbench');
  s.allowed.add('folders.browse');
  await s.deliver(list());
  await new Promise(setImmediate);
  expect(() => s.handle.mock.lastCall?.[3](Promise.resolve())).toThrow();
  s.handle.mockImplementationOnce(async (_frame, _who, _files, hold) =>
    hold(Promise.reject(Error('lost'))),
  );
  await s.deliver(list());
  await vi.waitFor(() => expect(s.close).toHaveBeenCalledWith('invalid'));
});
it('held work that fails before the request returns only closes the channel', async () => {
  const s = setup('rpc', 'workbench');
  s.allowed.add('folders.browse');
  const unhandled = vi.fn();
  process.on('unhandledRejection', unhandled);
  onTestFinished(() => {
    process.off('unhandledRejection', unhandled);
  });
  const rest = hung();
  s.handle.mockImplementationOnce(async (_frame, _who, _files, hold) => {
    hold(Promise.reject(Error('lost')));
    await rest.work;
  });
  const delivered = s.deliver(list());
  await new Promise(setImmediate);
  rest.finish();
  await delivered;
  await vi.waitFor(() => expect(s.close).toHaveBeenCalledWith('invalid'));
  expect(unhandled).not.toHaveBeenCalled();
});
it('a subscription that was refused keeps the guards of the one it was to replace', async () => {
  const s = setup('rpc', 'workbench');
  s.allowed.add('files.read');
  await s.deliver({ post: { type: 'watchFiles', paths: ['/a'] } });
  s.resolve.mockReturnValue([]);
  s.handle.mockImplementationOnce(async (_frame, _who, _files, hold) =>
    hold(Promise.resolve(false)),
  );
  await s.deliver({ post: { type: 'watchFiles', paths: [], extra: 1 } });
  await new Promise(setImmediate);
  s.allowed.delete('files.read');
  s.change();
  expect(s.close).toHaveBeenCalledWith('stale');
});
it('work held after the channel has closed does nothing, also when it fails', async () => {
  const unhandled = vi.fn();
  process.on('unhandledRejection', unhandled);
  onTestFinished(() => {
    process.off('unhandledRejection', unhandled);
  });
  const s = setup('rpc', 'workbench');
  s.allowed.add('folders.browse');
  const rest = hung();
  const late = vi.fn();
  s.handle.mockImplementationOnce(async (_frame, _who, _files, hold) => {
    await rest.work;
    hold(Promise.reject(Error('lost')));
    late();
  });
  const delivered = s.deliver(list());
  s.close();
  rest.finish();
  await delivered;
  await new Promise(setImmediate);
  expect(late).toHaveBeenCalled();
  expect(unhandled).not.toHaveBeenCalled();
});
it('answers each id once, whichever comes first', async () => {
  vi.useFakeTimers();
  onTestFinished(() => {
    vi.useRealTimers();
  });
  const s = setup('rpc', 'workbench');
  s.allowed.add('folders.browse');
  const [quick, slow] = [hung(), hung()];
  s.handle.mockImplementationOnce(quick.handle).mockImplementationOnce(slow.handle);
  const [first, second] = [list(), list()];
  await s.deliver(first);
  await s.deliver(first);
  expect(s.handle).toHaveBeenCalledOnce();
  await s.deliver(second);
  await s.reply({ id: first.id, ok: true, value: 1 });
  await s.reply({ id: first.id, ok: true, value: 2 });
  quick.finish();
  // A finished call isn't told that it took too long.
  await vi.advanceTimersByTimeAsync(CALL_MS);
  await s.reply({ id: second.id, ok: true, value: 3 });
  await s.reply({ message: { type: 'error', message: 'x' } });
  slow.finish();
  expect(s.send.mock.calls.map(([body]) => JSON.parse(body))).toEqual([
    { id: first.id, ok: true, value: 1 },
    { id: second.id, ok: false, error: 'timeout' },
    { message: { type: 'error', message: 'x' } },
  ]);
});
it('a call that finishes without an answer is not told later that it took too long', async () => {
  vi.useFakeTimers();
  onTestFinished(() => {
    vi.useRealTimers();
  });
  const s = setup('rpc', 'workbench');
  s.allowed.add('folders.browse');
  await s.deliver(list());
  await vi.advanceTimersByTimeAsync(0);
  expect(vi.getTimerCount()).toBe(0);
  await vi.advanceTimersByTimeAsync(CALL_MS);
  expect(s.send).not.toHaveBeenCalled();
});
const agents = () => {
  const s = setup('rpc', 'agent', { ...cert, kind: 'engine' });
  const replies = () => s.send.mock.calls.map(([body]) => agentDown.parse(JSON.parse(body)));
  return { ...s, replies };
};
it("losing access to one agent's running call answers only that call, and drops its later answer", async () => {
  const s = agents();
  const [typing, reading] = [hung(), hung()];
  s.handle.mockImplementationOnce(typing.handle).mockImplementationOnce(reading.handle);
  const [typed, read] = [run('send_input'), run('read_screen')];
  await s.deliver(typed);
  await s.deliver(read);
  s.allowed.delete('type');
  s.change();
  s.change();
  await s.reply({ id: typed.id, ok: true, value: null });
  await s.reply({ id: read.id, ok: true, value: 'screen' });
  await s.reply({ ok: true, value: 'an answer to nobody' });
  expect(s.replies()).toMatchObject([
    { id: typed.id, ok: false, error: 'no_access' },
    { id: read.id, ok: true },
  ]);
  expect(s.close).not.toHaveBeenCalled();
  typing.finish();
  reading.finish();
});
it("a call that fails, is malformed, too large or meant for another machine never ends the other agents' channel", async () => {
  const s = agents();
  s.allowed.add('message');
  const other = hung();
  s.handle.mockImplementationOnce(other.handle);
  await s.deliver(run('read_screen'));
  s.handle.mockRejectedValueOnce(Error('/home/owner/secret'));
  await s.deliver(run('read_screen'));
  s.handle.mockImplementationOnce(async (_frame, _who, _files, hold) =>
    hold(Promise.reject(Error('/home/owner/secret'))),
  );
  await s.deliver(run('read_screen'));
  await new Promise(setImmediate);
  await s.deliver({ ...run('read_screen'), task: 'secret' });
  const message = (to: string, text: string) => ({
    ...run(''),
    body: { tool: 'send_message', to: { machine: to, session: 'secret' }, text },
  });
  await s.deliver(message(randomUUID(), 'hi'));
  await s.deliver(message(machine, 'a'.repeat(3 * 1024 * 1024)));
  s.allowed.delete('message');
  await s.deliver(message(machine, 'secret'));
  const errors = s.replies().map((r) => ('error' in r ? r.error : 'ok'));
  expect(errors).toEqual(['invalid', 'invalid', 'invalid', 'no_access', 'limit', 'no_access']);
  expect(JSON.stringify(s.replies())).not.toContain('secret');
  expect(s.close).not.toHaveBeenCalled();
  other.finish();
});
it('tells an agent that a slow call may still finish', async () => {
  vi.useFakeTimers();
  onTestFinished(() => {
    vi.useRealTimers();
  });
  const s = agents();
  const slow = hung();
  s.handle.mockImplementationOnce(slow.handle);
  await s.deliver(run('read_screen'));
  await vi.advanceTimersByTimeAsync(CALL_MS);
  expect(s.replies()).toMatchObject([
    { error: 'timeout', message: expect.stringContaining('may still finish') },
  ]);
  slow.finish();
});
it('counts running calls against the limit, with guards and without', async () => {
  const s = setup('rpc', 'workbench');
  s.allowed.add('folders.browse').add('files.read');
  s.handle.mockImplementation(async (_frame, _who, _files, hold) => hold(new Promise(() => {})));
  const sessions = (n: number) =>
    Array.from({ length: n }, (_, i) => ({ kind: 'session' as const, session: `s${i}`, machine }));
  s.resolve.mockReturnValue(sessions(4094));
  await s.deliver({ post: { type: 'readFile', path: '/a' } });
  s.resolve.mockReturnValue([]);
  // It names nothing, so it has no guard.
  const cancel = () => ({ id: uuid(), call: 'lsp:cancel', args: [{ type: 'lsp:cancel', id: 1 }] });
  await s.deliver(cancel());
  await s.deliver(cancel());
  s.resolve.mockReturnValue(sessions(1));
  expect(s.close).not.toHaveBeenCalled();
  await s.deliver({ post: { type: 'readFile', path: '/b' } });
  expect(s.dropped).toHaveBeenCalledExactlyOnceWith('readFile');
  expect(s.close).not.toHaveBeenCalled();
});
it('on other channels the next message waits for held work, and for work that work holds', async () => {
  const s = setup('events', randomUUID());
  const [first, second] = [hung(), hung()];
  s.handle.mockImplementationOnce(async (_frame, _who, _files, hold) =>
    hold(first.work.then(() => hold(second.work))),
  );
  const settled = vi.fn();
  const delivered = Promise.resolve(s.deliver({ cancel: true })).then(settled);
  first.finish();
  await new Promise(setImmediate);
  expect(settled).not.toHaveBeenCalled();
  second.finish();
  await delivered;
  expect(settled).toHaveBeenCalled();
});
it('lets other work go first between reading a large message and checking it', async () => {
  for (const [size, first] of [
    [100, 'handled'],
    [300_000, 'other work'],
  ] as const) {
    const s = setup('rpc', 'workbench');
    s.allowed.add('files.read');
    const order: string[] = [];
    s.handle.mockImplementation(async () => void order.push('handled'));
    setImmediate(() => order.push('other work'));
    const sent = s.deliver({ post: { type: 'watchFiles', paths: ['x'.repeat(size)] } });
    await sent;
    await new Promise((resolve) => setImmediate(resolve));
    expect(order[0]).toBe(first);
    expect(order).toHaveLength(2);
  }
});
it('does nothing with a large message whose channel closed meanwhile', async () => {
  const s = setup('rpc', 'workbench');
  s.allowed.add('files.read');
  const sent = s.deliver({ post: { type: 'watchFiles', paths: ['x'.repeat(300_000)] } });
  s.close('no_access');
  await sent;
  expect(s.resolve).not.toHaveBeenCalled();
  expect(s.handle).not.toHaveBeenCalled();
});
it('a post that needs more than the person has is dropped, and the channel goes on', async () => {
  const s = setup('rpc', 'workbench');
  s.allowed.delete('type');
  s.allowed.add('files.read');
  const facts = { post: { type: 'term:facts', sessionId: 'abc', facts: {} } };
  await s.deliver(facts);
  await s.deliver(facts);
  // Not a message for another device at all.
  await s.deliver({ post: { type: 'ready' } });
  s.resolve.mockReturnValueOnce(null);
  await s.deliver({ post: { type: 'visible', ids: ['theirs'] } });
  expect(s.handle).not.toHaveBeenCalled();
  expect(s.close).not.toHaveBeenCalled();
  // By its type only, and once: a terminal sends its facts all the time.
  expect(s.dropped.mock.calls).toEqual([['term:facts'], ['ready'], ['visible']]);
  const id = randomUUID();
  s.handle.mockImplementationOnce(async () => {
    await s.reply({ id, ok: true, value: 'text' });
  });
  await s.deliver({ id, call: 'lsp:statusSnapshot', args: [] });
  // Nobody asked for the facts or for what is visible.
  expect(s.send.mock.calls).toEqual([
    [words('This could not be done from another device.')],
    [JSON.stringify({ id, ok: true, value: 'text' })],
  ]);
  await s.deliver({ post: { type: 'no such message' } });
  expect(s.close).toHaveBeenCalledExactlyOnceWith('invalid');
});
it('a person hears that what they asked for was refused, and never whether it exists', async () => {
  const s = setup('rpc', 'workbench');
  s.allowed.add('files.read');
  const refused = async (post: object) => {
    s.send.mockClear();
    await s.deliver({ post });
    return s.send.mock.calls.map(([text]) => text);
  };
  s.resolve.mockReturnValue([{ kind: 'session', session: 'theirs', machine }]);
  s.allowed.delete('files.read');
  const file = [words('This could not be opened from another device.')];
  expect(await refused({ type: 'readFile', path: '/there' })).toEqual(file);
  s.resolve.mockReturnValue(null);
  expect(await refused({ type: 'readFile', path: '/not/there' })).toEqual(file);
  expect(await refused({ type: 'readFile', path: '/there', auto: true })).toEqual([]);
  expect(await refused({ type: 'visible', ids: ['theirs'] })).toEqual([]);
  s.resolve.mockReturnValue([{ kind: 'session', session: 'theirs', machine }]);
  const stop = [words('The agent could not be stopped from another device.')];
  expect(await refused({ type: 'kill', id: 'theirs' })).toEqual(stop);
  // Who waits for the answer to this very request gets it there.
  for (const type of ['kill', 'rename']) {
    const [text] = await refused({ type, id: 'theirs', name: 'x', requestId: 3 });
    expect(JSON.parse(text).message).toMatchObject({
      type: 'session:opResult',
      requestId: 3,
      ok: false,
      message: expect.stringMatching(/could not be/),
    });
  }
  // Each time, though it is logged once.
  expect(await refused({ type: 'kill', id: 'theirs' })).toEqual(stop);
  expect(s.dropped.mock.calls).toEqual([['readFile'], ['visible'], ['kill'], ['rename']]);
  expect(s.close).not.toHaveBeenCalled();
});
it('says once that typing is refused, and again after it was allowed or in another session', async () => {
  const s = setup('rpc', 'workbench');
  s.allowed.add('files.read');
  const type = async (sessionId: string) => {
    s.send.mockClear();
    s.resolve.mockReturnValue([{ kind: 'session', session: sessionId, machine }]);
    await s.deliver({ post: { type: 'term:input', sessionId, data: 'x' } });
    return s.send.mock.calls.length;
  };
  s.allowed.delete('type');
  const told = [await type('a'), await type('a'), await type('b'), await type('b')];
  expect(told).toEqual([1, 0, 1, 0]);
  s.allowed.add('type');
  expect(await type('b')).toBe(0);
  expect(s.handle).toHaveBeenCalledOnce();
  s.allowed.delete('type');
  expect([await type('b'), await type('b')]).toEqual([1, 0]);
});
it('closes the workbench at once when the person can reach nothing here any more', async () => {
  const quiet = setup('rpc', 'workbench');
  quiet.allowed.clear();
  quiet.change();
  expect(quiet.close).toHaveBeenCalledExactlyOnceWith('no_access');
  const late = setup('rpc', 'workbench');
  late.allowed.clear();
  await late.deliver({ post: { type: 'term:facts', sessionId: 'abc', facts: {} } });
  expect(late.close).toHaveBeenCalledExactlyOnceWith('no_access');
  expect(late.dropped).not.toHaveBeenCalled();
});
it('losing part of what is watched ends the channel without saying that the machine is gone', async () => {
  const s = setup('rpc', 'workbench');
  s.allowed.add('files.read');
  await s.deliver({ post: { type: 'watchFiles', paths: ['/work/a'] } });
  s.allowed.delete('files.read');
  s.change();
  // The client takes `no_access` for the whole machine, and connects again after `stale`.
  expect(s.close).toHaveBeenCalledExactlyOnceWith('stale');
});
it('a file of an open page that is not theirs is answered as missing, and the page stays', async () => {
  const s = setup('preview', 'x'.repeat(18));
  s.allowed.add('files.read');
  await s.deliver({ id: randomUUID(), path: '/index.html' });
  s.resolve.mockReturnValueOnce(null);
  const id = randomUUID();
  await s.deliver({ id, path: '/secret' });
  expect(s.send).toHaveBeenCalledExactlyOnceWith(JSON.stringify({ id, error: 'not_found' }));
  expect(s.close).not.toHaveBeenCalled();
  await s.deliver({ id: randomUUID(), path: '/style.css' });
  expect(s.handle).toHaveBeenCalledTimes(2);
  const other = setup('preview', 'x'.repeat(18));
  await other.deliver({ id, path: '/index.html' });
  expect(other.close).toHaveBeenCalledExactlyOnceWith('no_access');
});
const turnOff = () => ({
  id: randomUUID(),
  call: 'machine.change',
  args: [{ set: 'remoteAccess', to: false }],
});
it('answers whoever turned remote access off, and only that, before the channel closes', async () => {
  const s = setup('rpc', 'workbench');
  s.allowed.add('machine.settings');
  s.allowed.add('files.read');
  const other = randomUUID();
  s.handle.mockImplementationOnce(async (_frame, _who, _files, hold) =>
    hold(new Promise(() => {})),
  );
  await s.deliver({ id: other, call: 'lsp:statusSnapshot', args: [] });
  let handled = () => {};
  s.send.mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        handled = resolve;
      }),
  );
  const change = turnOff();
  s.handle.mockImplementationOnce(async (_frame, _who, _files, hold) => {
    hold(new Promise(() => {}));
    s.off();
  });
  await s.deliver(change);
  expect(s.close).not.toHaveBeenCalled();
  expect(s.dispose).toHaveBeenCalledExactlyOnceWith('remote_off');
  expect(s.watchers.size).toBe(0);
  await s.deliver({ id: randomUUID(), call: 'lsp:statusSnapshot', args: [] });
  await s.deliver({ post: { type: 'visible', ids: ['abc'] } });
  await s.reply({ id: other, ok: true, value: 'text' });
  await s.reply({ message: { type: 'sessions' } });
  expect(s.handle).toHaveBeenCalledTimes(2);
  expect(s.send).not.toHaveBeenCalled();
  const answer = { id: change.id, ok: true, value: { ok: true } };
  void s.reply(answer);
  void s.reply(answer);
  await new Promise((resolve) => setImmediate(resolve));
  expect(s.send).toHaveBeenCalledExactlyOnceWith(JSON.stringify(answer));
  // Closing now would throw away an answer that is still under way.
  expect(s.close).not.toHaveBeenCalled();
  handled();
  await vi.waitFor(() => expect(s.close).toHaveBeenCalledExactlyOnceWith('remote_off'));
  expect(s.dispose).toHaveBeenCalledOnce();
});
it('closes without the answer when that takes too long, and at once for everyone else', async () => {
  vi.useFakeTimers();
  onTestFinished(() => {
    vi.useRealTimers();
  });
  const s = setup('rpc', 'workbench');
  s.allowed.add('machine.settings');
  s.handle.mockImplementationOnce(async (_frame, _who, _files, hold) => {
    hold(new Promise(() => {}));
    s.off();
  });
  await s.deliver(turnOff());
  await vi.advanceTimersByTimeAsync(4999);
  expect(s.close).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(s.close).toHaveBeenCalledExactlyOnceWith('remote_off');
  for (const change of [
    { ...turnOff(), args: [{ set: 'name', to: 'Office' }] },
    { ...turnOff(), call: 'machine.settings', args: [] },
  ]) {
    const next = setup('rpc', 'workbench');
    next.allowed.add('machine.settings');
    next.handle.mockImplementationOnce(async (_frame, _who, _files, hold) =>
      hold(new Promise(() => {})),
    );
    await next.deliver(change);
    next.off();
    expect(next.close).toHaveBeenCalledExactlyOnceWith('remote_off');
  }
});

it('answers a 3 MiB call by id and handles the next call on the same workbench', async () => {
  const s = setup('rpc', 'workbench');
  s.allowed.add('folders.browse');
  const client = createChannels({
    first: true,
    accept: vi.fn(),
    post: (f) => queueMicrotask(() => engine.receive(f)),
  });
  const engine = createChannels({
    first: false,
    acceptFrom: 'client',
    accept: s.accept,
    post: (f) => queueMicrotask(() => client.receive(f)),
  });
  const lane = client.open('rpc', 'workbench');
  const replies: string[] = [];
  lane.onMessage((body) => {
    replies.push(body);
  });
  const id = randomUUID();
  await lane.send(
    JSON.stringify({
      id,
      call: 'folders.list',
      args: [{ path: 'x'.repeat(3 * 1024 * 1024), hidden: false }],
    }),
  );
  expect(replies).toEqual([tooMuch(id)]);
  expect(s.handle).not.toHaveBeenCalled();
  await lane.send(
    JSON.stringify({
      id: randomUUID(),
      call: 'folders.list',
      args: [{ path: null, hidden: false }],
    }),
  );
  expect(s.handle).toHaveBeenCalledOnce();
  client.lost();
  engine.lost();
});

it('audits authenticated access refusals across terminal, workbench and agent channels', async () => {
  const auditPath = join(testTempDir('signed-in-refusals'), 'audit.jsonl');
  let tick = 1;
  const owner = randomUUID();
  const sink = openAuditLog(auditPath, { now: () => tick, onError: vi.fn() });
  const audit = createRefusedAudit(
    sink,
    owner,
    (_who, target) => target.kind === 'session' && target.session === 'abc',
    () => tick,
  );
  const terminal = setup('terminal', 'abc', cert, audit);
  await terminal.deliver({ t: 'attach', cols: 80, rows: 24 });
  terminal.allowed.delete('type');
  await terminal.deliver({ t: 'input', data: 'private-terminal-content' });

  const files = setup('rpc', 'workbench', cert, audit);
  files.resolve.mockReturnValue([{ kind: 'session', session: 'hidden', machine }]);
  const write = () =>
    files.deliver({
      id: randomUUID(),
      call: 'writeFile',
      args: ['/private-file-path', 'private-file-content'],
    });
  await write();
  await write();

  const agent = setup('rpc', 'agent', { ...cert, kind: 'engine' }, audit);
  await agent.deliver({
    ...run(''),
    body: {
      tool: 'send_message',
      to: { machine, session: 'hidden' },
      text: 'private-message-content',
    },
  });

  tick += 60_000;
  await write();
  createRefusedAudit(sink, person, () => true)(
    { via: 'client', device, person },
    'type',
    'no_access',
  );

  const raw = readFileSync(auditPath, 'utf8');
  const rows: unknown[] = raw
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));
  expect(rows).toEqual([
    {
      v: 1,
      at: new Date(1).toISOString(),
      kind: 'network.refused',
      peer: device,
      principal: person,
      target: 'abc',
      detail: { action: 'type', reason: 'no_access', targetKind: 'session' },
    },
    {
      v: 1,
      at: new Date(1).toISOString(),
      kind: 'network.refused',
      peer: device,
      principal: person,
      detail: { action: 'files.write', reason: 'no_access', targetKind: 'session' },
    },
    {
      v: 1,
      at: new Date(1).toISOString(),
      kind: 'network.refused',
      peer: device,
      principal: person,
      detail: {
        action: 'message',
        reason: 'no_access',
        targetKind: 'session',
        agentSession: run('').from.session,
      },
    },
    {
      v: 1,
      at: new Date(tick).toISOString(),
      kind: 'network.refused',
      peer: device,
      principal: person,
      detail: { action: 'files.write', reason: 'no_access', targetKind: 'session', suppressed: 1 },
    },
  ]);
  expect(raw).not.toMatch(/private-|hidden/);
});

it('audits a terminal write without control and a policy denial in an agent reply', async () => {
  const record = vi.fn();
  const make = (clock: () => number) => createRefusedAudit({ record }, 'owner', () => true, clock);
  const terminal = setup(
    'terminal',
    'abc',
    cert,
    make(() => 0),
  );
  await terminal.deliver({ t: 'attach', cols: 80, rows: 24 });
  terminal.handle.mockResolvedValueOnce('controlled_by_other');
  await terminal.deliver({ t: 'input', data: 'never logged' });
  expect(record).toHaveBeenCalledWith(
    expect.objectContaining({
      detail: { action: 'type', reason: 'controlled_by_other', targetKind: 'session' },
    }),
  );

  const agent = setup(
    'rpc',
    'agent',
    { ...cert, kind: 'engine' },
    make(() => 0),
  );
  const request = run('read_screen');
  agent.handle.mockImplementationOnce(async () => {
    await agent.reply({
      id: request.id,
      ok: true,
      value: {
        ok: false,
        error: { code: 'tool_disabled', message: 'private policy name' },
      },
    });
  });
  await agent.deliver(request);
  expect(record).toHaveBeenCalledWith(
    expect.objectContaining({
      principal: person,
      detail: {
        action: 'view',
        reason: 'tool_disabled',
        targetKind: 'session',
        agentSession: request.from.session,
      },
    }),
  );
  expect(JSON.stringify(record.mock.calls)).not.toContain('private policy name');
});

it('does not change a workbench refusal when the audit sink throws', async () => {
  const audit = createRefusedAudit(
    {
      record() {
        throw Error('fixture disk failure');
      },
    },
    'owner',
    () => false,
  );
  const t = setup('rpc', 'workbench', cert, audit);
  const id = randomUUID();
  await t.deliver({ id, call: 'writeFile', args: ['/x', 'secret'] });
  expect(t.send).toHaveBeenCalledWith(JSON.stringify({ id, ok: false, error: 'no_access' }));
});
