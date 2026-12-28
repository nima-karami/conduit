import { randomUUID } from 'node:crypto';
import type { Channel } from '@conduit/protocol/network/channel';
import type { NetworkEvent } from '@conduit/protocol/network/directory';
import type { DeviceCertificate } from '@conduit/protocol/network/identity';
import type { NetworkPeer } from '@conduit/protocol/network/peer';
import { expect, it, vi } from 'vitest';
import type { ChannelHandler } from './accept';
import { createSessionRelay } from './relay';

const key = { kty: 'EC', crv: 'P-256', x: 'A'.repeat(43), y: 'B'.repeat(43) } as const;
const certificate: DeviceCertificate = {
  iss: 'https://cloud.test',
  sub: randomUUID(),
  person: randomUUID(),
  kind: 'client',
  sign: key,
  encrypt: key,
  iat: 0,
  exp: Date.now() + 86400000,
  serial: randomUUID(),
};

it('only newer access notices refresh the directory, and sign-out detaches all listeners and closes the relay', async () => {
  const device = randomUUID();
  const events = new Set<(event: NetworkEvent) => void>();
  const states = new Set<() => void>();
  const peer: NetworkPeer = {
    device,
    open: vi.fn(),
    accept: vi.fn(),
    onEvent: (cb) => {
      events.add(cb);
      return () => events.delete(cb);
    },
    onState: (cb) => {
      states.add(cb);
      return () => states.delete(cb);
    },
    state: () => 'online',
    close: vi.fn(async () => {}),
  };
  const access = {
    decide: vi.fn(),
    apply: vi.fn(),
    onChanged: vi.fn(),
    ownerTimer: () => undefined,
    requireRevision: (revision: number) => revision > 8,
    close: vi.fn(),
    revoked: vi.fn(),
    revokedKnown: Promise.resolve(),
    blocked: () => null,
    reaches: () => true,
    sees: () => true,
    refresh: vi.fn(),
  };
  const heartbeat = {
    start: vi.fn(),
    changed: vi.fn(),
    accessChanged: vi.fn(),
    asksChanged: vi.fn(),
    online: vi.fn(),
    close: vi.fn(),
  };
  const terminal = { open: vi.fn(), close: vi.fn() };
  const signedOut = vi.fn();
  const relay = createSessionRelay({
    peer,
    access,
    heartbeat,
    terminal,

    settings: { call: vi.fn() },
    signedOut,
    resolve: vi.fn(),
    open: vi.fn(),
    ownPort: vi.fn(),
    dropped: vi.fn(),
  });
  expect(peer.accept).toHaveBeenCalledOnce();
  expect(heartbeat.start).toHaveBeenCalledOnce();
  for (const cb of events) {
    cb({ t: 'access', revision: 7 });
    cb({ t: 'access', revision: 9 });
  }
  expect(heartbeat.accessChanged).toHaveBeenCalledOnce();
  for (const cb of states) cb();
  expect(heartbeat.online).toHaveBeenCalledOnce();
  for (const cb of events) cb({ t: 'signed-out' });
  expect(signedOut).toHaveBeenCalledOnce();
  await relay.close();
  expect(terminal.close).toHaveBeenCalledOnce();
  expect(heartbeat.close).toHaveBeenCalledOnce();
  expect(access.close).toHaveBeenCalledOnce();
  expect(peer.close).toHaveBeenCalledOnce();
  expect(events.size + states.size).toBe(0);
});
it("holds a machine's own calls, and lets the workbench hold its work", async () => {
  let accepted: Parameters<NetworkPeer['accept']>[0] = () => {};
  const device = randomUUID();
  const peer: NetworkPeer = {
    device,
    open: vi.fn(),
    accept: (cb) => {
      accepted = cb;
    },
    onEvent: () => () => {},
    onState: () => () => {},
    state: () => 'online',
    close: vi.fn(async () => {}),
  };
  let finish = (_value: { ok: true; value: undefined }) => {};
  const updating = new Promise<{ ok: true; value: undefined }>((resolve) => {
    finish = resolve;
  });
  let watcher = () => {};
  let allowed = true;
  const decide = () =>
    allowed
      ? { ok: true as const, files: 'owner' as const }
      : { ok: false as const, error: 'no_access' as const };
  const hanging: ChannelHandler['handle'] = async (_frame, _who, _files, hold) =>
    hold(new Promise(() => {}));
  const handle = vi.fn(hanging);
  createSessionRelay({
    peer,
    access: {
      decide,
      apply: vi.fn(),
      onChanged: (cb: () => void) => {
        watcher = cb;
        return () => {};
      },
      ownerTimer: () => undefined,
      requireRevision: () => false,
      close: vi.fn(),
      revoked: vi.fn(),
      revokedKnown: Promise.resolve(),
      blocked: () => null,
      reaches: () => allowed,
      sees: () => allowed,
      refresh: vi.fn(),
    },
    heartbeat: {
      start: vi.fn(),
      changed: vi.fn(),
      accessChanged: vi.fn(),
      asksChanged: vi.fn(),
      online: vi.fn(),
      close: vi.fn(),
    },
    terminal: { open: vi.fn(), close: vi.fn() },
    settings: { call: () => updating },
    signedOut: vi.fn(),
    resolve: () => [],
    open: () => ({ handle, restrict: vi.fn(), dispose: vi.fn() }),
    ownPort: vi.fn(),
    dropped: vi.fn(),
  });
  let deliver: Parameters<Channel['onMessage']>[0] = () => {};
  let closed: Parameters<Channel['onClose']>[0] = () => {};
  const send = vi.fn(async (_text: string) => {});
  const close = vi.fn<Channel['close']>((error) => closed(error ?? null));
  accepted(certificate, {
    kind: 'rpc',
    name: 'workbench',
    connectionId: '',
    onMessage: (cb) => {
      deliver = cb;
    },
    onClose: (cb) => {
      closed = cb;
    },
    mayStillSend: () => {},
    send,
    close,
  });
  const update = randomUUID();
  await deliver(JSON.stringify({ id: update, call: 'machine.update', args: ['2.0.0'] }));
  const cancel = { id: randomUUID(), call: 'folders.cancelSearch', args: [{ id: 'one' }] };
  await deliver(JSON.stringify(cancel));
  expect(handle).toHaveBeenCalledOnce();
  finish({ ok: true, value: undefined });
  await vi.waitFor(() => expect(send).toHaveBeenCalledOnce());
  expect(JSON.parse(send.mock.calls[0][0])).toMatchObject({ id: update, ok: true });
  await deliver(
    JSON.stringify({
      ...cancel,
      id: randomUUID(),
      call: 'folders.list',
      args: [{ path: null, hidden: false }],
    }),
  );
  allowed = false;
  watcher();
  expect(close).toHaveBeenCalledWith('no_access');
});
