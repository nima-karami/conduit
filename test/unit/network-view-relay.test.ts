import { describe, expect, it, vi } from 'vitest';
import { createViewRelay } from '../../server/network/view-relay';
import type { LinkFrame, LinkState } from '../../src/contracts/link-protocol';
import type { LinkChannel } from '../../src/network/link-channel';

const machine = 'm-12345678';
const geometry = { cols: 80, rows: 24 };
function setup(minor = 11, incoming?: { state: LinkState; minor: number }) {
  const frames: LinkFrame[] = [];
  const notifications: Array<{ peer: object; type: string; data: unknown }> = [];
  const caps = { messaging: true, monitor: true, drive: false };
  const link = {
    machineId: machine,
    state: 'up' as 'up' | 'down' | 'revoked',
    capabilities: { ...caps },
    peerCapabilities: { ...caps },
  };
  let linked = true;
  const close = vi.fn();
  let events:
    | {
        data(s: string): void;
        size(s: typeof geometry): void;
        end(reason: 'exited' | 'closed', code: number | null): void;
      }
    | undefined;
  const observe = vi.fn(async (_session: string, callbacks: NonNullable<typeof events>) => {
    events = callbacks;
    return { firstPaint: 'paint', size: geometry, close };
  });
  let room = true;
  const viewing = vi.fn();
  const left = vi.fn();
  const deps = {
    mutual: () => incoming !== undefined,
    servedMinor: () => incoming?.minor ?? minor,
    servedState: () => (linked ? (incoming?.state ?? link.state) : null),
    canDrive: () => link.capabilities.drive,
    viewing,
    left,
    ownerFor: () => ({ owner: 'other', name: 'Mac' }) as const,
    links: () => (linked ? [link] : []),
    sessions: () => [{ sessionId: 's1' }],
    observe,
    windowsPty: () => null,
    send: (_machine: string, frame: LinkFrame) => {
      frames.push(frame);
      return room;
    },
    emitTo: (peer: object, type: string, data: unknown) => notifications.push({ peer, type, data }),
    now: () => 1000,
    newId: () => 'v1',
    log: () => {},
  };
  const instance = createViewRelay(deps);
  const relay = {
    ...instance,
    onFrame(
      machineId: string,
      frame: Parameters<typeof instance.onFrame>[1],
      channel: LinkChannel | null = frame.t === 'view.open' || frame.t === 'view.close'
        ? 'accepted'
        : 'dialed',
    ) {
      return instance.onFrame(machineId, frame, channel);
    },
  };
  const open = (viewId = 'v1', sessionId = 's1') =>
    relay.onFrame(machine, { t: 'view.open', viewId, sessionId });
  return {
    relay,
    viewing,
    left,
    frames,
    notifications,
    link,
    observe,
    close,
    open,
    events: () => {
      if (!events) throw new Error('no observer');
      return events;
    },
    full: () => {
      room = false;
    },
    releaseRoom: () => {
      room = true;
    },
    unlink: () => {
      linked = false;
    },
  };
}

