import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createConnection, createServer, type Socket } from 'node:net';
import { createInterface } from 'node:readline';
import type { Principal } from '@conduit/protocol/network/access';
import { type Channels, createChannels } from '@conduit/protocol/network/channel';
import { expect, it, onTestFinished, vi } from 'vitest';
import { createSizeArbiter } from '../../runtime/size-owner';
import { createDesk } from './desk';
import { createTerminalService } from './terminal';

const owner = randomUUID(),
  machine = randomUUID();
const ownerView: Principal = { via: 'client', person: owner, device: randomUUID() };
type Port = Parameters<typeof createTerminalService>[0];
function setup() {
  const activity = vi.fn();
  const canType = vi.fn(() => true);
  const streams: Parameters<Port['observe']>[1][] = [];
  const observe = vi.fn<Port['observe']>(async (_, events) => {
    streams.push(events);
    return { firstPaint: 'ready', size: { cols: 80, rows: 24 }, close };
  });
  const ended = vi.fn<Port['ended']>(async () => null);
  const apply = vi.fn();
  const input = vi.fn(() => true);
  const submit = vi.fn<NonNullable<Port['submit']>>(async () => 'sent');
  const close = vi.fn();
  const sizeOwner = createSizeArbiter({
    enrolled: true,
    announce: vi.fn(),
    apply,
    currentSize: () => ({ cols: 80, rows: 24 }),
    now: Date.now,
    after: (fn, ms) => {
      const t = setTimeout(fn, ms);
      return () => clearTimeout(t);
    },
  });
  const desk = createDesk();
  const here = vi.fn<Port['here']>();
  const service = createTerminalService({
    desk,
    here,
    machine,
    owner,
    sizeOwner,
    input,
    submit,
    canType,
    activity,
    observe,
    ended,
  });
  const connect = async (who: Principal) => {
    const send = vi.fn(async (_body: string) => {});
    const disconnect = vi.fn();
    const view = service.open({ name: 'abc', send, close: disconnect }, who);
    await view.handle({ kind: 'terminal', body: { t: 'attach', cols: 93, rows: 33 } }, who);
    return { view, send, disconnect };
  };
  const show = (...ids: string[]) => service.deskChanged(desk.show(new Set(ids)));
  const type = () => {
    const mine = service.typedHere('abc');
    if (mine) desk.typed('abc');
    return mine;
  };
  return {
    observe,
    ended,
    streams,
    canType,
    activity,
    connect,
    input,
    submit,
    apply,
    service,
    close,
    here,
    show,
    type,
    sizeOwner,
  };
}
it('refuses watcher input and resize, then follows the controller size', async () => {
  const { connect, input, apply, service } = setup();
  const guest: Principal = { via: 'client', person: randomUUID(), device: randomUUID() };
  const a = await connect(ownerView),
    b = await connect(guest);
  const type = { kind: 'terminal', body: { t: 'input', data: 'x' } } as const;
  expect(service.mayPaste('abc', guest)).toBe(false);
  await b.view.handle(type, guest);
  await b.view.handle({ kind: 'terminal', body: { t: 'resize', cols: 110, rows: 40 } }, guest);
  expect(input).not.toHaveBeenCalled();
  expect(apply).not.toHaveBeenCalledWith('abc', { cols: 110, rows: 40 });
  await b.view.handle({ kind: 'terminal', body: { t: 'ask' } }, guest);
  await a.view.handle(
    { kind: 'terminal', body: { t: 'answer', person: guest.person, allow: true } },
    ownerView,
  );
  expect(service.mayPaste('abc', guest)).toBe(true);
  await b.view.handle(type, guest);
  expect(input).toHaveBeenCalledOnce();
  expect(apply).toHaveBeenCalledWith('abc', { cols: 110, rows: 40 });
  service.close();
});
it('unsent keys are not replayed after reconnect', async () => {
  const { connect, input, service, close } = setup();
  const old = await connect(ownerView);
  old.view.dispose('machine_offline');
  await connect(ownerView);
  await old.view.handle({ kind: 'terminal', body: { t: 'input', data: 'lost' } }, ownerView);
  expect(input).not.toHaveBeenCalled();
  expect(close).toHaveBeenCalledOnce();
  service.close();
  expect(close).toHaveBeenCalledTimes(2);
});
it('moves 20 MiB through a loopback channel at 5 MiB/s', async ({ onTestFinished }) => {
  const server = createServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  onTestFinished(() => {
    server.close();
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw Error('no loopback port');
  const accepted = once(server, 'connection');
  const local = createConnection({ host: '127.0.0.1', port: address.port });
  onTestFinished(() => {
    local.destroy();
  });
  const [remote] = await accepted;
  onTestFinished(() => {
    remote.destroy();
  });
  local.setNoDelay();
  remote.setNoDelay();
  let received = 0;
  let progress = () => {};
  const sender = createChannels({
    first: true,
    accept: () => {
      throw Error('unexpected');
    },
    post: (frame) => local.write(`${JSON.stringify(frame)}\n`),
  });
  const receiver = createChannels({
    first: false,
    post: (frame) => remote.write(`${JSON.stringify(frame)}\n`),
    accept: (ch) =>
      ch.onMessage((text) => {
        const msg = JSON.parse(text);
        if (msg.t === 'output') {
          received += msg.data.length;
          progress();
        }
      }),
  });
  function listen(socket: Socket, channel: Channels) {
    const lines = createInterface({ input: socket });
    lines.on('line', (line) => channel.receive(JSON.parse(line)));
    socket.on('close', () => channel.lost());
  }
  listen(local, sender);
  listen(remote, receiver);
  const ch = sender.open('terminal', 'abc');
  const { service, streams } = setup();
  onTestFinished(() => service.close());
  const view = service.open(ch, ownerView);
  await view.handle({ kind: 'terminal', body: { t: 'attach', cols: 80, rows: 24 } }, ownerView);
  const chunk = 'x'.repeat(4096);
  const start = performance.now();
  for (let i = 1; i <= 40; i++) {
    const delivered = new Promise<void>((resolve) => {
      progress = () => {
        if (received >= i * 524288) resolve();
      };
    });
    for (let j = 0; j < 128; j++) streams[0].data(chunk);
    await delivered;
  }
  const elapsed = performance.now() - start;
  expect(received).toBe(20 * 1024 * 1024);
  expect(elapsed).toBeLessThanOrEqual(4000);
  ch.close();
});
const guest: Principal = { via: 'client', person: randomUUID(), device: randomUUID() };
it('restrict releases control and grace cannot restore a downgraded viewer', async ({
  onTestFinished,
}) => {
  const { service, connect, canType } = setup();
  onTestFinished(() => service.close());
  const ownerClient = await connect(ownerView);
  const a = await connect(guest);
  await a.view.handle({ kind: 'terminal', body: { t: 'ask' } }, guest);
  await ownerClient.view.handle(
    { kind: 'terminal', body: { t: 'answer', person: guest.person, allow: true } },
    ownerView,
  );
  expect(service.controller('abc')).toBe(guest.person);
  a.view.dispose('machine_offline');
  canType.mockReturnValue(false);
  const b = await connect({ ...guest });
  expect(service.controller('abc')).toBeNull();
  expect(b.send.mock.calls.map(([s]) => JSON.parse(s))).not.toContainEqual(
    expect.objectContaining({ you: true }),
  );
  canType.mockReturnValue(true);
  await ownerClient.view.handle({ kind: 'terminal', body: { t: 'take' } }, ownerView);
  expect(service.controller('abc')).toBe(owner);
  canType.mockReturnValue(false);
  ownerClient.view.restrict();
  expect(service.controller('abc')).toBeNull();
});
it('keeps one room while the last viewer leaves during an attach', async ({ onTestFinished }) => {
  const { service, connect, observe } = setup();
  onTestFinished(() => service.close());
  const first = await connect(guest);
  let resume = () => {};
  observe.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        resume = () => resolve({ firstPaint: '', size: { cols: 80, rows: 24 }, close: vi.fn() });
      }),
  );
  const joining = connect(ownerView);
  first.view.dispose(null);
  resume();
  const a = await joining;
  const b = await connect({ ...guest });
  await b.view.handle({ kind: 'terminal', body: { t: 'ask' } }, guest);
  expect(a.send.mock.calls.some(([s]) => JSON.parse(s).t === 'asked')).toBe(true);
});
it('merges output across eight sends and repaints on overflow instead of disconnecting', async ({
  onTestFinished,
}) => {
  const { service, connect, streams, observe } = setup();
  onTestFinished(() => service.close());
  const { send, disconnect } = await connect(ownerView);
  const release: (() => void)[] = [];
  send.mockClear().mockImplementation(() => new Promise<void>((resolve) => release.push(resolve)));
  for (let i = 0; i < 128; i++) streams[0].data('x'.repeat(4096));
  await Promise.resolve();
  expect(send).toHaveBeenCalledTimes(8);
  expect(JSON.parse(send.mock.calls[0][0]).data.length).toBe(65536);
  for (let i = 0; i < 1024; i++) streams[0].data('y'.repeat(4096));
  expect(disconnect).not.toHaveBeenCalled();
  send.mockImplementation(async () => {});
  for (const done of release) done();
  await vi.waitFor(() => expect(observe).toHaveBeenCalledTimes(2));
  expect(send.mock.calls.map(([s]) => JSON.parse(s).t)).toEqual([
    ...Array(8).fill('output'),
    'snapshot',
    'control',
  ]);
});
it('same-person moves neither spam activity nor flood a stalled watcher', async ({
  onTestFinished,
}) => {
  const { service, connect, activity } = setup();
  onTestFinished(() => service.close());
  const one = await connect(ownerView),
    other = { ...ownerView, device: randomUUID() },
    two = await connect(other);
  const watcher = await connect(guest);
  watcher.send.mockClear().mockImplementation(() => new Promise<void>(() => {}));
  for (let i = 0; i < 600; i++) {
    await two.view.handle({ kind: 'terminal', body: { t: 'take' } }, other);
    await one.view.handle({ kind: 'terminal', body: { t: 'take' } }, ownerView);
  }
  expect(activity).toHaveBeenCalledOnce();
  expect(watcher.disconnect).not.toHaveBeenCalled();
  expect(watcher.send.mock.calls.length).toBeLessThanOrEqual(1);
});
it('restores a pending request to the owner after a repaint', async ({ onTestFinished }) => {
  const { service, connect, streams } = setup();
  onTestFinished(() => service.close());
  const { send } = await connect(ownerView);
  const g = await connect(guest);
  await g.view.handle({ kind: 'terminal', body: { t: 'ask' } }, guest);
  await Promise.resolve();
  send.mockClear();
  streams[0].data('x'.repeat(1024 * 1024 + 1));
  await vi.waitFor(() =>
    expect(send.mock.calls.map(([s]) => JSON.parse(s).t)).toEqual(['snapshot', 'control', 'asked']),
  );
});

