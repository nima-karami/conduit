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
  const remote = { on: true };
  const announce = vi.fn();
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
  // The size `connect` asks for, so nothing waits for a redraw unless a test says so.
  const running = vi.fn<Port['running']>(() => ({ cols: 93, rows: 33 }));
  const sizeOwner = createSizeArbiter({
    get enrolled() {
      return remote.on;
    },
    announce,
    apply,
    currentSize: () => running('abc') ?? undefined,
    now: Date.now,
    after: (fn, ms) => {
      const t = setTimeout(fn, ms);
      return () => clearTimeout(t);
    },
  });
  const desk = createDesk();
  const here = vi.fn<Port['here']>();
  const heard = new Set<() => void>();
  const onOutput: Port['onOutput'] = (_, listener) => {
    heard.add(listener);
    return () => heard.delete(listener);
  };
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
    running,
    onOutput,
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
    running,
    heard,
    remote,
    announce,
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
  const attach = { kind: 'terminal', body: { t: 'attach', cols: 93, rows: 33 } } as const;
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

/** A terminal of 200x120 that a window of 93x33 opens. What it shows follows each resize. */
function setupLarger() {
  vi.useFakeTimers();
  onTestFinished(() => void vi.useRealTimers());
  const all = setup();
  const { apply, running, observe, streams, heard, service } = all;
  onTestFinished(() => service.close());
  let size = { cols: 200, rows: 120 };
  apply.mockImplementation((_, next) => {
    size = next;
  });
  running.mockImplementation(() => size);
  observe.mockImplementation(async (_, events) => {
    streams.push(events);
    return { firstPaint: `drawn for ${size.cols}`, size, close: vi.fn() };
  });
  const print = () => {
    for (const listener of [...heard]) listener();
  };
  /** The machine's own window has the agent on screen, and the terminal has the size of that window. */
  const app = { kind: 'app' } as const;
  const showHere = () => {
    all.sizeOwner.report('abc', app, { claim: true, size: LARGER });
    all.show('abc');
    apply.mockClear();
    all.announce.mockClear();
  };
  const useThisSize = () => all.sizeOwner.report('abc', app, { claim: true, size: LARGER });
  /** Up to 10 ms after the size of the window that opens went ahead. */
  const opening = async (send: (body: string) => Promise<void> = async () => {}) => {
    const view = service.open({ name: 'abc', send, close: vi.fn() }, ownerView);
    const attach = { kind: 'terminal', body: { t: 'attach', ...OURS } } as const;
    const done = view.handle(attach, ownerView);
    await vi.advanceTimersByTimeAsync(10);
    return { view, done };
  };
  const events = (send: { mock: { calls: string[][] } }) =>
    send.mock.calls.map(([body]) => JSON.parse(body));
  return { ...all, print, events, showHere, useThisSize, opening, sizeNow: () => size };
}
const OURS = { cols: 93, rows: 33 };
const LARGER = { cols: 200, rows: 120 };