describe('view relay', () => {
  it('refuses when monitor is off or the session is unknown', async () => {
    const h = setup();
    h.link.capabilities.monitor = false;
    await h.open();
    h.link.capabilities.monitor = true;
    await h.open('v2', 'unknown');
    expect(h.observe).not.toHaveBeenCalled();
    expect(h.frames).toEqual([
      { t: 'view.end', viewId: 'v1', reason: 'refused', exitCode: null },
      { t: 'view.end', viewId: 'v2', reason: 'refused', exitCode: null },
    ]);
  });
  it.each(['off', 'revoke'] as const)('closes served views on %s', async (change) => {
    const h = setup();
    await h.open();
    if (change === 'off') h.link.capabilities.monitor = false;
    else h.link.state = 'revoked';
    h.relay.linkChanged(machine);
    expect(h.close).toHaveBeenCalledOnce();
    expect(h.frames.at(-1)).toMatchObject({ t: 'view.end', reason: 'refused' });
  });
  it('refuses the ninth view', async () => {
    const h = setup();
    for (let i = 0; i < 9; i++) await h.open(`v${i}`);
    expect(h.observe).toHaveBeenCalledTimes(8);
    expect(h.frames.at(-1)).toMatchObject({ t: 'view.end', viewId: 'v8', reason: 'refused' });
  });
  it('closes and requests resync when the send buffer is full', async () => {
    const h = setup();
    await h.open();
    h.full();
    h.events().data('output');
    expect(h.close).toHaveBeenCalledOnce();
    expect(h.frames.at(-1)).toMatchObject({ t: 'view.end', reason: 'resync' });
  });
  it('drops a new observer if the reopened view starts resyncing before observe returns', async () => {
    const h = setup();
    await h.open();
    h.full();
    h.events().data('first resync');
    expect(h.close).toHaveBeenCalledOnce();
    const close = vi.fn();
    h.observe.mockImplementationOnce(async (_session, events) => {
      events.data('second resync');
      h.releaseRoom();
      return { firstPaint: 'paint', size: geometry, close };
    });
    await h.open();
    expect(close).toHaveBeenCalledOnce();
    expect(h.frames.at(-1)).toMatchObject({ t: 'view.end', reason: 'resync' });
  });

  it('updates size participation when drive is switched off and back on with a view open', async () => {
    const h = setup(12);
    h.link.capabilities.drive = true;
    await h.open();
    expect(h.viewing).toHaveBeenCalledOnce();
    h.link.capabilities.drive = false;
    h.relay.linkChanged(machine);
    expect(h.left).toHaveBeenCalledWith('s1', { machineId: machine, viewId: 'v1' });
    expect(h.close).not.toHaveBeenCalled();
    h.link.capabilities.drive = true;
    h.relay.linkChanged(machine);
    expect(h.viewing).toHaveBeenCalledTimes(2);
    expect(h.observe).toHaveBeenCalledOnce();
  });

  it('freezes and reopens to resync then emits live and paint only to its owner', async () => {
    const h = setup();
    const peer = {};
    const attached = h.relay.attach(peer, machine, 's1');
    h.relay.onFrame(machine, {
      t: 'view.opened',
      viewId: 'v1',
      firstPaint: Buffer.from('paint').toString('base64'),
      size: geometry,
      windowsPty: null,
    });
    await expect(attached).resolves.toMatchObject({ viewId: 'v1', firstPaint: 'paint' });
    h.link.state = 'down';
    h.relay.linkChanged(machine);
    h.link.state = 'up';
    h.relay.linkChanged(machine);
    h.relay.onFrame(machine, {
      t: 'view.opened',
      viewId: 'v1',
      firstPaint: Buffer.from('new').toString('base64'),
      size: geometry,
      windowsPty: null,
    });
    expect(h.notifications.map((n) => [n.peer, n.type, n.data])).toEqual([
      [peer, 'remote.state', expect.objectContaining({ state: 'frozen' })],
      [peer, 'remote.state', expect.objectContaining({ state: 'resyncing' })],
      [peer, 'remote.state', expect.objectContaining({ state: 'live' })],
      [peer, 'remote.data', { viewId: 'v1', data: 'new' }],
    ]);
  });
  it('closes views when their C2 peer disconnects', async () => {
    const h = setup();
    const peer = {};
    const attached = h.relay.attach(peer, machine, 's1');
    h.relay.onFrame(machine, {
      t: 'view.opened',
      viewId: 'v1',
      firstPaint: '',
      size: geometry,
      windowsPty: null,
    });
    await attached;
    h.relay.disconnected(peer);
    expect(h.frames.at(-1)).toEqual({ t: 'view.close', viewId: 'v1' });
  });
});

