import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createNeedsCounts } from '../../electron/needs-counts';
import type { NetworkState } from '../../src/contracts/network-state';
import { TRAY_LIMITS, type TrayCounts } from '../../src/contracts/tray-protocol';

const STARTING = { running: 0, needsYou: 0, health: 'starting', stopping: null };
const busy = { id: 'a', status: 'running', busy: true } as const;
const waiting = { id: 'b', status: 'running', needsAttention: true } as const;
const quiet = { requests: { open: [] }, waitingAsks: 0 };

/** One linked machine with an agent that is blocked and has no request of its own. */
const network = (alertsMuted: boolean): NetworkState => {
  const state: unknown = {
    machines: [{ machine_id: 'm', state: 'up' }],
    links: [
      {
        machineId: 'm',
        trust: 'own',
        transport: 'ssh',
        alertsMuted,
        snapshot: {
          requests: [],
          sessions: [
            { handle: 'x-1', status: 'running', attention: { attentionReason: 'blocked' } },
          ],
        },
      },
    ],
  };
  return state as NetworkState;
};

function setup() {
  const published: TrayCounts[] = [];
  const counts = createNeedsCounts({
    publish: (c) => published.push(c),
    setTimer: (fn, ms) => setTimeout(fn, ms),
    clearTimer: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
  });
  const settle = () => vi.advanceTimersByTime(TRAY_LIMITS.countsCoalesceMs);
  const snapshot = () => {
    counts.connection('connected');
    counts.health('ready');
    counts.sessions([busy, waiting]);
    counts.needs(quiet);
  };
  return { counts, published, settle, snapshot };
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('needs counts', () => {
  it('says starting until every input of the first snapshot is in', () => {
    const { counts, published, settle } = setup();
    expect(published).toEqual([STARTING]);
    counts.connection('connecting');
    counts.connection('connected');
    counts.health('ready');
    counts.sessions([busy, waiting]);
    settle();
    expect(published).toEqual([STARTING]);
    counts.needs(quiet);
    settle();
    expect(published.slice(1)).toEqual([
      { running: 2, needsYou: 1, health: 'ready', stopping: null },
    ]);
  });

  it('joins a burst into one update, and stays silent when nothing changed', () => {
    const { counts, published, settle, snapshot } = setup();
    snapshot();
    settle();
    published.length = 0;
    counts.sessions([busy]);
    counts.needs({ ...quiet, waitingAsks: 1 });
    counts.needs({ ...quiet, waitingAsks: 2 });
    expect(published).toEqual([]);
    settle();
    expect(published).toEqual([{ running: 1, needsYou: 2, health: 'ready', stopping: null }]);
    counts.sessions([busy]);
    settle();
    expect(published).toHaveLength(1);
  });

  it('is not put off by a steady stream of events', () => {
    const { counts, published, snapshot } = setup();
    snapshot();
    for (let i = 0; i < 10; i++) {
      vi.advanceTimersByTime(TRAY_LIMITS.countsCoalesceMs / 5);
      counts.sessions([busy, waiting]);
    }
    expect(published).toHaveLength(2);
  });

  it('counts agents waiting on linked machines, unless their alerts are muted', () => {
    const { counts, published, settle, snapshot } = setup();
    snapshot();
    counts.network(network(false));
    settle();
    expect(published.at(-1)).toMatchObject({ needsYou: 2 });
    counts.network(network(true));
    settle();
    expect(published.at(-1)).toMatchObject({ needsYou: 1 });
  });

  it.each(['degraded', 'unavailable'] as const)('passes on a service that is %s', (health) => {
    const { counts, published, settle, snapshot } = setup();
    snapshot();
    counts.health(health);
    settle();
    expect(published.at(-1)).toMatchObject({ running: 2, health });
  });

  it.each(['reconnecting', 'connecting', 'unavailable', 'stopped', 'downgrade'] as const)(
    'keeps the last counts and says unavailable at once when the connection turns %s',
    (state) => {
      const { counts, published, settle, snapshot } = setup();
      snapshot();
      settle();
      counts.sessions([busy]);
      counts.connection(state);
      const dropped = { running: 1, needsYou: 0, health: 'unavailable', stopping: null };
      expect(published.slice(2)).toEqual([dropped]);
      counts.connection('connecting');
      counts.connection('connected');
      counts.health('ready');
      settle();
      expect(published.slice(2)).toEqual([dropped]);
      counts.sessions([busy]);
      counts.needs(quiet);
      settle();
      expect(published.at(-1)).toEqual({ ...dropped, health: 'ready' });
    },
  );

  it.each(['sessions', 'needs'] as const)(
    'waits for the new %s after a reconnect, not the ones from before the drop',
    (late) => {
      const { counts, published, settle, snapshot } = setup();
      snapshot();
      settle();
      counts.connection('reconnecting');
      const before = published.length;
      counts.connection('connected');
      counts.health('ready');
      if (late === 'sessions') counts.needs(quiet);
      else counts.sessions([busy]);
      settle();
      expect(published).toHaveLength(before);
    },
  );

  it('says unavailable when the service never came up', () => {
    const { counts, published } = setup();
    counts.connection('connecting');
    counts.connection('unavailable');
    expect(published.at(-1)).toEqual({ ...STARTING, health: 'unavailable' });
  });

  it('publishes nothing after dispose, not even a drop', () => {
    const { counts, published, settle, snapshot } = setup();
    snapshot();
    counts.dispose();
    settle();
    counts.connection('unavailable');
    snapshot();
    settle();
    expect(published).toEqual([STARTING]);
  });
});