it('a repaint while the first screen is still coming paints again and closes nothing', async () => {
  vi.useFakeTimers();
  onTestFinished(() => void vi.useRealTimers());
  const { connect, observe, streams, service } = setup();
  const gap: Port['observe'] = async (_, events) => {
    events.gap();
    return null;
  };
  observe.mockImplementationOnce(gap).mockImplementationOnce(gap).mockImplementationOnce(gap);
  const connecting = connect(ownerView);
  await vi.advanceTimersByTimeAsync(0);
  // Again at once, and then more slowly: a screen that is always too large must not keep the engine busy.
  expect(observe).toHaveBeenCalledTimes(2);
  await vi.advanceTimersByTimeAsync(10_000);
  const { send, disconnect } = await connecting;
  expect(observe).toHaveBeenCalledTimes(4);
  expect(send.mock.calls.map(([text]) => JSON.parse(text).t)[0]).toBe('snapshot');
  expect(disconnect).not.toHaveBeenCalled();
  // The same later on, for a client that is watching.
  observe.mockImplementationOnce(gap);
  streams[0].gap();
  await vi.advanceTimersByTimeAsync(10_000);
  expect(observe).toHaveBeenCalledTimes(6);
  streams[1].data('after');
  await vi.advanceTimersByTimeAsync(0);
  expect(JSON.parse(send.mock.lastCall?.[0] ?? '')).toEqual({ t: 'output', data: 'after' });
  expect(disconnect).not.toHaveBeenCalled();
  service.close();
});
it('shows what an exited program printed, and that it ended, instead of losing the agent', async () => {
  const { connect, observe, ended, service } = setup();
  observe.mockResolvedValue(null);
  ended.mockResolvedValue({ screen: 'one line', size: { cols: 100, rows: 30 }, code: 3 });
  const { send, disconnect } = await connect(ownerView);
  expect(send.mock.calls.map(([text]) => JSON.parse(text))).toEqual([
    { t: 'snapshot', data: 'one line', cols: 100, rows: 30 },
    { t: 'ended', code: 3 },
  ]);
  expect(disconnect).not.toHaveBeenCalled();
  service.close();
});
it('stops painting again once the session has ended or the client is gone', async () => {
  vi.useFakeTimers();
  onTestFinished(() => void vi.useRealTimers());
  const { observe, service } = setup();
  const gap: Port['observe'] = async (_, events) => {
    events.gap();
    return null;
  };
  const attach = { kind: 'terminal', body: { t: 'attach', cols: 80, rows: 24 } } as const;
  const open = () => {
    const close = vi.fn();
    const view = service.open({ name: 'abc', send: vi.fn(async () => {}), close }, ownerView);
    return { view, close, done: view.handle(attach, ownerView) };
  };
  observe.mockImplementationOnce(gap).mockResolvedValueOnce(null);
  const ended = open();
  await ended.done;
  expect(ended.close).toHaveBeenCalledExactlyOnceWith('session_ended');
  observe.mockClear();
  observe.mockImplementation(gap);
  const left = open();
  await vi.advanceTimersByTimeAsync(0);
  left.view.dispose('machine_offline');
  await left.done;
  await vi.advanceTimersByTimeAsync(60_000);
  expect(observe).toHaveBeenCalledTimes(2);
  expect(left.close).not.toHaveBeenCalled();
  service.close();
});