it('does not send a paint if access is revoked while observe is pending', async () => {
  const h = setup();
  let resolve:
    | ((value: { firstPaint: string; size: typeof geometry; close: typeof h.close }) => void)
    | undefined;
  h.observe.mockImplementationOnce(
    () =>
      new Promise((r) => {
        resolve = r;
      }),
  );
  const opening = h.open();
  h.link.capabilities.monitor = false;
  h.relay.linkChanged(machine);
  if (!resolve) throw new Error('observe not called');
  resolve({ firstPaint: 'secret', size: geometry, close: h.close });
  await opening;
  expect(h.close).toHaveBeenCalledOnce();
  expect(h.frames).toEqual([{ t: 'view.end', viewId: 'v1', reason: 'refused', exitCode: null }]);
});

it('does not let another C2 peer detach or receive a view', async () => {
  const h = setup();
  const owner = {};
  const other = {};
  const attached = h.relay.attach(owner, machine, 's1');
  h.relay.onFrame(machine, {
    t: 'view.opened',
    viewId: 'v1',
    firstPaint: '',
    size: geometry,
    windowsPty: null,
  });
  await attached;
  expect(() => h.relay.detach(other, 'v1')).toThrow();
  h.relay.onFrame(machine, {
    t: 'view.data',
    viewId: 'v1',
    data: Buffer.from('x').toString('base64'),
  });
  expect(h.notifications).toEqual([
    { peer: owner, type: 'remote.data', data: { viewId: 'v1', data: 'x' } },
  ]);
});

it('uses only observe while relaying a view', async () => {
  const h = setup();
  const runtime = { observe: h.observe, input: vi.fn(), resize: vi.fn() };
  await h.open();
  h.events().data('output');
  h.events().size({ cols: 90, rows: 40 });
  h.events().end('exited', 0);
  expect(runtime.observe).toHaveBeenCalledOnce();
  expect(runtime.input).not.toHaveBeenCalled();
  expect(runtime.resize).not.toHaveBeenCalled();
  expect(h.frames.map((f) => f.t)).toEqual(['view.opened', 'view.data', 'view.size', 'view.end']);
});

it('requests a fresh observer after a resync end', async () => {
  const h = setup();
  const peer = {};
  const attached = h.relay.attach(peer, machine, 's1');
  h.relay.onFrame(machine, {
    t: 'view.opened',
    viewId: 'v1',
    firstPaint: '',
    size: geometry,
    windowsPty: null,
  });
  await attached;
  h.relay.onFrame(machine, { t: 'view.end', viewId: 'v1', reason: 'resync', exitCode: null });
  expect(h.notifications.at(-1)).toMatchObject({
    peer,
    type: 'remote.state',
    data: { state: 'resyncing' },
  });
  expect(h.frames.at(-1)).toEqual({ t: 'view.open', viewId: 'v1', sessionId: 's1' });
});

describe('a forgotten machine', () => {
  it('ends its open view as exited when it leaves the link list', async () => {
    const h = setup();
    const peer = {};
    const attached = h.relay.attach(peer, machine, 's1');
    h.relay.onFrame(machine, {
      t: 'view.opened',
      viewId: 'v1',
      firstPaint: Buffer.from('paint').toString('base64'),
      size: geometry,
      windowsPty: null,
    });
    await attached;
    h.unlink();
    h.relay.linkChanged(machine);
    expect(h.notifications).toContainEqual({
      peer,
      type: 'remote.state',
      data: expect.objectContaining({ state: 'exited' }),
    });
  });
});

it.each([11, 12])('announces the grid then the owner when supported by minor %d', async (minor) => {
  const h = setup(minor);
  await h.open();
  expect(h.frames.map((f) => f.t)).toEqual(
    minor === 12 ? ['view.opened', 'view.owner'] : ['view.opened'],
  );
  h.frames.length = 0;
  h.relay.sizeAnnounced('s1', geometry);
  expect(h.frames.map((f) => f.t)).toEqual(
    minor === 12 ? ['view.size', 'view.owner'] : ['view.size'],
  );
});

