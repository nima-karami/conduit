import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ConnectNetworkPeer } from '@conduit/protocol/network/peer';
import { afterEach, expect, it, onTestFinished, vi } from 'vitest';
import { createDesktopKeys, IdentityStorageUnavailable } from './desktop-keys';
import { createDesktopNetwork } from './index';
import { removalStore } from './removal';

afterEach(() => vi.unstubAllGlobals());
it('registers the protocol without contacting the Cloud on a signed-out start', async () => {
  const fetch = vi.fn();
  vi.stubGlobal('fetch', fetch);
  const register = vi.fn(() => true);
  const connect = vi.fn();
  const unsubscribe = vi.fn();
  const desktop = await createDesktopNetwork({
    origin: 'http://127.0.0.1',
    version: '1',
    system: 'linux',
    keys: createDesktopKeys({ storage: null, file: 'unused' }),
    connect,
    open: vi.fn(),
    focus: vi.fn(),
    register,
    onOpenUrl: () => unsubscribe,
    engine: {
      'network.state': vi.fn(),
      'network.adopt': vi.fn(),
      'network.leave': vi.fn(),
      'network.join': vi.fn(),
    },
  });
  expect(register).toHaveBeenCalledWith('conduit');
  expect(desktop.status()).toMatchObject({
    state: 'signed-out',
    origin: 'http://127.0.0.1',
  });
  expect(fetch).not.toHaveBeenCalled();
  expect(connect).not.toHaveBeenCalled();
  await desktop.close();
  expect(unsubscribe).toHaveBeenCalledTimes(1);
});

it.each(['slow', 'failed', 'refused', 'cancelled'])(
  'returns before a %s engine and retries without restarting',
  async (mode) => {
    const keys = createDesktopKeys({ storage: null, file: 'unused' });
    const device = crypto.randomUUID();
    await keys.adopt(device, await keys.create('client'));
    const state = vi.fn().mockResolvedValue({ ok: true, value: { state: 'signed_out' } });
    if (mode === 'slow') state.mockReturnValueOnce(new Promise(() => {}));
    else state.mockRejectedValueOnce(Error('unavailable'));
    const connect = vi.fn(() => ({
      device,
      state: () => 'online' as const,
      open: vi.fn(),
      accept: vi.fn(),
      close: vi.fn(),
      onState: vi.fn(),
      onEvent: vi.fn(),
    }));
    vi.useFakeTimers();
    try {
      const desktop = createDesktopNetwork({
        origin: 'http://127.0.0.1',
        version: '1',
        system: 'linux',
        keys,
        connect,
        open: vi.fn(),
        focus: vi.fn(),
        register: () => true,
        onOpenUrl: () => vi.fn(),
        engine: {
          'network.state': state,
          'network.adopt': vi.fn(),
          'network.leave': vi.fn(),
          'network.join': vi.fn(),
        },
      });
      expect(desktop.status().connection).toBe('offline');
      await vi.advanceTimersByTimeAsync(0);
      if (mode === 'cancelled' || mode === 'refused') {
        expect(vi.getTimerCount()).toBe(1);
        vi.stubGlobal('fetch', async () =>
          Response.json({ ok: false, error: mode === 'refused' ? 'no_access' : 'signed_out' }),
        );
        if (mode === 'cancelled') await desktop.signOut();
        else
          expect(await desktop.cloud.call('GET directory')).toEqual({
            ok: false,
            error: 'no_access',
          });
        await vi.advanceTimersByTimeAsync(0);
        expect(desktop.status().state).toBe('signed-out');
        expect(await keys.load()).toBeNull();
        expect(vi.getTimerCount()).toBe(0);
        await desktop.close();
        return;
      }
      if (mode === 'failed') expect(desktop.status().failure).toBe('machine_offline');
      await vi.advanceTimersByTimeAsync(20000);
      if (mode === 'slow') expect(desktop.status().failure).toBe('machine_offline');
      await vi.advanceTimersByTimeAsync(10000);
      expect(desktop.status()).toMatchObject({
        state: 'signed-in',
        connection: 'online',
        failure: null,
      });
      expect(connect).toHaveBeenCalledTimes(1);
      const peer = connect.mock.results[0].value;
      peer.onEvent.mock.calls[0][0]({ t: 'signed-out' });
      await vi.advanceTimersByTimeAsync(0);
      expect(desktop.status().state).toBe('signed-out');
      expect(desktop.peer()).toBeUndefined();
      expect(await keys.load()).toBeNull();
      await desktop.close();
    } finally {
      vi.useRealTimers();
    }
  },
);

