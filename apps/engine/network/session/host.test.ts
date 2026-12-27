import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import type { NetworkPeerOptions } from '@conduit/protocol/network/peer';
import { expect, it, onTestFinished, vi } from 'vitest';
import { createSessionHost } from './host';

const refresh = vi.hoisted(() => vi.fn());
vi.mock('../access/access-check', () => ({
  createAccessCheck: () => ({
    revoked: (device: string) => device === 'removed',
    onChanged: () => () => {},
    refresh,
    close: () => {},
  }),
}));
const load = vi.hoisted(() => ({ wanted: vi.fn(), close: vi.fn() }));
const capacity = vi.hoisted(() => ({ reported: vi.fn(), close: vi.fn() }));
vi.mock('./load-reports', () => ({
  createLoadReports: () => load,
  createCapacityReport: () => capacity,
}));
type Deps = Parameters<typeof createSessionHost>[0];

it('measures only when somebody looks, and not after it closed', async () => {
  const db = new DatabaseSync(':memory:');
  onTestFinished(() => db.close());
  const listeners = new Set<(event: { t: string }) => void>();
  const host = createSessionHost({
    db,
    owner: randomUUID(),
    machine: randomUUID(),
    settings: { read: () => ({ name: 'Tower', remoteAccess: true }) },
    meter: {},
    cloud: { call: async () => ({ ok: false, error: 'cloud_unreachable' }) },
    connect: () => ({
      accept: () => {},
      onEvent(listener: (event: { t: string }) => void) {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      onState: () => () => {},
      state: () => 'offline',
      close: async () => {},
    }),
    reportRefused: () => {},
    agents: () => [],
    remoteAsks: () => 0,
    sessions: () => [],
    connections: () => [],
  } as unknown as Deps);
  const hear = (t: string) => {
    for (const listener of listeners) listener({ t });
  };
  hear('requests');
  expect(load.wanted).not.toHaveBeenCalled();
  hear('load-wanted');
  expect(load.wanted).toHaveBeenCalledOnce();
  await host.close();
  expect(load.close).toHaveBeenCalledOnce();
  // No heartbeat arrived.
  expect(capacity.reported).not.toHaveBeenCalled();
  expect(capacity.close).toHaveBeenCalledOnce();
  hear('load-wanted');
  expect(load.wanted).toHaveBeenCalledOnce();
});

it('carries the last words for a moment after remote access goes off, and then nothing', async () => {
  vi.useFakeTimers();
  const db = new DatabaseSync(':memory:');
  let on = true;
  let revoked: NonNullable<NetworkPeerOptions['revoked']> = () => true;
  const deps = {
    db,
    owner: randomUUID(),
    machine: randomUUID(),
    form: 'full',
    version: '1',
    reportRefused: vi.fn(),
    settings: { read: () => ({ name: 'Tower', remoteAccess: on }) },
    cloud: { call: async () => ({ ok: false, error: 'cloud_unreachable' }) },
    connect(options: Parameters<Deps['connect']>[0]) {
      revoked = options.revoked ?? revoked;
      const off = () => () => {};
      return {
        accept: vi.fn(),
        onEvent: off,
        onState: off,
        state: () => 'offline',
        close: vi.fn(),
      };
    },
    agents: () => [],
    remoteAsks: () => 0,
    sessions: () => [],
    connections: () => [],
  };
  const host = createSessionHost(deps as unknown as Deps);
  onTestFinished(async () => {
    await host.close();
    db.close();
    vi.useRealTimers();
  });
  const heard = () => ['phone', 'removed'].map((device) => !revoked(device));
  expect(deps.reportRefused).not.toHaveBeenCalled();
  expect(heard()).toEqual([true, false]);
  on = false;
  // The first channel that closes already sends something.
  refresh.mockImplementationOnce(() => expect(heard()).toEqual([true, false]));
  host.settingsChanged();
  expect(refresh).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(9999);
  expect(heard()).toEqual([true, false]);
  await vi.advanceTimersByTimeAsync(1);
  expect(heard()).toEqual([false, false]);
  on = true;
  host.settingsChanged();
  expect(heard()).toEqual([true, false]);
});