it.each(['close', 'down', 'exit', 'refusal'] as const)(
  'a view that ends leaves on %s',
  async (reason) => {
    const h = setup();
    h.link.capabilities.drive = true;
    await h.open();
    expect(h.viewing).toHaveBeenCalledWith('s1', { machineId: machine, viewId: 'v1' }, geometry);
    if (reason === 'close') await h.relay.onFrame(machine, { t: 'view.close', viewId: 'v1' });
    if (reason === 'down') {
      h.link.state = 'down';
      h.relay.linkChanged(machine);
    }
    if (reason === 'exit') h.events().end('exited', 0);
    if (reason === 'refusal') {
      h.link.capabilities.monitor = false;
      h.relay.linkChanged(machine);
    }
    expect(h.left).toHaveBeenCalledWith('s1', { machineId: machine, viewId: 'v1' });
  },
);

it('a view.owner frame becomes remote.owner only for the matching view and peer', async () => {
  const h = setup(12);
  const peer = {};
  const attached = h.relay.attach(peer, machine, 's1');
  await h.relay.onFrame(machine, {
    t: 'view.opened',
    viewId: 'v1',
    firstPaint: '',
    size: geometry,
    windowsPty: null,
  });
  await attached;
  const frame = { t: 'view.owner', viewId: 'v1', owner: 'you', name: null } as const;
  await h.relay.onFrame(machine, { ...frame, viewId: 'missing' });
  await h.relay.onFrame('wrong', frame);
  await h.relay.onFrame(machine, frame);
  expect(h.notifications).toEqual([
    { peer, type: 'remote.owner', data: { viewId: 'v1', owner: { owner: 'you', name: null } } },
  ]);
});

it('closing the last view also releases the matching legacy claim', async () => {
  const h = setup();
  h.link.capabilities.drive = true;
  await h.open('v1');
  await h.open('v2');
  await h.relay.onFrame(machine, { t: 'view.close', viewId: 'v1' });
  expect(h.left).toHaveBeenCalledWith('s1', { machineId: machine, viewId: 'v1' });
  expect(h.left).not.toHaveBeenCalledWith('s1', { machineId: machine, viewId: null });
  await h.relay.onFrame(machine, { t: 'view.close', viewId: 'v2' });
  expect(h.left).toHaveBeenCalledWith('s1', { machineId: machine, viewId: null });
});

it('a monitor-only view does not contend for size ownership', async () => {
  const h = setup(12);
  await h.open();
  expect(h.viewing).not.toHaveBeenCalled();
});

it('a backpressure resync retains the existing size viewer until the reopened view closes', async () => {
  const h = setup(12);
  h.link.capabilities.drive = true;
  await h.open();
  expect(h.viewing).toHaveBeenCalledTimes(1);
  h.full();
  h.events().data('output');
  expect(h.frames.at(-1)).toMatchObject({ t: 'view.end', reason: 'resync' });
  expect(h.left).not.toHaveBeenCalled();
  h.releaseRoom();
  await h.open();
  expect(h.frames.at(-2)).toMatchObject({ t: 'view.opened', viewId: 'v1' });
  expect(h.viewing).toHaveBeenCalledTimes(1);
  await h.relay.onFrame(machine, { t: 'view.close', viewId: 'v1' });
  expect(h.left).toHaveBeenCalledWith('s1', { machineId: machine, viewId: 'v1' });
});

it('keeps serving on the accepted connection when the dialed connection drops', async () => {
  const incoming = { state: 'up' as LinkState, minor: 13 };
  const h = setup(13, incoming);
  h.link.capabilities.drive = true;
  await h.open();
  h.link.state = 'down';
  h.relay.linkChanged(machine);
  expect(h.close).not.toHaveBeenCalled();
  expect(h.left).not.toHaveBeenCalled();
  h.events().data('still serving');
  expect(h.frames.at(-1)).toMatchObject({ t: 'view.data', viewId: 'v1' });
  await h.open('v2');
  expect(h.frames).toContainEqual(expect.objectContaining({ t: 'view.opened', viewId: 'v2' }));
});

