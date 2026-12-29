import { expect, it, vi } from 'vitest';

const callbacks = vi.hoisted(() => new Set<(msg: unknown, machine: string | null) => void>());
vi.mock('../bridge', () => ({
  subscribe: (cb: Parameters<typeof callbacks.add>[0]) => callbacks.add(cb),
  post: vi.fn(),
}));
it('unions timers, asks and requests without announcing false cancellations', async () => {
  const timers = await import('../messages/timer-store');
  const asks = await import('../requests/mcp-ask-store');
  const mcp = await import('../messages/use-conduit-mcp');
  const event = vi.fn();
  timers.subscribeTimerEvents(event);
  const machine = crypto.randomUUID();
  for (const id of [null, machine]) {
    for (const cb of callbacks) {
      cb({ type: 'timer:state', schedules: [{ id }], jobs: [], offer: null }, id);
      cb({ type: 'mcp:asksSnapshot', asks: [{ askId: id }] }, id);
      cb(
        {
          type: 'mcp:state',
          state: {
            requests: { open: [{ id }], ended: [] },
            sessions: {},
            threads: [],
            attention: [],
            youUnreadByThread: [],
            switchable: [],
            awaitingApproval: [],
          },
        },
        id,
      );
    }
  }
  const counts = () => [
    timers.getTimerSnapshot().schedules.length,
    asks.getAsksSnapshot().length,
    mcp.getRequestsSnapshot()?.open.length,
  ];
  expect(counts()).toEqual([2, 2, 2]);
  expect(event).not.toHaveBeenCalled();
  const { machineStatus } = await import('./machine-store');
  machineStatus(machine, 'offline');
  expect(counts()).toEqual([2, 2, 2]);
  expect(asks.getAsksSnapshot()[1].stale).toBe(true);
  expect(timers.getTimerSnapshot().stale?.has(machine)).toBe(true);
  machineStatus(machine, 'removed');
  expect(counts()).toEqual([1, 1, 1]);
});

it('leaves out what a machine that is gone for now had quiet, and says whom it knows', async () => {
  const mcp = await import('../messages/use-conduit-mcp');
  const { machineStatus } = await import('./machine-store');
  const machine = crypto.randomUUID();
  const state = (quiet: object) => ({
    type: 'mcp:state',
    state: {
      requests: { open: [], ended: [] },
      sessions: {},
      threads: [],
      attention: [],
      youUnreadByThread: [],
      switchable: [],
      awaitingApproval: [],
      quiet: { sessions: quiet, threads: {} },
    },
  });
  for (const cb of callbacks) {
    cb(state({ here: 'muted' }), null);
    cb(state({ there: 'muted' }), machine);
  }
  expect(mcp.getQuietMachines()).toContain(machine);
  expect(mcp.getQuietSnapshot()?.sessions).toMatchObject({ there: 'muted' });
  machineStatus(machine, 'offline');
  expect(mcp.getQuietMachines()).not.toContain(machine);
  expect(mcp.getQuietSnapshot()?.sessions).not.toHaveProperty('there');
  expect(mcp.getQuietSnapshot()?.sessions).toMatchObject({ here: 'muted' });
});
