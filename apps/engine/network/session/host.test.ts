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
type Deps = Parameters<typeof createSessionHost>[0];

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
