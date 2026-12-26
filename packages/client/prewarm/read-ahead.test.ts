// @vitest-environment jsdom
import type { HostToWebview } from '@conduit/workspace/protocol';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { machineBack } from '../host/machine-store';
import { createReadAhead } from './read-ahead';

const bridge = vi.hoisted(() => ({
  hear: (_message: unknown, _machine: string | null) => {},
  readTree: vi.fn(),
}));
vi.mock('../bridge', () => ({
  callsOn: () => ({ readTree: bridge.readTree }),
  post: vi.fn(),
  subscribe(cb: typeof bridge.hear) {
    bridge.hear = cb;
    return () => {};
  },
  subscribeAccessLoss: () => () => {},
  subscribeAsked: () => () => {},
  subscribeSessionLoss: () => () => {},
}));
beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

const machine = '0b9f3a52-6c1d-4e7a-9a40-3f5d2c8b7e61';
const root = `machine:${machine}:/work`;
const state = { type: 'state' } as HostToWebview;

it('reads the tree of a machine that takes long to connect, also when it says late what it can do', async () => {
  const { trees, start } = createReadAhead(false);
  const reading = start({ snapshots: () => ({}), onDiff: vi.fn() });
  bridge.readTree.mockRejectedValue(Error('machine_offline'));
  reading.show([{ id: `machine:${machine}:s`, folders: [root], live: true }]);
  await vi.advanceTimersByTimeAsync(5000);
  expect(bridge.readTree).toHaveBeenCalledTimes(1);

  machineBack('another');
  await vi.advanceTimersByTimeAsync(0);
  expect(bridge.readTree).toHaveBeenCalledTimes(1);

  machineBack(machine);
  await vi.advanceTimersByTimeAsync(0);
  bridge.readTree.mockResolvedValue({ ok: true, folders: [['', 'fa.ts']], left: [] });
  bridge.hear(state, machine);
  await vi.advanceTimersByTimeAsync(0);
  expect(trees.entries(root, root)).toEqual([{ name: 'a.ts', kind: 'file' }]);

  const asked = bridge.readTree.mock.calls.length;
  for (let i = 0; i < 5; i++) bridge.hear(state, machine);
  await vi.advanceTimersByTimeAsync(20_000);
  expect(bridge.readTree.mock.calls.length - asked).toBeLessThanOrEqual(1);
  reading.stop();
});