it('opens a terminal at the size of the window that gets control, once the program has redrawn', async () => {
  const { connect, observe, apply, print, events, streams, heard } = setupLarger();
  const connecting = connect(ownerView);
  await vi.advanceTimersByTimeAsync(5);
  expect(apply).toHaveBeenCalledExactlyOnceWith('abc', OURS);
  print();
  await vi.advanceTimersByTimeAsync(5);
  print();
  await vi.advanceTimersByTimeAsync(5);
  expect(observe).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(20);
  const { send } = await connecting;
  expect(heard.size).toBe(0);
  streams[0].data('after');
  await vi.advanceTimersByTimeAsync(0);
  expect(events(send)).toEqual([
    { t: 'snapshot', data: 'drawn for 93', ...OURS },
    { t: 'control', person: owner, you: true },
    { t: 'output', data: 'after' },
  ]);
});
it('waits at most 150 ms for a program that never redraws, or never stops', async () => {
  const { connect, observe } = setupLarger();
  void connect(ownerView);
  await vi.advanceTimersByTimeAsync(149);
  expect(observe).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(observe).toHaveBeenCalledOnce();

  const busy = setupLarger();
  const printing = setInterval(busy.print, 5);
  void busy.connect(ownerView);
  await vi.advanceTimersByTimeAsync(149);
  expect(busy.observe).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(busy.observe).toHaveBeenCalledOnce();
  clearInterval(printing);
});
it('neither resizes nor waits for a window that does not get control', async () => {
  const { connect, apply, events, canType, show, type, service } = setupLarger();
  const guest = await connect(newGuest());
  expect(events(guest.send)[0]).toEqual({ t: 'snapshot', data: 'drawn for 200', ...LARGER });
  canType.mockReturnValue(false);
  const viewer = await connect(ownerView);
  expect(events(viewer.send)[0]).toMatchObject(LARGER);
  canType.mockReturnValue(true);
  show('abc');
  expect(type()).toBe(true);
  const late = await connect(ownerView);
  expect(events(late.send)[0]).toMatchObject(LARGER);
  expect(service.controller('abc')).toBe(owner);
  expect(apply).not.toHaveBeenCalled();
});
it('a second window of the same person sees the size of the first', async () => {
  const { connect, apply, events } = setupLarger();
  const first = connect(ownerView);
  await vi.advanceTimersByTimeAsync(150);
  await first;
  apply.mockClear();
  const second = await connect({ ...ownerView, device: randomUUID() });
  expect(events(second.send).slice(0, 2)).toEqual([
    { t: 'snapshot', data: 'drawn for 93', ...OURS },
    { t: 'control', person: owner, you: false },
  ]);
  expect(apply).not.toHaveBeenCalled();
});
it('two windows that open together end with the size of the one that gets control', async () => {
  const { service, apply, sizeNow } = setupLarger();
  const open = (who: Principal, cols: number) => {
    const view = service.open({ name: 'abc', send: async () => {}, close: vi.fn() }, who);
    return view.handle({ kind: 'terminal', body: { t: 'attach', cols, rows: 33 } }, who);
  };
  const first = open(ownerView, 93);
  await vi.advanceTimersByTimeAsync(10);
  const second = open({ ...ownerView, device: randomUUID() }, 110);
  await vi.advanceTimersByTimeAsync(200);
  await Promise.all([first, second]);
  expect(service.holder('abc')?.device).toBe(ownerView.device);
  expect(apply.mock.calls.every(([, { cols }]) => cols === 93)).toBe(true);
  expect(sizeNow().cols).toBe(93);
});
it('a key pressed at the machine during the wait keeps control and the size there', async () => {
  const { opening, showHere, type, service, sizeOwner, sizeNow, events } = setupLarger();
  showHere();
  const send = vi.fn(async (_body: string) => {});
  const { done } = await opening(send);
  expect(sizeNow()).toEqual(OURS);
  expect(type()).toBe(true);
  expect(sizeNow()).toEqual(LARGER);
  expect(sizeOwner.allowsInput('abc', { kind: 'app' })).toBe(true);
  await vi.advanceTimersByTimeAsync(150);
  await done;
  expect(events(send).slice(0, 2)).toEqual([
    { t: 'snapshot', data: 'drawn for 200', ...LARGER },
    { t: 'control', person: owner, you: false },
  ]);
  expect(service.holder('abc')?.device).toBe(machine);
});
it('the window at the machine follows the size during the wait and keeps its place as the owner', async () => {
  const { opening, showHere, sizeOwner, announce, sizeNow } = setupLarger();
  showHere();
  const { view, done } = await opening();
  // It takes no size from the engine while it is told that it owns it.
  expect(announce.mock.lastCall).toEqual(['abc', OURS, null]);
  expect(sizeOwner.ownerOf('abc')).toBeNull();
  expect(sizeOwner.grantOf('abc').viewer).toEqual({ kind: 'app' });
  view.dispose(null);
  await done;
  expect(announce.mock.lastCall).toEqual(['abc', LARGER, { kind: 'app' }]);
  expect(sizeNow()).toEqual(LARGER);
});
it.each([true, false])(
  'the size chosen at the machine during the wait counts until the window has control (owner: %s)',
  async (owns) => {
    const { opening, showHere, useThisSize, sizeOwner, sizeNow, service } = setupLarger();
    showHere();
    if (!owns) sizeOwner.left('abc', { kind: 'app' });
    const { view, done } = await opening();
    useThisSize();
    expect(sizeNow()).toEqual(LARGER);
    await vi.advanceTimersByTimeAsync(150);
    await done;
    // Longer than a claim may wait.
    await vi.advanceTimersByTimeAsync(1000);
    expect(service.holder('abc')?.device).toBe(ownerView.device);
    expect(sizeOwner.ownerOf('abc')).toMatchObject({ kind: 'cloud' });
    expect(sizeNow()).toEqual(OURS);
    const size = { cols: 100, rows: 40 };
    await view.handle({ kind: 'terminal', body: { t: 'resize', ...size } }, ownerView);
    expect(sizeNow()).toEqual(size);
  },
);
it('gives the size back when remote access is switched off during the wait', async () => {
  const { opening, remote, sizeNow } = setupLarger();
  const { view, done } = await opening();
  remote.on = false;
  view.dispose('machine_offline');
  await done;
  expect(sizeNow()).toEqual(LARGER);
});
it('gives the size back at once when the right to type is withdrawn, also with a picture on its way', async () => {
  const { opening, showHere, canType, sizeNow, sizeOwner, service } = setupLarger();
  showHere();
  let arrived = () => {};
  const send = () => new Promise<void>((done) => (arrived = done));
  const { view, done } = await opening(send);
  await vi.advanceTimersByTimeAsync(150);
  expect(sizeNow()).toEqual(OURS);
  canType.mockReturnValue(false);
  view.restrict();
  expect(sizeNow()).toEqual(LARGER);
  arrived();
  await done;
  expect(service.controller('abc')).toBeNull();
  // It only watches now, so the window at the machine still sets the size.
  sizeOwner.report('abc', { kind: 'app' }, { claim: false, size: { cols: 150, rows: 50 } });
  expect(sizeNow()).toEqual({ cols: 150, rows: 50 });
});
it.each(['is never confirmed', 'is always too large'])(
  'gives the size back after 5 s when the picture %s, and takes it with control',
  async (how) => {
    const { opening, observe, sizeNow, service } = setupLarger();
    let arrived = () => {};
    let tooLarge = how === 'is always too large';
    const picture = observe.getMockImplementation();
    observe.mockImplementation(async (id, events, signal) => {
      if (!tooLarge) return (await picture?.(id, events, signal)) ?? null;
      events.gap();
      return null;
    });
    const { done } = await opening(
      () =>
        new Promise((confirmed) => {
          arrived = confirmed;
          if (how === 'is always too large') confirmed();
        }),
    );
    await vi.advanceTimersByTimeAsync(4900);
    expect(sizeNow()).toEqual(OURS);
    await vi.advanceTimersByTimeAsync(200);
    expect(sizeNow()).toEqual(LARGER);
    tooLarge = false;
    arrived();
    await vi.advanceTimersByTimeAsync(60_000);
    await done;
    expect(service.controller('abc')).toBe(owner);
    expect(sizeNow()).toEqual(OURS);
  },
);
it.each(['fails', 'finds no program'])('gives the size back when the picture %s', async (how) => {
  const { opening, observe, sizeNow, service } = setupLarger();
  if (how === 'fails') observe.mockRejectedValueOnce(new Error('no picture'));
  else observe.mockResolvedValueOnce(null);
  const { done } = await opening();
  const settled = done.then(
    () => 'done',
    () => 'failed',
  );
  await vi.advanceTimersByTimeAsync(150);
  expect(await settled).toBe(how === 'fails' ? 'failed' : 'done');
  expect(sizeNow()).toEqual(LARGER);
  expect(service.controller('abc')).toBeNull();
});
it('gives the size back at once when the window leaves during the wait', async () => {
  const { service, observe, sizeOwner, heard, sizeNow } = setupLarger();
  const send = vi.fn(async () => {});
  const view = service.open({ name: 'abc', send, close: vi.fn() }, ownerView);
  const attach = { kind: 'terminal', body: { t: 'attach', ...OURS } } as const;
  const opening = view.handle(attach, ownerView);
  await vi.advanceTimersByTimeAsync(10);
  expect(sizeNow()).toEqual(OURS);
  view.dispose('machine_offline');
  await opening;
  expect(sizeNow()).toEqual(LARGER);
  expect(heard.size).toBe(0);
  expect(sizeOwner.grantOf('abc').viewer).toBeNull();
  expect(observe).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
});
it('shows the last screen of a program that ends during the wait', async () => {
  const { connect, observe, ended, print, events } = setupLarger();
  observe.mockResolvedValue(null);
  ended.mockResolvedValue({ screen: 'bye', size: OURS, code: 0 });
  const connecting = connect(ownerView);
  await vi.advanceTimersByTimeAsync(10);
  print();
  await vi.advanceTimersByTimeAsync(20);
  const { send } = await connecting;
  expect(events(send)).toEqual([
    { t: 'snapshot', data: 'bye', ...OURS },
    { t: 'ended', code: 0 },
  ]);
});
it('a window that comes back within the grace has its size before its picture', async () => {
  const { connect, events, sizeOwner } = setupLarger();
  const first = connect(ownerView);
  await vi.advanceTimersByTimeAsync(150);
  (await first).view.dispose('machine_offline');
  sizeOwner.viewing('abc', { kind: 'app' });
  sizeOwner.claim('abc', { kind: 'app' }, sizeOwner.grantOf('abc').generation);
  sizeOwner.report('abc', { kind: 'app' }, { claim: false, size: LARGER });
  const back = connect(ownerView);
  await vi.advanceTimersByTimeAsync(150);
  expect(events((await back).send).slice(0, 2)).toEqual([
    { t: 'snapshot', data: 'drawn for 93', ...OURS },
    { t: 'control', person: owner, you: true },
  ]);
});
it('gives the size back when the window may not type any more once it has its picture', async () => {
  const { connect, canType, events, sizeNow, service } = setupLarger();
  const connecting = connect(ownerView);
  await vi.advanceTimersByTimeAsync(10);
  canType.mockReturnValue(false);
  await vi.advanceTimersByTimeAsync(150);
  const { send } = await connecting;
  expect(events(send).slice(0, 2)).toEqual([
    { t: 'snapshot', data: 'drawn for 93', ...OURS },
    { t: 'control', person: null, you: false },
  ]);
  expect(sizeNow()).toEqual(LARGER);
  expect(service.controller('abc')).toBeNull();
});
it('has the size of a guest who takes control during the wait, also after the window left', async () => {
  const { connect, service, sizeNow } = setupLarger();
  const guest = newGuest();
  const there = await connect(guest);
  await there.view.handle({ kind: 'terminal', body: { t: 'resize', cols: 70, rows: 20 } }, guest);
  const open = () => {
    const view = service.open({ name: 'abc', send: async () => {}, close: vi.fn() }, ownerView);
    const attach = { kind: 'terminal', body: { t: 'attach', ...OURS } } as const;
    return { view, done: view.handle(attach, ownerView) };
  };
  const window = open();
  await vi.advanceTimersByTimeAsync(10);
  expect(sizeNow()).toEqual(OURS);
  await there.view.handle(TAKE, guest);
  expect(sizeNow()).toEqual({ cols: 70, rows: 20 });
  await vi.advanceTimersByTimeAsync(150);
  await window.done;
  expect(service.controller('abc')).toBe(guest.person);
  expect(sizeNow()).toEqual({ cols: 70, rows: 20 });
  window.view.dispose(null);
  expect(sizeNow()).toEqual({ cols: 70, rows: 20 });
});
