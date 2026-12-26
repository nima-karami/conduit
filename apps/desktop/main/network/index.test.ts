import { afterEach, expect, it, vi } from 'vitest';
import { createDesktopKeys } from './desktop-keys';
import { createDesktopNetwork } from './index';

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
    await keys.create('client');
    const device = crypto.randomUUID();
    await keys.adopt(device);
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
