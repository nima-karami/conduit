import type { Channel } from '@conduit/protocol/network/channel';
import type { DeviceKeys } from '@conduit/protocol/network/identity';
import type { NetworkPeer } from '@conduit/protocol/network/peer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createLatePeer, LOAD_AGAIN_MS } from './late-peer';

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

const settle = () => vi.advanceTimersByTimeAsync(0);
function real() {
  const heard: { state?: () => void; accept?: unknown; event?: unknown } = {};
  let state: ReturnType<NetworkPeer['state']> = 'connecting';
  const peer = {
    device: 'browser',
    state: () => state,
    open: vi.fn(async () => ({}) as Channel),
    accept: vi.fn((listener: unknown) => {
      heard.accept = listener;
    }),
    onEvent: vi.fn((listener: unknown) => {
      heard.event = listener;
      return () => {
        heard.event = undefined;
      };
    }),
    onState: vi.fn((listener: () => void) => {
      heard.state = listener;
      return () => {
        heard.state = undefined;
      };
    }),
    close: vi.fn(async () => {}),
  } satisfies NetworkPeer;
  return {
    peer,
    heard,
    become(next: typeof state) {
      state = next;
      heard.state?.();
    },
  };
}
const options = (signal?: AbortSignal) => ({
  origin: 'http://127.0.0.1',
  keys: { id: 'browser' } as DeviceKeys,
  certificate: async () => '',
  cloudKeys: async () => ({ keys: [] }),
  signal,
});

it('is connecting while its code loads, then is the real one with what was asked before', async () => {
  const { peer, heard, become } = real();
  const connect = vi.fn(() => peer);
  let loaded: (value: typeof connect) => void = () => {};
  const late = createLatePeer(
    () => new Promise<typeof connect>((done) => (loaded = done)),
    options(),
    async () => {},
  );
  const accept = vi.fn();
  const event = vi.fn();
  const changed = vi.fn();
  late.accept(accept);
  const offEvent = late.onEvent(event);
  late.onState(changed);
  expect([late.device, late.state()]).toEqual(['browser', 'connecting']);
  const opening = late.open('machine', 'rpc', '');
  loaded(connect);
  await settle();
  expect(heard.accept).toBe(accept);
  await opening;
  expect(peer.open).toHaveBeenCalledWith('machine', 'rpc', '');
  become('online');
  expect(late.state()).toBe('online');
  expect(changed).toHaveBeenCalled();
  expect(heard.event).toBe(event);
  offEvent();
  expect(heard.event).toBeUndefined();
});

it('is offline when its code does not load, and loads again by itself and when asked', async () => {
  const { peer } = real();
  const load = vi.fn(async () => {
    if (load.mock.calls.length < 3) throw new Error('no network');
    return () => peer;
  });
  const late = createLatePeer(load, options(), async () => {});
  const changed = vi.fn();
  late.onState(changed);
  await expect(late.open('machine', 'rpc', '')).rejects.toMatchObject({
    code: 'cloud_unreachable',
  });
  expect(late.state()).toBe('offline');
  expect(changed).toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(LOAD_AGAIN_MS);
  expect(load).toHaveBeenCalledTimes(2);
  late.retry();
  await settle();
  expect(load).toHaveBeenCalledTimes(3);
  expect(late.state()).toBe('connecting');
  late.retry();
  await vi.advanceTimersByTimeAsync(LOAD_AGAIN_MS);
  expect(load).toHaveBeenCalledTimes(3);
});

it('a person who asks starts the page over, as a browser remembers what failed to download', async () => {
  const startOver = vi.fn(async () => {});
  const { peer } = real();
  let down = true;
  const load = async () => {
    if (down) throw new Error('no network');
    return () => peer;
  };
  const late = createLatePeer(load, options(), startOver);
  late.retry();
  expect(startOver).not.toHaveBeenCalled();
  await settle();
  late.retry();
  expect(startOver).toHaveBeenCalledTimes(1);
  down = false;
  await vi.advanceTimersByTimeAsync(LOAD_AGAIN_MS);
  late.retry();
  expect(startOver).toHaveBeenCalledTimes(1);
});

it('asks once at a time', async () => {
  const load = vi.fn(() => new Promise<never>(() => {}));
  const late = createLatePeer(load, options(), async () => {});
  late.retry();
  late.retry();
  await settle();
  expect(load).toHaveBeenCalledTimes(1);
});

it('connects nothing after it was closed, and stops trying', async () => {
  const { peer } = real();
  const connect = vi.fn(() => peer);
  let loaded: (value: typeof connect) => void = () => {};
  const late = createLatePeer(
    () => new Promise<typeof connect>((done) => (loaded = done)),
    options(),
    async () => {},
  );
  await late.close();
  loaded(connect);
  await settle();
  expect(connect).not.toHaveBeenCalled();
  const load = vi.fn(async () => Promise.reject(new Error('no network')));
  const abort = new AbortController();
  createLatePeer(load, options(abort.signal), async () => {});
  await settle();
  abort.abort();
  await vi.advanceTimersByTimeAsync(LOAD_AGAIN_MS * 3);
  expect(load).toHaveBeenCalledTimes(1);
});
