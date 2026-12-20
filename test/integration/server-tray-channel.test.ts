import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { emptySnapshot, type ShellStopAll } from '../../server/compose';
import type { ShellCore } from '../../server/lifecycle/shell';
import { runServer } from '../../server/main';
import {
  createEventTap,
  STOP_ALREADY_STOPPING,
  startTrayChannel,
  type TrayEvent,
  type TrayProc,
  type TraySeed,
} from '../../server/tray-channel';
import type { NetworkState } from '../../src/contracts/network-state';
import { TRAY_LIMITS } from '../../src/contracts/tray-protocol';

import { remoteTrayNeeds, trayCounts } from '../../src/tray-counts';

type Sent = { type: string; [key: string]: unknown };
type SendCallback = (error: Error | null) => void;

function session(status: 'running' | 'exited', needsAttention = false) {
  return { status, needsAttention };
}

function harness(over: { send?: boolean; stopAll?: () => Promise<ShellStopAll> } = {}) {
  const sent: Sent[] = [];
  const callbacks: SendCallback[] = [];
  const handlers = new Set<(message: unknown) => void>();
  const listeners = new Set<(...event: TrayEvent) => void>();
  const send = (message: Sent, callback?: SendCallback) => {
    sent.push(message);
    if (callback) callbacks.push(callback);
    return true;
  };
  const on = (_event: string, handler: (message: unknown) => void) => handlers.add(handler);
  const off = (_event: string, handler: (message: unknown) => void) => handlers.delete(handler);
  const proc = {
    connected: true,
    ...(over.send === false ? {} : { send }),
    on,
    off,
  } as unknown as TrayProc;
  const seed: TraySeed = {
    sessions: [{ id: 's0', ...session('running') }] as unknown as TraySeed['sessions'],
    needs: { openRequests: [], waitingAsks: 0 },
    health: 'starting',
  };
  const log = vi.fn();
  const stopAll = vi.fn(
    over.stopAll ??
      (async (): Promise<ShellStopAll> => ({ kind: 'ok', killed: 2, afterReply: async () => {} })),
  );
  const channel = startTrayChannel({
    proc,
    tap: (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    seed: () => seed,
    stopAll,
    log,
  });
  const emit = (...event: TrayEvent) => {
    for (const listener of listeners) listener(...event);
  };
  const message = (m: unknown) => {
    for (const handler of handlers) handler(m);
  };
  return { channel, sent, callbacks, handlers, listeners, emit, message, stopAll, log };
}

const sessionsChanged = (...s: ReturnType<typeof session>[]): TrayEvent =>
  ['sessions.changed', { sessions: s }] as unknown as TrayEvent;

const mcpState = (
  open: Array<{
    session: string | null;
    source: string;
    machine?: string;
    remote?: { stale: boolean };
  }>,
  waitingAsks: number,
): TrayEvent =>
  [
    'ui.post',
    {
      route: { kind: 'broadcast' },
      message: { type: 'mcp:state', state: { requests: { open }, waitingAsks } },
    },
  ] as unknown as TrayEvent;

const WINDOW = TRAY_LIMITS.countsCoalesceMs;

function remoteNetwork(alertsMuted?: true): NetworkState {
  return {
    machineId: 'local',
    selfName: 'Local',
    listening: [],
    pairing: null,
    pendingInvite: null,
    machines: [
      {
        machine: 'Awby',
        machine_id: 'awby',
        state: 'up',
        target: 'awby',
        mode: 'full',
        os: null,
        arch: null,
        conduit_version: null,
        agents: [],
        sessions: 1,
        last_seen: null,
        survives_logout: null,
      },
    ],
    links: [
      {
        machineId: 'awby',
        linkId: 'awby-link',
        trust: 'own',
        transport: 'ssh',
        name: 'Awby',
        state: 'up',
        ...(alertsMuted ? { alertsMuted } : {}),
        since: '',
        lastActivity: null,
        revokedBy: null,
        editToken: '',
        addresses: [],
        capabilities: { drive: true, messaging: true, monitor: true },
        peerCapabilities: null,
        unsupported: [],
        fingerprint: '',
        snapshot: {
          seq: 1,
          ownerPresence: 'here',
          youUnread: 0,
          agents: [],
          requests: [
            { requestId: 'r1', type: 'confirm', summary: '', sessionHandle: 'h1', createdAt: '' },
          ],
          sessions: [
            {
              sessionId: 'remote-id',
              handle: 'h1',
              label: 'build',
              agent: 'codex',
              presence: 'idle',
              messaging: 'connected',
              messageable: true,
              notices: 'typed',
              home: '/repo',
              roots: [],
              status: 'running',
              attention: { attentionReason: 'blocked', completions: 0 },
              completions: 0,
              limit: null,
            },
            {
              sessionId: 'other-id',
              handle: 'h2',
              label: 'test',
              agent: 'codex',
              presence: 'idle',
              messaging: 'connected',
              messageable: true,
              notices: 'typed',
              home: '/repo',
              roots: [],
              status: 'running',
              attention: { attentionReason: 'blocked', completions: 0 },
              completions: 0,
              limit: null,
            },
          ],
        },
      },
    ],
  };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('tray channel', () => {
  it('does nothing without a channel to the supervisor', () => {
    const x = harness({ send: false });
    x.channel.ready();
    x.emit(...sessionsChanged(session('running')));
    vi.advanceTimersByTime(WINDOW * 2);
    expect(x.sent).toEqual([]);
    expect(x.handlers.size).toBe(0);
    expect(x.listeners.size).toBe(0);
  });

  it('sends nothing before ready, then ready followed by the current counts', () => {
    const x = harness();
    x.emit(...sessionsChanged(session('running'), session('running', true)));
    vi.advanceTimersByTime(WINDOW * 2);
    expect(x.sent).toEqual([]);
    x.channel.ready();
    expect(x.sent.map((m) => m.type)).toEqual(['ready', 'counts']);
    expect(x.sent[1]).toMatchObject({
      counts: { running: 2, needsYou: 1, health: 'starting', stopping: null },
    });
  });

  it('seeds the first counts from seed() when no event arrived yet', () => {
    const x = harness();
    x.channel.ready();
    expect(x.sent[1]).toMatchObject({ counts: { running: 1, needsYou: 0 } });
  });

  it('sends counts when sessions or runtime health change', () => {
    const x = harness();
    x.channel.ready();
    x.sent.length = 0;
    x.emit(...sessionsChanged(session('running'), session('running')));
    vi.advanceTimersByTime(WINDOW);
    expect(x.sent).toEqual([
      { type: 'counts', counts: { running: 2, needsYou: 0, health: 'starting', stopping: null } },
    ]);
    x.emit('runtime.changed', { state: 'ready', hcVersion: 'x' });
    vi.advanceTimersByTime(WINDOW);
    expect(x.sent[1]).toMatchObject({ counts: { health: 'ready' } });
  });

  it('counts a remote request open at connect once and removes muted or stale requests', () => {
    const x = harness();
    const request = { session: null, source: 'agent', machine: 'awby', remote: { stale: false } };
    x.emit('network.changed', remoteNetwork());
    x.emit(...mcpState([request], 0));
    x.channel.ready();
    expect(x.sent.at(-1)).toMatchObject({ counts: { running: 1, needsYou: 2 } });

    x.emit('network.changed', remoteNetwork(true));
    vi.advanceTimersByTime(WINDOW);
    expect(x.sent.at(-1)).toMatchObject({ counts: { running: 1, needsYou: 0 } });

    const offline = remoteNetwork();
    offline.machines[0].state = 'down';
    offline.links[0].state = 'down';
    x.emit('network.changed', offline);
    x.emit(...mcpState([{ ...request, remote: { stale: true } }], 0));
    vi.advanceTimersByTime(WINDOW);
    expect(x.sent.at(-1)).toMatchObject({ counts: { running: 1, needsYou: 0 } });
  });

  it('offsets legacy and truly handleless requests against unmatched waiting agents', () => {
    const state = remoteNetwork();
    const snapshot = state.links[0].snapshot;
    if (!snapshot) throw new Error('missing remote snapshot');
    snapshot.requests[0].sessionHandle = null;
    expect(remoteTrayNeeds(state).waitingAgents).toBe(1);
    snapshot.sessions[0].handle = null;
    expect(remoteTrayNeeds(state).waitingAgents).toBe(1);
    snapshot.requests.push({ ...snapshot.requests[0], requestId: 'r2' });
    expect(remoteTrayNeeds(state).waitingAgents).toBe(0);
  });

  it('counts a stuck agent with no open request the same way locally and remotely', () => {
    const state = remoteNetwork();
    const snapshot = state.links[0].snapshot;
    if (!snapshot) throw new Error('missing remote snapshot');
    snapshot.sessions = [
      {
        ...snapshot.sessions[0],
        attention: { attentionReason: 'stuck', completions: 0 },
      },
    ];
    snapshot.requests = [];
    const noRequests = { openRequests: [], waitingAsks: 0 };
    const local = trayCounts(
      [{ id: 'local', status: 'running', needsAttention: false, attentionReason: 'stuck' }],
      'ready',
      null,
      noRequests,
    );
    expect(local.needsYou).toBe(0);
    expect(trayCounts([], 'ready', null, noRequests, remoteTrayNeeds(state)).needsYou).toBe(
      local.needsYou,
    );
  });

  it('only counts waiting running agents on dialed own SSH links', () => {
    const state = remoteNetwork();
    const [link] = state.links;
    if (!link.snapshot) throw new Error('missing remote snapshot');
    const [, other] = link.snapshot.sessions;
    other.status = 'exited';
    expect(remoteTrayNeeds(state).waitingAgents).toBe(0);
    other.status = 'running';
    expect(remoteTrayNeeds(state).waitingAgents).toBe(1);
    link.transport = 'tls';
    expect(remoteTrayNeeds(state).waitingAgents).toBe(0);
    link.transport = 'ssh';
    state.links[0] = {
      ...link,
      trust: 'guest',
      access: null,
      guestDirectory: [],
      fingerprintWords: ['first', 'second', 'third'],
    };
    expect(remoteTrayNeeds(state).waitingAgents).toBe(0);
  });

  it('flushes a stopping reason at once because the server exits right after', () => {
    const x = harness();
    x.channel.ready();
    x.sent.length = 0;
    x.emit('server.stopping', { reason: 'stopAll' });
    expect(x.sent).toEqual([
      {
        type: 'counts',
        counts: { running: 1, needsYou: 0, health: 'starting', stopping: 'stopAll' },
      },
    ]);
  });

  it('does not send when an event leaves the counts unchanged', () => {
    const x = harness();
    x.channel.ready();
    x.emit(...sessionsChanged(session('running')));
    vi.advanceTimersByTime(WINDOW * 2);
    x.sent.length = 0;
    x.emit(...sessionsChanged(session('running')));
    x.emit(...sessionsChanged(session('running'), session('exited')));
    vi.advanceTimersByTime(WINDOW * 2);
    expect(x.sent).toEqual([]);
  });

  it('an mcp:state broadcast updates the needs-you count', () => {
    const x = harness();
    x.channel.ready();
    x.emit(...sessionsChanged(session('running')));
    vi.advanceTimersByTime(WINDOW);
    x.sent.length = 0;
    x.emit(...mcpState([{ session: 's1', source: 'agent' }], 2));
    vi.advanceTimersByTime(WINDOW);
    expect(x.sent).toEqual([
      { type: 'counts', counts: { running: 1, needsYou: 3, health: 'starting', stopping: null } },
    ]);
  });

  it('an mcp:state before any sessions event still updates the count', () => {
    const x = harness();
    x.channel.ready();
    x.sent.length = 0;
    x.emit(...mcpState([{ session: 's1', source: 'agent' }], 1));
    vi.advanceTimersByTime(WINDOW);
    expect(x.sent).toEqual([
      { type: 'counts', counts: { running: 1, needsYou: 2, health: 'starting', stopping: null } },
    ]);
  });

  it('an unchanged count sends nothing', () => {
    const x = harness();
    x.channel.ready();
    x.emit(...sessionsChanged(session('running')));
    x.emit(...mcpState([{ session: 's1', source: 'agent' }], 0));
    vi.advanceTimersByTime(WINDOW);
    x.sent.length = 0;
    x.emit(...mcpState([{ session: 's2', source: 'message' }], 0));
    vi.advanceTimersByTime(WINDOW * 2);
    expect(x.sent).toEqual([]);
  });

  it('coalesces a burst into one message with the last value, and none if it settles back', () => {
    const x = harness();
    x.channel.ready();
    x.sent.length = 0;
    x.emit(...sessionsChanged(session('running'), session('running')));
    x.emit(...sessionsChanged(session('running'), session('running'), session('running')));
    vi.advanceTimersByTime(WINDOW - 1);
    expect(x.sent).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(x.sent).toHaveLength(1);
    expect(x.sent[0]).toMatchObject({ counts: { running: 3 } });
    x.sent.length = 0;
    x.emit(...sessionsChanged(session('running')));
    x.emit(...sessionsChanged(session('running'), session('running'), session('running')));
    vi.advanceTimersByTime(WINDOW * 2);
    expect(x.sent).toEqual([]);
  });

  it('answers stopAll ok with the id and runs afterReply only once the send callback fires', async () => {
    const afterReply = vi.fn(async () => {});
    const x = harness({ stopAll: async () => ({ kind: 'ok', killed: 5, afterReply }) });
    x.channel.ready();
    x.sent.length = 0;
    x.callbacks.length = 0;
    x.message({ type: 'stopAll', id: 7 });
    await vi.advanceTimersByTimeAsync(0);
    expect(x.sent).toEqual([{ type: 'stopAllResult', id: 7, ok: true, killed: 5 }]);
    expect(afterReply).not.toHaveBeenCalled();
    x.callbacks[0]?.(null);
    expect(afterReply).toHaveBeenCalledTimes(1);
  });

  it('answers a late stopAll with the already-stopping reason', async () => {
    const x = harness({ stopAll: async () => ({ kind: 'late' }) });
    x.channel.ready();
    x.sent.length = 0;
    x.message({ type: 'stopAll', id: 3 });
    await vi.advanceTimersByTimeAsync(0);
    expect(x.sent).toEqual([
      { type: 'stopAllResult', id: 3, ok: false, reason: STOP_ALREADY_STOPPING },
    ]);
  });

  it('answers a failed stopAll with the error and runs afterReply after the flush', async () => {
    const afterReply = vi.fn(async () => {});
    const x = harness({
      stopAll: async () => ({ kind: 'failed', error: new Error('persist failed'), afterReply }),
    });
    x.channel.ready();
    x.sent.length = 0;
    x.callbacks.length = 0;
    x.message({ type: 'stopAll', id: 9 });
    await vi.advanceTimersByTimeAsync(0);
    expect(x.sent).toEqual([
      { type: 'stopAllResult', id: 9, ok: false, reason: 'Error: persist failed' },
    ]);
    expect(afterReply).not.toHaveBeenCalled();
    x.callbacks[0]?.(new Error('channel closed'));
    expect(afterReply).toHaveBeenCalledTimes(1);
    expect(x.log).toHaveBeenCalledWith(expect.stringContaining('channel closed'));
  });

  it('replies ok:false when the stop itself throws, and ignores messages that are not a stopAll', async () => {
    const x = harness({
      stopAll: async () => {
        throw new Error('boom');
      },
    });
    x.channel.ready();
    x.sent.length = 0;
    x.message({ type: 'other' });
    x.message(null);
    x.message({ type: 'stopAll', id: 'nope' });
    await vi.advanceTimersByTimeAsync(0);
    expect(x.stopAll).not.toHaveBeenCalled();
    x.message({ type: 'stopAll', id: 1 });
    await vi.advanceTimersByTimeAsync(0);
    expect(x.sent).toEqual([{ type: 'stopAllResult', id: 1, ok: false, reason: 'Error: boom' }]);
  });

  it('stops listening and sending after dispose', () => {
    const x = harness();
    x.channel.ready();
    x.sent.length = 0;
    x.emit(...sessionsChanged(session('running'), session('running')));
    x.channel.dispose();
    vi.advanceTimersByTime(WINDOW * 2);
    expect(x.sent).toEqual([]);
    expect(x.handlers.size).toBe(0);
    expect(x.listeners.size).toBe(0);
  });
});

describe('event tap', () => {
  it('forwards to the wrapped emit first and then to every listener until unsubscribed', () => {
    const order: string[] = [];
    const tap = createEventTap(() => order.push('emit'));
    const off = tap.tap(() => order.push('tap'));
    tap.emit('server.stopping', { reason: 'idle' });
    off();
    tap.emit('server.stopping', { reason: 'idle' });
    expect(order).toEqual(['emit', 'tap', 'emit']);
  });
});

describe('server entry wiring', () => {
  const dirs: string[] = [];
  const closes: (() => Promise<void>)[] = [];
  afterEach(async () => {
    vi.useRealTimers();
    for (const close of closes.splice(0)) await close();
    for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
  });

  function fakeProc() {
    const sent: Sent[] = [];
    const handlers = new Set<(message: unknown) => void>();
    const proc = {
      connected: true,
      send: (message: Sent, callback?: SendCallback) => {
        sent.push(message);
        callback?.(null);
        return true;
      },
      on: (_event: string, handler: (message: unknown) => void) => handlers.add(handler),
      off: (_event: string, handler: (message: unknown) => void) => handlers.delete(handler),
    } as unknown as TrayProc;
    return { sent, handlers, proc };
  }

  function core(): ShellCore {
    return {
      start: vi.fn<ShellCore['start']>(() => new Promise(() => {})),
      beginStopping: vi.fn(async () => {}),
      killSessions: vi.fn(async () => 6),
      persist: vi.fn(async () => {}),
      snapshot: emptySnapshot,
      idleState: vi.fn(async () => ({ liveTerminals: 0, pendingTimers: false, busyTokens: false })),
    };
  }

  it('announces ready after start, never for a second instance, and routes stopAll to exit 3', async () => {
    vi.useRealTimers();
    const dir = await mkdtemp(path.join(tmpdir(), 'tray-channel-'));
    dirs.push(dir);
    const first = fakeProc();
    const exit = vi.fn();
    const server = await runServer(['--user-data', dir], {
      core: core(),
      exit,
      trayProc: first.proc,
    });
    closes.push(() => server.close?.() ?? Promise.resolve());
    expect(first.sent.map((m) => m.type)).toEqual(['ready', 'counts']);

    const second = fakeProc();
    const lost = await runServer(['--user-data', dir], { core: core(), trayProc: second.proc });
    expect(lost.code).toBe(0);
    expect(second.sent).toEqual([]);
    expect(second.handlers.size).toBe(0);

    for (const handler of first.handlers) handler({ type: 'stopAll', id: 4 });
    await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(3));
    expect(first.sent.filter((m) => m.type === 'stopAllResult')).toEqual([
      { type: 'stopAllResult', id: 4, ok: true, killed: 6 },
    ]);
  });
});