const TAKE = { kind: 'terminal', body: { t: 'take' } } as const;
const KEY = { kind: 'terminal', body: { t: 'input', data: 'x' } } as const;
const newGuest = (): Principal => ({
  via: 'client',
  person: randomUUID(),
  device: randomUUID(),
});
const said = (send: { mock: { calls: string[][] } }) =>
  send.mock.calls.map(([body]) => JSON.parse(body)).filter((m) => m.t !== 'snapshot');

it('a guest takes control at once, unless somebody typed at this computer', async () => {
  const { connect, input, service, here, show, type } = setup();
  show('abc');
  const first = newGuest();
  const a = await connect(first);
  await a.view.handle(TAKE, first);
  await a.view.handle(KEY, first);
  expect(input).toHaveBeenCalledOnce();
  expect(here).toHaveBeenLastCalledWith('abc', { t: 'control', person: first.person, you: false });
  expect(type()).toBe(false);

  service.commandHere('abc', { t: 'take' });
  expect(here).toHaveBeenLastCalledWith('abc', { t: 'control', person: owner, you: true });
  expect(type()).toBe(true);
  await a.view.handle(KEY, first);
  expect(input).toHaveBeenCalledOnce();

  await vi.waitFor(() =>
    expect(said(a.send).at(-1)).toEqual({ t: 'refused', error: 'controlled_by_other' }),
  );
  a.send.mockClear();

  await a.view.handle(TAKE, first);
  expect(here).toHaveBeenLastCalledWith('abc', {
    t: 'asked',
    person: first.person,
    until: expect.any(Number),
  });
  service.commandHere('abc', { t: 'answer', person: first.person, allow: false });
  await vi.waitFor(() =>
    expect(said(a.send).at(-1)).toEqual({ t: 'refused', error: 'controlled_by_other' }),
  );
  expect(here).toHaveBeenLastCalledWith('abc', { t: 'asked', person: first.person, until: 0 });
  service.close();
});
it('keys pressed here before anybody connected count too', async () => {
  vi.useFakeTimers();
  onTestFinished(() => {
    vi.useRealTimers();
  });
  const { connect, input, service, show, type, here } = setup();
  show('abc');
  expect(type()).toBe(true);
  const guest = newGuest();
  const a = await connect(guest);
  await a.view.handle(TAKE, guest);
  await a.view.handle(KEY, guest);
  expect(input).not.toHaveBeenCalled();
  expect(service.controller('abc')).toBe(owner);
  show();
  expect(service.controller('abc')).toBeNull();
  await a.view.handle(KEY, guest);
  expect(input).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(29_999);
  expect(here).not.toHaveBeenCalledWith('abc', { t: 'asked', person: guest.person, until: 0 });
  await vi.advanceTimersByTimeAsync(1);
  expect(here).toHaveBeenCalledWith('abc', { t: 'asked', person: guest.person, until: 0 });
  expect(said(a.send).filter((m) => m.t === 'refused')).toHaveLength(3);
  expect(service.controller('abc')).toBeNull();
  await a.view.handle(TAKE, guest);
  expect(service.controller('abc')).toBe(guest.person);
  service.close();
});
it('once the guest in control is gone, this computer types again without a press', async () => {
  vi.useFakeTimers();
  onTestFinished(() => {
    vi.useRealTimers();
  });
  const { connect, canType, service, show, type } = setup();
  show('abc');
  const guest = newGuest();
  const a = await connect(guest);
  await a.view.handle(TAKE, guest);
  a.view.dispose('machine_offline');
  expect(type()).toBe(false);
  vi.advanceTimersByTime(30_000);
  expect(type()).toBe(true);

  service.commandHere('abc', { t: 'release' });
  const b = await connect(guest);
  vi.advanceTimersByTime(30_000);
  await b.view.handle(TAKE, guest);
  expect(type()).toBe(false);
  canType.mockReturnValue(false);
  b.view.restrict?.();
  expect(type()).toBe(true);
  service.close();
});
it('ends a disconnected guest’s control when the signed access changes', async () => {
  const { connect, canType, activity, service } = setup();
  const guest = newGuest();
  const connection = await connect(guest);
  await connection.view.handle(TAKE, guest);
  connection.view.dispose('machine_offline');
  service.recheckAccess();
  expect(service.controller('abc')).toBe(guest.person);
  canType.mockReturnValue(false);
  service.recheckAccess();
  service.recheckAccess();
  expect(service.controller('abc')).toBeNull();
  expect(activity.mock.calls).toEqual([
    ['abc', guest.person, 'control-given'],
    ['abc', guest.person, 'control-ended'],
  ]);
  service.close();
});
it('control taken here moves the terminal to this window at once', async () => {
  const { connect, service, show, sizeOwner } = setup();
  show('abc');
  sizeOwner.viewing('abc', { kind: 'app' });
  const guest = newGuest();
  const a = await connect(guest);
  await a.view.handle(TAKE, guest);
  expect(sizeOwner.allowsInput('abc', { kind: 'app' })).toBe(false);
  service.commandHere('abc', { t: 'take' });
  expect(sizeOwner.allowsInput('abc', { kind: 'app' })).toBe(true);
  service.close();
});

