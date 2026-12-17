import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createRemoteAttention,
  REMOTE_ATTENTION_MERGE_MS,
} from '../../server/network/remote-attention';
import type { MonitorSession, MonitorSnapshot } from '../../src/contracts/link-protocol';
import type { ServerEvents } from '../../src/contracts/server-protocol';

const machineId = 'awby';
const session = (completions = 0, blocked = false): MonitorSession => ({
  sessionId: 'build-id',
  handle: 'build-handle',
  label: 'build',
  agent: 'codex',
  presence: 'idle',
  messaging: 'connected',
  messageable: true,
  notices: 'typed',
  home: '/repo',
  roots: [],
  attention: { attentionReason: blocked ? 'blocked' : null, completions },
  completions,
  limit: null,
  status: 'running',
});

const request = (requestId = 'one', sessionHandle: string | null = 'build-handle') => ({
  requestId,
  sessionHandle,
  type: 'confirm',
  summary: 'agent supplied text',
  createdAt: '2026-12-16T00:00:00Z',
});

function setup() {
  const events: ServerEvents['remote.attention'][] = [];
  const machine = { name: 'Awby', muted: false };
  const attention = createRemoteAttention({
    now: Date.now,
    machine: (id) => (id === machineId ? machine : null),
    emit: (e) => events.push(e),
  });
  const snapshot = (
    agent = session(),
    requests: MonitorSnapshot['requests'] = [],
    id = machineId,
  ) => attention.snapshot(id, { sessions: [agent], requests });
  snapshot();
  return { attention, snapshot, machine, events };
}

describe('remote attention edges', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('baselines old completions, blocks and requests on connect and reconnect', () => {
    const { attention, snapshot, events } = setup();
    attention.forget(machineId);
    snapshot(session(3, true), [request()]);
    vi.runAllTimers();
    expect(events).toEqual([]);
    attention.linkChanged(machineId);
    snapshot(session(9, true), [request('after-reconnect')]);
    vi.runAllTimers();
    expect(events).toEqual([]);
    snapshot(session(10, true), [request('after-reconnect')]);
    expect(events).toHaveLength(1);
  });

  it('more completions raise one run-end and a falling counter re-baselines', () => {
    const { snapshot, events } = setup();
    snapshot(session(2));
    snapshot(session(2));
    snapshot(session(1));
    expect(events).toEqual([
      { machineId, sessionId: 'build-id', machineName: 'Awby', label: 'build', kind: 'run-end' },
    ]);
    snapshot(session(2));
    expect(events).toHaveLength(2);
  });

  it.each([true, false])('merges a block and a request (request first: %s)', (requestFirst) => {
    const { snapshot, events } = setup();
    snapshot(session(0, !requestFirst), requestFirst ? [request()] : []);
    vi.advanceTimersByTime(REMOTE_ATTENTION_MERGE_MS - 1);
    snapshot(session(0, true), [request()]);
    vi.advanceTimersByTime(REMOTE_ATTENTION_MERGE_MS);
    expect(events).toEqual([
      {
        machineId,
        sessionId: 'build-id',
        machineName: 'Awby',
        label: 'build',
        kind: 'needs-you',
        requestKind: 'confirm',
      },
    ]);
    snapshot(session(0, true), [request('two')]);
    expect(events).toHaveLength(2);
  });

  it('a block without a request raises needs-you after the merge window', () => {
    const { snapshot, events } = setup();
    snapshot(session(0, true));
    vi.advanceTimersByTime(REMOTE_ATTENTION_MERGE_MS);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ kind: 'needs-you' });
    expect(events[0]).not.toHaveProperty('requestKind');
  });

  it('ignores requests without a handle and controllers that dialed us', () => {
    const { snapshot, events } = setup();
    snapshot(session(), [request('no-handle', null)]);
    snapshot(session(), [], 'controller');
    snapshot(session(6, true), [request()], 'controller');
    vi.runAllTimers();
    expect(events).toEqual([]);
    snapshot(session(), [request()]);
    expect(events).toHaveLength(1);
  });

  it('tracks muted transitions without replaying them when unmuted', () => {
    const { machine, snapshot, events } = setup();
    machine.muted = true;
    snapshot(session(1, true), [request()]);
    vi.runAllTimers();
    expect(events).toEqual([]);
    machine.muted = false;
    snapshot(session(1, true), [request()]);
    expect(events).toEqual([]);
    snapshot(session(2, true), [request()]);
    expect(events).toHaveLength(1);
  });
});
