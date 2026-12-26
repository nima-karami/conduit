import { randomUUID } from 'node:crypto';
import type { NetworkEvent } from '@conduit/protocol/network/directory';
import { expect, it, onTestFinished, vi } from 'vitest';
import { createNetworkView } from './network-view';

const owner = randomUUID();
const network = (name: string) => ({ id: randomUUID(), name, owner });
type Changed = Extract<NetworkEvent, { t: 'directory' }>;
function change(from: number, to: number, over: Partial<Changed> = {}): Changed {
  const removed = { machines: [], sessions: [], spaces: [], people: [], networks: [] };
  return { t: 'directory', from, to, changed: {}, removed, ...over };
}
function setup(reachable = true) {
  vi.useFakeTimers();
  onTestFinished(() => {
    vi.useRealTimers();
  });
  const mine = network('Mine');
  const cloud = { revision: 5, networks: [mine] };
  const answer = async () => {
    const { revision, networks } = cloud;
    const lists = { machines: [], sessions: [], connections: [], spaces: [], people: [] };
    return { ok: true as const, value: { me: owner, revision, networks: [...networks], ...lists } };
  };
  const read = vi.fn<Parameters<typeof createNetworkView>[0]['read']>(answer);
  if (!reachable) read.mockResolvedValueOnce({ ok: false, error: 'cloud_unreachable' });
  let event = (_event: NetworkEvent) => {};
  let moved = () => {};
  let state: 'online' | 'offline' = 'offline';
  const changed = vi.fn();
  const view = createNetworkView({
    read,
    peer: {
      state: () => state,
      onEvent(cb) {
        event = cb;
        return () => {};
      },
      onState(cb) {
        moved = cb;
        return () => {};
      },
    },
    changed,
  });
  onTestFinished(() => view.close());
  return {
    view,
    read,
    cloud,
    mine,
    changed,
    answer,
    event: (e: NetworkEvent) => event(e),
    go(next: typeof state) {
      state = next;
      moved();
    },
    settle: () => vi.advanceTimersByTimeAsync(0),
  };
}

it('says the networks are unknown until the Cloud has answered, and keeps them while it is away', async () => {
  const s = setup(false);
  expect(s.view.networks()).toBeNull();
  await s.settle();
  expect(s.view.networks()).toBeNull();
  await vi.advanceTimersByTimeAsync(2000);
  expect(s.view.networks()).toEqual([s.mine]);
  expect(s.changed).toHaveBeenCalledOnce();
  s.read.mockRejectedValue(Error('offline'));
  s.go('offline');
  s.go('online');
  await vi.advanceTimersByTimeAsync(5000);
  expect(s.view.networks()).toEqual([s.mine]);
});
it('follows what the Cloud says moved, and asks again only when it missed something', async () => {
  const s = setup();
  await s.settle();
  const other = network('Other');
  s.event(change(5, 6, { changed: { networks: [other] } }));
  expect(s.view.networks()).toEqual([s.mine, other]);
  s.event(change(6, 7, { changed: { networks: [{ ...s.mine, name: 'Renamed' }] } }));
  expect(s.view.networks()).toEqual([{ ...s.mine, name: 'Renamed' }, other]);
  s.event(change(7, 8, { removed: { ...change(0, 0).removed, networks: [other.id] } }));
  expect(s.view.networks()).toEqual([{ ...s.mine, name: 'Renamed' }]);
  // An old one says nothing new.
  s.event(change(5, 6, { changed: { networks: [other] } }));
  await s.settle();
  expect(s.view.networks()).toHaveLength(1);
  expect(s.read).toHaveBeenCalledOnce();
  Object.assign(s.cloud, { revision: 12, networks: [] });
  s.event(change(11, 12));
  await s.settle();
  expect(s.view.networks()).toEqual([]);
  expect(s.read).toHaveBeenCalledTimes(2);
});
it('an answer older than what an event already said changes nothing', async () => {
  const s = setup();
  await s.settle();
  let finish = () => {};
  const late = await s.answer();
  s.read.mockImplementationOnce(async () => {
    await new Promise<void>((resolve) => {
      finish = resolve;
    });
    return late;
  });
  s.event(change(9, 10));
  await s.settle();
  const other = network('Other');
  s.event(change(5, 11, { changed: { networks: [other] } }));
  Object.assign(s.cloud, { revision: 11, networks: [s.mine, other] });
  finish();
  await s.settle();
  expect(s.view.networks()).toEqual([s.mine, other]);
});
it('asks again on coming online, when the Cloud may have started over', async () => {
  const s = setup();
  await s.settle();
  Object.assign(s.cloud, { revision: 1, networks: [] });
  s.go('online');
  await s.settle();
  expect(s.view.networks()).toEqual([]);
});
it('stops asking once it is closed', async () => {
  const s = setup(false);
  await s.settle();
  expect(vi.getTimerCount()).toBe(1);
  s.view.close();
  expect(vi.getTimerCount()).toBe(0);
  s.go('online');
  await s.settle();
  expect(s.read).toHaveBeenCalledOnce();
});

it('cancels a delayed retry when the relay comes back', async () => {
  const s = setup(false);
  await s.settle();
  s.go('online');
  await s.settle();
  expect(s.view.networks()).toEqual([s.mine]);
  expect(s.read).toHaveBeenCalledTimes(2);
});
it('replaces a stalled read on reconnect and ignores its eventual reply', async () => {
  const s = setup();
  await s.settle();
  const old = await s.answer();
  const slow = Promise.withResolvers<typeof old>();
  s.read.mockImplementationOnce(() => slow.promise);
  s.go('online');
  const stale = s.read.mock.calls.at(-1)?.[0];
  s.cloud.networks = [];
  s.go('offline');
  s.go('online');
  await s.settle();
  expect(stale?.aborted).toBe(true);
  expect(s.view.networks()).toEqual([]);
  slow.resolve(old);
  await s.settle();
  expect(s.view.networks()).toEqual([]);
});