/** A signed-in computer whose keychain is not ready when the app starts. */
async function unreadable(system: 'linux' | 'darwin', computer?: 'silent' | 'being removed') {
  vi.useFakeTimers();
  onTestFinished(() => {
    vi.useRealTimers();
  });
  const keys = createDesktopKeys({ storage: null, file: 'unused' });
  const { id } = await keys.adopt(crypto.randomUUID(), await keys.create('client'));
  const read = keys.load;
  const origin = 'http://127.0.0.1';
  const machine = crypto.randomUUID();
  const person = crypto.randomUUID();
  const dir = await mkdtemp(join(tmpdir(), 'conduit-removal-'));
  onTestFinished(() => rm(dir, { recursive: true, force: true }));
  const removalFile = join(dir, 'pending');
  if (computer === 'being removed')
    await removalStore(removalFile).save({ origin, machine, person, client: id, step: 'leave' });
  const leave = vi.fn(async () => {
    joined = false;
    return { ok: true as const, value: undefined };
  });
  let joined = computer === 'being removed';
  const load = vi.spyOn(keys, 'load').mockRejectedValue(new IdentityStorageUnavailable());
  const clear = vi.spyOn(keys, 'clear');
  const open = vi.fn();
  const connect = vi.fn(() => ({
    device: id,
    state: () => 'online' as const,
    open: vi.fn(),
    accept: vi.fn(),
    close: vi.fn(),
    onState: vi.fn(),
    onEvent: vi.fn(),
  }));
  const desktop = createDesktopNetwork({
    origin,
    removalFile: computer && removalFile,
    version: '1',
    system,
    keys,
    connect,
    open,
    focus: vi.fn(),
    register: () => true,
    onOpenUrl: () => vi.fn(),
    engine: {
      'network.state': vi.fn(async () => {
        if (computer === 'silent') await new Promise(() => {});
        return {
          ok: true as const,
          value: joined
            ? { state: 'connected' as const, origin, machine, person }
            : { state: 'signed_out' as const },
        };
      }),
      'network.adopt': vi.fn(),
      'network.leave': leave,
      'network.join': vi.fn(),
    },
  });
  onTestFinished(() => desktop.close());
  await vi.waitFor(() =>
    expect(desktop.status()).toMatchObject({ state: 'signed-out', failure: 'identity_storage' }),
  );
  return { desktop, connect, open, clear, load, leave, ready: () => load.mockImplementation(read) };
}
it.each([
  ['by itself', 'linux', () => vi.advanceTimersByTimeAsync(30_000)],
  ['when the computer is unlocked', 'darwin', (d) => d.resumed()],
  ['when the person presses Sign in, without a new sign-in', 'darwin', (d) => d.start()],
] as [string, 'linux' | 'darwin', (d: ReturnType<typeof createDesktopNetwork>) => unknown][])(
  'is signed in again %s once the keychain can be read',
  async (_how, system, act) => {
    const s = await unreadable(system);
    s.ready();
    await act(s.desktop);
    await vi.advanceTimersByTimeAsync(1);
    expect(s.desktop.status()).toMatchObject({ state: 'signed-in', failure: null });
    expect(s.connect).toHaveBeenCalledOnce();
    expect(s.open).not.toHaveBeenCalled();
    expect(s.clear).not.toHaveBeenCalled();
  },
);
it('tells the connection that the computer woke up, for as long as there is one', async () => {
  const s = await unreadable('linux');
  s.ready();
  await s.desktop.start();
  await vi.advanceTimersByTimeAsync(1);
  const [[options]] = s.connect.mock.calls as unknown as [[Parameters<ConnectNetworkPeer>[0]]];
  const wake = vi.fn();
  const off = options.onNetworkChange?.(wake);
  s.desktop.resumed();
  expect(wake).toHaveBeenCalledOnce();
  off?.();
  s.desktop.resumed();
  expect(wake).toHaveBeenCalledOnce();
});
it('does not go on asking a Mac for its keychain by itself', async () => {
  const s = await unreadable('darwin');
  const asked = s.load.mock.calls.length;
  await vi.advanceTimersByTimeAsync(600_000);
  expect(s.load).toHaveBeenCalledTimes(asked);
});
it('Sign in that finds the key also goes on with the removal that waited for it', async () => {
  const s = await unreadable('darwin', 'being removed');
  vi.stubGlobal('fetch', async () => Response.json({ ok: false, error: 'cloud_unreachable' }));
  s.ready();
  await s.desktop.start();
  expect(s.leave).toHaveBeenCalledOnce();
  expect(s.open).not.toHaveBeenCalled();
  expect(s.desktop.status().state).toBe('signed-out');
  expect(s.connect).not.toHaveBeenCalled();
});
it('goes on looking for the key after a sign-in that was given up', async () => {
  const s = await unreadable('linux', 'silent');
  void s.desktop.start();
  await vi.waitFor(() => expect(s.desktop.status().state).toBe('starting'));
  await vi.advanceTimersByTimeAsync(31_000);
  await s.desktop.cancel();
  expect(s.desktop.status().state).toBe('signed-out');
  s.ready();
  await vi.advanceTimersByTimeAsync(30_000);
  expect(s.desktop.status().state).toBe('signed-in');
});
