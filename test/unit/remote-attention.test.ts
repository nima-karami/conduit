import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createRemoteAttention,
  REMOTE_ATTENTION_MERGE_MS,
} from '../../server/network/remote-attention';
import { REQUEST_NOTICE_WINDOW_MS } from '../../src/conduit-mcp/request-notices';
import {
  type MonitorSession,
  type MonitorSnapshot,
  SESSION_DETAIL_MIN_MINOR,
} from '../../src/contracts/link-protocol';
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

function setup(peerMinor = SESSION_DETAIL_MIN_MINOR) {
  const events: ServerEvents['remote.attention'][] = [];
  const machine = { name: 'Awby', muted: false };
  const presence = { away: false };
  const attention = createRemoteAttention({
    now: Date.now,
    peerMinor: () => peerMinor,
    away: () => presence.away,
    machine: (id) => (id === machineId ? machine : null),
    emit: (e) => events.push(e),
  });
  const snapshot = (
    agent = session(),
    requests: MonitorSnapshot['requests'] = [],
    id = machineId,
  ) => attention.snapshot(id, { sessions: [agent], requests });
  snapshot();
  return { attention, snapshot, machine, events, presence };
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
    expect(events).toHaveLength(1);
    vi.advanceTimersByTime(REQUEST_NOTICE_WINDOW_MS);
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

  it('keeps a late blocked edge silent while its request is open', () => {
    const { snapshot, events } = setup();
    snapshot(session(), [request()]);
    vi.advanceTimersByTime(REMOTE_ATTENTION_MERGE_MS + 1);
    snapshot(session(0, true), [request()]);
    vi.advanceTimersByTime(REQUEST_NOTICE_WINDOW_MS);
    expect(events).toHaveLength(1);
  });

  it('groups a request burst per machine and lets urgent requests through Away', () => {
    const { snapshot, events, presence } = setup();
    presence.away = true;
    snapshot(session(), [request('default-priority')]);
    expect(events).toEqual([]);
    const urgent = Array.from({ length: 500 }, (_, index) => ({
      ...request(`urgent-${index}`),
      priority: 'urgent' as const,
    }));
    snapshot(session(), urgent);
    expect(events).toHaveLength(1);
    vi.advanceTimersByTime(REQUEST_NOTICE_WINDOW_MS);
    expect(events).toHaveLength(2);
    expect(events[1]).toMatchObject({ kind: 'needs-you', count: 499 });
  });

  it('raises a usage-limit request with a session handle', () => {
    const { snapshot, events } = setup();
    const stuck = session();
    stuck.attention.attentionReason = 'stuck';
    snapshot(stuck, [{ ...request(), type: 'choose', summary: 'agent text' }]);
    expect(events).toEqual([
      {
        machineId,
        sessionId: 'build-id',
        machineName: 'Awby',
        label: 'build',
        kind: 'needs-you',
        requestKind: 'choose',
      },
    ]);
  });

  it('keeps a stuck session silent until a legacy handleless request opens', () => {
    const { snapshot, events } = setup(SESSION_DETAIL_MIN_MINOR - 1);
    const stuck = session();
    stuck.attention.attentionReason = 'stuck';
    snapshot(stuck);
    vi.advanceTimersByTime(REMOTE_ATTENTION_MERGE_MS);
    expect(events).toEqual([]);
    snapshot(stuck, [{ ...request('old-peer', null), type: 'choose' }]);
    vi.advanceTimersByTime(REMOTE_ATTENTION_MERGE_MS);
    expect(events).toHaveLength(1);
  });

  it('ignores unrelated handleless requests for a stuck session from a minor 13 peer', () => {
    const { snapshot, events } = setup();
    const stuck = session();
    stuck.attention.attentionReason = 'stuck';
    snapshot(stuck, [request('unrelated', null)]);
    vi.advanceTimersByTime(REMOTE_ATTENTION_MERGE_MS);
    expect(events).toEqual([]);
  });

  it('uses the agent type for a whitespace-only session label', () => {
    const { snapshot, events } = setup();
    snapshot({ ...session(1), label: ' \r\n\t ', agent: 'codex' });
    expect(events[0]).toMatchObject({ kind: 'run-end', label: 'codex' });
  });

  it.each([SESSION_DETAIL_MIN_MINOR - 1, SESSION_DETAIL_MIN_MINOR, SESSION_DETAIL_MIN_MINOR + 1])(
    'raises a generic needs-you alert for a usage-limited session without a handle on minor %s',
    (peerMinor) => {
      const { snapshot, events } = setup(peerMinor);
      const stuck = { ...session(), handle: null };
      stuck.attention.attentionReason = 'stuck';
      snapshot(stuck, [{ ...request('usage-limit', null), type: 'choose' }]);
      vi.advanceTimersByTime(REMOTE_ATTENTION_MERGE_MS);
      expect(events).toEqual([
        {
          machineId,
          sessionId: 'build-id',
          machineName: 'Awby',
          label: 'build',
          kind: 'needs-you',
        },
      ]);
    },
  );

  it.each(['unblock', 'mute', 'forget'] as const)(
    'cancels pending block timers on %s',
    (action) => {
      const { attention, machine, snapshot, events } = setup();
      snapshot(session(0, true));
      expect(vi.getTimerCount()).toBe(1);
      if (action === 'forget') attention.forget(machineId);
      else if (action === 'mute') {
        machine.muted = true;
        expect(attention).toHaveProperty('muted', expect.any(Function));
        attention.muted(machineId);
        machine.muted = false;
      } else snapshot();
      expect(vi.getTimerCount()).toBe(0);
      vi.advanceTimersByTime(REMOTE_ATTENTION_MERGE_MS);
      expect(events).toEqual([]);
    },
  );

  it('disposes a held request burst when muting so unmuting cannot replay it', () => {
    const { attention, machine, snapshot, events } = setup();
    snapshot(session(), [request('one'), request('two')]);
    expect(events).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(1);
    machine.muted = true;
    attention.muted(machineId);
    expect(vi.getTimerCount()).toBe(0);
    machine.muted = false;
    vi.advanceTimersByTime(REQUEST_NOTICE_WINDOW_MS);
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