it('only the holder and owner hear who asked', async () => {
  const { connect, service } = setup();
  const host = await connect(ownerView);
  const watcher = await connect(newGuest());
  const guest = newGuest();
  const requester = await connect(guest);
  await requester.view.handle(TAKE, guest);
  await vi.waitFor(() =>
    expect(said(host.send).at(-1)).toMatchObject({ t: 'asked', person: guest.person }),
  );
  expect(said(watcher.send).some((m) => m.t === 'asked')).toBe(false);
  service.close();
});

it.each(['restrict', 'release', 'allow'])(
  'does not grant or record revoked control on %s',
  async (action) => {
    const { connect, canType, activity, service } = setup();
    const one = newGuest(),
      two = newGuest();
    const a = await connect(one),
      b = await connect(two);
    await a.view.handle(TAKE, one);
    await b.view.handle(TAKE, two);
    activity.mockClear();
    canType.mockReturnValue(false);
    if (action === 'restrict') a.view.restrict?.();
    else if (action === 'release')
      await a.view.handle({ kind: 'terminal', body: { t: 'release' } }, one);
    else service.commandHere('abc', { t: 'answer', person: two.person, allow: true });
    expect(service.controller('abc')).not.toBe(two.person);
    b.view.restrict?.();
    expect(activity.mock.calls).toEqual(
      action === 'allow' ? [] : [['abc', one.person, 'control-ended']],
    );
    service.close();
  },
);