it('releases the accepted viewer on its own drop and allows a reopen while dialed stays up', async () => {
  const incoming = { state: 'up' as LinkState, minor: 13 };
  const h = setup(13, incoming);
  h.link.capabilities.drive = true;
  await h.open();
  incoming.state = 'down';
  h.relay.linkChanged(machine);
  expect(h.close).toHaveBeenCalledOnce();
  expect(h.left).toHaveBeenCalledWith('s1', { machineId: machine, viewId: 'v1' });
  await h.open('while-down');
  expect(h.frames.at(-1)).toMatchObject({ t: 'view.end', reason: 'refused' });
  incoming.state = 'up';
  h.relay.linkChanged(machine);
  await h.open();
  expect(h.viewing).toHaveBeenCalledTimes(2);
  expect(h.frames.at(-2)).toMatchObject({ t: 'view.opened', viewId: 'v1' });
});

it('announces owner according to the served minor independently of my dialed peer minor', async () => {
  const modern = setup(11, { state: 'up', minor: 12 });
  await modern.open();
  expect(modern.frames.map((frame) => frame.t)).toEqual(['view.opened', 'view.owner']);
  const legacy = setup(12, { state: 'up', minor: 11 });
  await legacy.open();
  expect(legacy.frames.map((frame) => frame.t)).toEqual(['view.opened']);
});

it('replaces only the views on the connection that changed', async () => {
  const h = setup(13, { state: 'up', minor: 13 });
  const peer = {};
  await h.open('served');
  const attached = h.relay.attach(peer, machine, 's1');
  await h.relay.onFrame(machine, {
    t: 'view.opened',
    viewId: 'v1',
    firstPaint: '',
    size: geometry,
    windowsPty: null,
  });
  await attached;
  const before = h.frames.length;

  h.relay.connectionReplaced(machine, 'accepted');
  expect(h.close).toHaveBeenCalledTimes(1);
  expect(h.frames).toHaveLength(before);
  expect(h.notifications).toEqual([]);

  await h.open('served');
  h.relay.connectionReplaced(machine, 'dialed');
  expect(h.close).toHaveBeenCalledTimes(1);
  expect(h.frames.at(-1)).toMatchObject({ t: 'view.open', viewId: 'v1', sessionId: 's1' });
  expect(h.notifications.at(-1)).toMatchObject({
    type: 'remote.state',
    data: { state: 'resyncing', viewId: 'v1' },
  });
});

it('refuses mutual view controls and output received on the wrong connection', async () => {
  const h = setup(13, { state: 'up', minor: 13 });
  const peer = {};
  for (const channel of ['dialed', null] as const)
    await h.relay.onFrame(machine, { t: 'view.open', viewId: 'served', sessionId: 's1' }, channel);
  expect(h.observe).not.toHaveBeenCalled();

  await h.open('served');
  await h.relay.onFrame(machine, { t: 'view.close', viewId: 'served' }, 'dialed');
  expect(h.close).not.toHaveBeenCalled();

  const attached = h.relay.attach(peer, machine, 's1');
  const frame = {
    t: 'view.opened',
    viewId: 'v1',
    firstPaint: '',
    size: geometry,
    windowsPty: null,
  } as const;
  await h.relay.onFrame(machine, frame, 'dialed');
  await attached;
  for (const channel of ['accepted', null] as const)
    await h.relay.onFrame(machine, { t: 'view.data', viewId: 'v1', data: 'd3Jvbmc=' }, channel);
  expect(h.notifications).toEqual([]);
  await h.relay.onFrame(machine, { t: 'view.data', viewId: 'v1', data: 'cmlnaHQ=' }, 'dialed');
  expect(h.notifications).toContainEqual(expect.objectContaining({ type: 'remote.data' }));
});
