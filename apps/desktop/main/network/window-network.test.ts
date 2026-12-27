import type { Channel } from '@conduit/protocol/network/channel';
import { type CloudRoute, cloudRoutes } from '@conduit/protocol/network/cloud-api';
import type { NetworkEvent } from '@conduit/protocol/network/directory';
import { expect, it, vi } from 'vitest';
import { createDesktopPeer } from '../../../../packages/client/host/desktop-peer';
import { createWindowNetwork } from './window-network';

function setup() {
  const machine = crypto.randomUUID();
  const close = vi.fn(),
    send = vi.fn(async () => {});
  let receive: Parameters<Channel['onMessage']>[0] = () => {};
  let closed: Parameters<Channel['onClose']>[0] = () => {};
  const notices = new Set<(event: NetworkEvent) => void>();
  const channel: Channel = {
    kind: 'terminal',
    name: 'one',
    connectionId: 'the-connection',
    send,
    close,
    onMessage(cb) {
      receive = cb;
    },
    onClose(cb) {
      closed = cb;
    },
  };
  const open = vi.fn(async () => channel);
  const peer = {
    device: crypto.randomUUID(),
    open,
    accept: vi.fn(),
    onState: () => vi.fn(),
    onEvent: (cb: (event: NetworkEvent) => void) => {
      notices.add(cb);
      return () => notices.delete(cb);
    },
    close: vi.fn(),
    state: () => 'online' as const,
  };
  const status = () => ({
    state: 'signed-in' as const,
    connection: peer.state(),
    machine: null,
    origin: 'http://127.0.0.1',
    registered: true,
    failure: null,
  });
  const cloud = { call: vi.fn(), library: vi.fn() };
  let changed = () => {};
  const network = {
    status,
    cloud,
    peer: () => peer,
    subscribe: (cb: () => void) => {
      changed = cb;
      return vi.fn();
    },
    start: vi.fn(),
    cancel: vi.fn(),
    code: vi.fn(),
    signOut: vi.fn(),
    personMail: vi.fn(),
  };
  const listeners = new Set<Parameters<Parameters<typeof createDesktopPeer>[0]['subscribe']>[0]>();
  const win = createWindowNetwork(network, (event) => {
    for (const cb of listeners) cb(event);
  });
  const bridge = {
    invoke: win.invoke,
    subscribe(cb: Parameters<Parameters<typeof createDesktopPeer>[0]['subscribe']>[0]) {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
  };
  const client = createDesktopPeer(bridge, status());
  return {
    notice(event: NetworkEvent) {
      for (const cb of notices) cb(event);
    },
    machine,
    network,
    replacePeer() {
      network.peer = () => ({ ...peer });
      changed();
    },
    signOut: network.signOut,
    win,
    client,
    open,
    send,
    close,
    cloud,
    receive: (body: string) => receive(body),
    closed: () => closed('no_access'),
  };
}
it('keeps terminal channels scoped to their window, with backpressure and close reasons', async () => {
  const s = setup();
  const ch = await s.client.open(s.machine, 'terminal', 'one');
  expect(s.open).toHaveBeenCalledWith(s.machine, 'terminal', 'one');
  // The window writes it beside the session id, so that the two machines' records meet.
  expect(ch.connectionId).toBe('the-connection');
  await ch.send('attach');
  expect(s.send).toHaveBeenCalledWith('attach');
  let finish = () => {};
  const handled = vi.fn();
  ch.onMessage(
    () =>
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
  );
  const pending = Promise.resolve(s.receive('output')).then(handled);
  await Promise.resolve();
  expect(handled).not.toHaveBeenCalled();
  finish();
  await pending;
  const closed = vi.fn();
  ch.onClose(closed);
  s.closed();
  expect(closed).toHaveBeenCalledWith('no_access');
  await expect(ch.send('later')).rejects.toMatchObject({ code: 'no_access' });
});
it('refuses identity issuance from the renderer and closes channels on navigation', async () => {
  const s = setup();
  expect(await s.win.invoke({ op: 'cloud', route: 'POST admissions', request: {} })).toEqual({
    ok: false,
    error: 'no_access',
  });
  expect(s.cloud.call).not.toHaveBeenCalled();
  await s.client.open(s.machine, 'terminal', 'one');
  s.win.close();
  expect(s.close).toHaveBeenCalledTimes(1);
});

it.each([false, true])(
  'forwards the choice to remove this computer (%s) once',
  async (removeComputer) => {
    const s = setup();
    await s.win.invoke({ op: 'signOut', removeComputer });
    expect(s.signOut).toHaveBeenCalledExactlyOnceWith(removeComputer);
    s.win.close();
  },
);

it('keeps device enrolment and account lifecycle in main', async () => {
  const s = setup();
  for (const route of [
    'POST devices',
    'POST desktop/finish',
    'POST admissions',
    'POST auth/sign-out',
  ] as const) {
    expect(await s.win.invoke({ op: 'cloud', route, request: {} })).toEqual({
      ok: false,
      error: 'no_access',
    });
  }
  expect(s.cloud.call).not.toHaveBeenCalled();
  await s.win.invoke({ op: 'cloud', route: 'GET directory', request: {} });
  expect(s.cloud.call).toHaveBeenCalledExactlyOnceWith('GET directory', {});
  s.win.close();
});

it('closes a late channel if the window changed peers during open', async () => {
  const s = setup();
  const result = s.win.invoke({
    op: 'open',
    to: s.machine,
    id: crypto.randomUUID(),
    kind: 'terminal',
    name: 'one',
  });
  s.replacePeer();
  expect(await result).toEqual({ ok: false, error: 'no_access' });
  expect(s.close).toHaveBeenCalledOnce();
  s.win.close();
});

it('forwards exactly the approved Cloud calls from a window', async () => {
  const s = setup();
  for (const route of Object.keys(cloudRoutes) as CloudRoute[]) {
    const params = Object.fromEntries(
      [...route.matchAll(/:(\w+)/g)].map(([, key]) => [key, crypto.randomUUID()]),
    );
    await s.win.invoke({ op: 'cloud', route, request: { params } });
  }
  expect(s.cloud.call.mock.calls.map(([route]) => route).sort()).toEqual(
    [
      'DELETE devices/:id',
      'GET directory',
      'GET machines',
      'PUT machines/:id/icon',
      'GET mail/returned',
      'POST mail/ack',
      'GET preferences',
      'PATCH preferences',
      'GET account',
      'PATCH account',
      'POST account/delete-options',
      'DELETE account',
      'PATCH networks/:id',
      'DELETE networks/:id',
      'POST networks/:id/leave',
      'POST networks/:id/machines',
      'POST networks/:id/hand-over',
      'DELETE networks/:id/hand-over',
      'GET hand-overs',
      'POST networks/:id/hand-over/answer',
      'PATCH networks/:id/people/:person',
      'DELETE networks/:id/people/:person',
      'GET networks/:id/roles',
      'POST networks/:id/roles',
      'PUT networks/:id/roles/:role',
      'DELETE networks/:id/roles/:role',
      'GET networks/:id/activity',
      'GET networks/:id/invites',
      'POST networks/:id/invites',
      'POST networks/:id/invites/:invite/confirm',
      'DELETE networks/:id/invites/:invite',
      'POST invites/:token/answer',
      'GET grants',
      'PUT grants',
      'DELETE grants/:id',
      'GET access-requests',
      'POST access-requests',
      'DELETE access-requests/:id',
      'POST access-requests/:id/answer',
      'POST spaces',
      'PATCH spaces/:id',
      'DELETE spaces/:id',
      'PUT spaces/:id/people',
      'PUT spaces/:id/sessions',
    ].sort(),
  );
  s.win.close();
});

function localhostWindow() {
  const s = setup();
  const offer = vi.fn(
    async (_w: number, _m: string, _s: string, open: (port: number) => Promise<Channel>) => {
      await open(5173);
      return { partition: 'conduit-localhost:7' };
    },
  );
  const localhost = { offer, close: vi.fn() };
  const win = createWindowNetwork(s.network, () => {}, {
    window: 7,
    previews: { aliases: { revokeWindow: vi.fn(), revokeChannel: vi.fn() } } as never,
    localhost,
  });
  return { ...s, win, localhost };
}

it("offers an agent's localhost to its own window, over channels to that machine", async () => {
  const s = localhostWindow();
  const session = crypto.randomUUID();
  expect(await s.win.invoke({ op: 'localhost', to: s.machine, session })).toEqual({
    ok: true,
    value: { partition: 'conduit-localhost:7' },
  });
  expect(s.localhost.offer).toHaveBeenCalledWith(7, s.machine, session, expect.any(Function));
  expect(s.open).toHaveBeenCalledWith(s.machine, 'localhost', `${session}/5173`);
  s.win.close();
  expect(s.localhost.close).toHaveBeenCalledExactlyOnceWith(7);
});

it('offers nothing for a malformed machine or session, and opens nothing for a gone peer', async () => {
  const s = localhostWindow();
  for (const [to, session] of [
    ['elsewhere', 'one'],
    [s.machine, 'one/22'],
    [s.machine, ''],
  ])
    expect(await s.win.invoke({ op: 'localhost', to, session })).toEqual({
      ok: false,
      error: 'no_access',
    });
  expect(s.localhost.offer).not.toHaveBeenCalled();
  await s.win.invoke({ op: 'localhost', to: s.machine, session: 'one' });
  const open = s.localhost.offer.mock.calls[0][3];
  s.replacePeer();
  expect(s.localhost.close).toHaveBeenCalledWith(7);
  await expect(open(5173)).rejects.toMatchObject({ code: 'machine_offline' });
  s.win.close();
});

it("passes each of the Cloud's notices to the window once, in order, also after a new peer", () => {
  const s = setup();
  const heard: NetworkEvent[] = [];
  s.client.onEvent((event) => heard.push(event));
  const offline: NetworkEvent = { t: 'presence', machine: s.machine, online: false, at: 1 };
  const changed: NetworkEvent = { t: 'access', revision: 2 };
  s.notice(offline);
  s.replacePeer();
  s.notice(changed);
  expect(heard).toEqual([offline, changed]);
});