it('acknowledges a submit only for the current terminal controller and gives the writer a live gate', async () => {
  const { connect, submit, service } = setup();
  const guest: Principal = { via: 'client', person: randomUUID(), device: randomUUID() };
  const a = await connect(ownerView);
  const b = await connect(guest);
  const command = { kind: 'terminal', body: { t: 'submit', requestId: 3, data: 'draft' } } as const;
  expect(await b.view.handle(command, guest)).toBe('controlled_by_other');
  expect(submit).not.toHaveBeenCalled();
  expect(b.send.mock.lastCall?.[0]).toEqual(
    JSON.stringify({ t: 'submitted', requestId: 3, status: 'unavailable' }),
  );

  await a.view.handle({ kind: 'terminal', body: { t: 'take' } }, ownerView);
  await a.view.handle(command, ownerView);
  expect(submit).toHaveBeenCalledOnce();
  expect(a.send.mock.lastCall?.[0]).toEqual(
    JSON.stringify({ t: 'submitted', requestId: 3, status: 'sent' }),
  );
  const canContinue = submit.mock.lastCall?.[4];
  expect(canContinue?.()).toBe(true);
  a.view.dispose('machine_offline');
  expect(canContinue?.()).toBe(false);
  service.close();
});
it('tells of a refused key before it is done with it, so the client still has its text', async () => {
  const { connect, service } = setup();
  const guest = newGuest();
  const a = await connect(guest);
  a.send.mockClear();
  let heard = () => {};
  a.send.mockImplementation(async (body) => {
    if (JSON.parse(body).t === 'refused') await new Promise<void>((done) => (heard = done));
  });
  const handled = vi.fn();
  const pending = a.view.handle(KEY, guest).then(handled);
  await vi.waitFor(() =>
    expect(said(a.send)).toContainEqual({ t: 'refused', error: 'controlled_by_other' }),
  );
  expect(handled).not.toHaveBeenCalled();
  heard();
  await pending;
  service.close();
});
