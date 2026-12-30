import type { AttentionEntry } from '@conduit/workspace/attention';
import type { McpUiState } from '@conduit/workspace/conduit-mcp/ui-types';
import { qualify } from '@conduit/workspace/contracts/machine-id';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type Listener = (message: unknown, machine: string | null) => void;
const bridge = vi.hoisted(() => ({
  listeners: new Set<(message: unknown, machine: string | null) => void>(),
  posted: [] as Record<string, unknown>[],
}));
vi.mock('../bridge', () => ({
  subscribe: (cb: Listener) => {
    bridge.listeners.add(cb);
    return () => bridge.listeners.delete(cb);
  },
  post: (message: Record<string, unknown>) => void bridge.posted.push(message),
}));

const THERE = '00000000-0000-4000-8000-00000000000b';
const AT = Date.UTC(2026, 11, 29, 10);
const iso = (ms: number) => new Date(ms).toISOString();
const say = (message: unknown, machine: string | null = null) => {
  for (const cb of [...bridge.listeners]) cb(message, machine);
};

const thread = (machine: string | null, id: string, lastAt = AT) => ({
  threadId: qualify(machine, id),
  lastAt: iso(lastAt),
  unreadForYou: true,
  participants: [qualify(machine, 'codex-1'), 'you'],
});
const item = (machine: string | null, id: string, over: Record<string, unknown> = {}) => ({
  id: qualify(machine, `message-to-you:you:${id}`),
  reason: 'message-to-you',
  handle: 'you',
  sessionId: null,
  threadId: qualify(machine, id),
  messageId: null,
  at: iso(AT),
  urgent: false,
  senders: [qualify(machine, 's1')],
  ...over,
});

const OWNS = { sessions: {}, threads: {} };
/** A state of one machine: `quiet` is there for its owner, on an engine that takes the calls. */
function stateOf(
  machine: string | null,
  {
    quiet = OWNS,
    threads = [thread(machine, 't1')],
    attention = [item(machine, 't1')],
    open = [],
  }: {
    quiet?: McpUiState['quiet'] | null;
    threads?: object[];
    attention?: object[];
    open?: object[];
  } = {},
) {
  return {
    type: 'mcp:state',
    state: {
      enabled: true,
      sessions: {},
      native: {},
      notConnected: {},
      threads,
      attention,
      youUnread: threads.length,
      youUrgent: 0,
      waitingAsks: 0,
      youUnreadByThread: (threads as { participants: string[] }[]).map((t) => ({
        participants: t.participants,
        count: 1,
        urgent: 0,
      })),
      switchable: [],
      awaitingApproval: [],
      requests: { open, ended: [] },
      ...(quiet ? { quiet } : {}),
    },
  };
}

const agent = (machine: string | null, over: Record<string, unknown> = {}) => ({
  id: qualify(machine, 's1'),
  status: 'running',
  completions: 2,
  episode: 7,
  seenCompletions: 1,
  ...over,
});

async function load() {
  const mcp = await import('../messages/use-conduit-mcp');
  const marks = { ...(await import('./marks')), ...(await import('./mark-state')) };
  const store = await import('./marks-store');
  const toasts = await import('../overlays/toast-store');
  const machines = await import('../host/machine-store');
  const state = () => mcp.getMcpSnapshot();
  const unread = () =>
    state()
      ?.threads.filter((t) => t.unreadForYou)
      .map((t) => t.threadId) ?? [];
  const source = (
    over: {
      sessions?: object[];
      done?: string[];
      entries?: AttentionEntry[];
      owns?: (machine: string | null) => boolean;
    } = {},
  ) =>
    marks.setMarkSource({
      sessions: (over.sessions ?? []) as never,
      done: new Set(over.done ?? []),
      entries: over.entries ?? [],
      snoozed: new Map(),
      owns: over.owns ?? (() => true),
    });
  source();
  return { mcp, marks, store, toasts, machines, state, unread, source };
}

const calls = (type: string) => bridge.posted.filter((m) => m.type === type);
const answer = async (
  call: Record<string, unknown> | undefined,
  result: { ok: boolean; ids?: string[]; more?: boolean },
  machine: string | null = null,
) => {
  say({ type: 'mcp:markAllReadResult', requestId: call?.requestId, ids: [], ...result }, machine);
  await vi.advanceTimersByTimeAsync(0);
};

beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers({ now: AT + 60_000 });
  bridge.listeners.clear();
  bridge.posted.length = 0;
});
afterEach(() => vi.useRealTimers());

describe('Mark all read', () => {
  const notice = item(null, 'x', {
    id: 'unsent-notice:codex-1:',
    reason: 'unsent-notice',
    threadId: null,
  });
  const owner = async () => {
    const t = await load();
    say(stateOf(null, { attention: [item(null, 't1'), notice] }));
    t.source({ sessions: [agent(null)], done: ['s1'] });
    return t;
  };

  it('takes the rows at once and sends when the time for Undo is over', async () => {
    const t = await owner();
    t.marks.markAllRead();
    expect(t.unread()).toEqual([]);
    expect(t.state()?.attention).toEqual([]);
    expect(t.state()?.youUnread).toBe(0);
    expect(t.store.markedSessions([agent(null)] as never, t.store.getOverlay())).toMatchObject([
      { seenCompletions: 2 },
    ]);
    expect(t.toasts.getToastsSnapshot()).toMatchObject([
      { message: '3 read', announcement: '3 marked read', action: { label: 'Undo' } },
    ]);
    vi.advanceTimersByTime(4999);
    expect(bridge.posted).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(calls('attention:seen')).toEqual([
      { type: 'attention:seen', episodes: [{ sessionId: 's1', episode: 7 }] },
    ]);
    expect(calls('mcp:dismissItems')).toEqual([
      { type: 'mcp:dismissItems', itemIds: ['unsent-notice:codex-1:'] },
    ]);
    expect(calls('mcp:markAllRead')).toEqual([
      { type: 'mcp:markAllRead', requestId: expect.any(Number), upTo: iso(AT) },
    ]);
    await answer(calls('mcp:markAllRead')[0], { ok: true, ids: ['m1'] });
    expect(t.unread()).toEqual([]);
  });

  it('sends nothing and brings the rows back with Undo', async () => {
    const t = await owner();
    t.marks.markAllRead();
    t.toasts.getToastsSnapshot()[0]?.action?.run();
    expect(t.unread()).toEqual(['t1']);
    expect(t.state()?.attention).toHaveLength(2);
    expect(t.store.getOverlay().seen.size).toBe(0);
    vi.advanceTimersByTime(10_000);
    expect(bridge.posted).toEqual([]);
  });

  it('leaves a message that comes during the time for Undo', async () => {
    const t = await owner();
    t.marks.markAllRead();
    say(
      stateOf(null, {
        threads: [thread(null, 't1'), thread(null, 't2', AT + 30_000)],
        attention: [item(null, 't1'), item(null, 't2', { at: iso(AT + 30_000) })],
      }),
    );
    expect(t.unread()).toEqual(['t2']);
    vi.advanceTimersByTime(5000);
    expect(calls('mcp:markAllRead')[0]).toMatchObject({ upTo: iso(AT) });
  });

  it('undoes the batch belonging to the selected toast', async () => {
    const t = await owner();
    t.marks.markAllRead();
    const firstUndo = t.toasts.getToastsSnapshot()[0]?.action;
    say(
      stateOf(null, {
        threads: [thread(null, 't1'), thread(null, 't2', AT + 1)],
        attention: [item(null, 't1'), item(null, 't2', { at: iso(AT + 1) })],
      }),
    );
    t.marks.markAllRead({ sessionId: 's1' });
    firstUndo?.run();
    expect(t.store.getOverlay().seen.size).toBe(0);
    expect(t.unread()).not.toContain('t2');
  });

  it('releases sent marks after allowing the state to catch up', async () => {
    const t = await owner();
    t.marks.markAllRead();
    await vi.advanceTimersByTimeAsync(5000);
    await answer(calls('mcp:markAllRead')[0], { ok: true, ids: ['m1'] });
    expect(t.unread()).toEqual([]);
    expect(t.store.getOverlay().seen.size).toBe(1);
    say(stateOf(null, { threads: [], attention: [notice] }));
    await vi.advanceTimersByTimeAsync(10_000);
    expect(t.unread()).toEqual([]);
    expect(t.store.getOverlay().seen.size).toBe(0);
    expect(t.state()?.attention).toEqual([notice]);
  });

  it('keeps a newer batch when an already released part finishes', async () => {
    const t = await owner();
    say(stateOf(null, { threads: [], attention: [item(null, 't1', { threadId: null }), notice] }));
    t.marks.markAllRead();
    await vi.advanceTimersByTimeAsync(5000);
    await answer(calls('mcp:markAllRead')[0], { ok: true, ids: ['m1'] });
    await vi.advanceTimersByTimeAsync(9000);
    say(stateOf(null, { threads: [thread(null, 't2')], attention: [item(null, 't2')] }));
    t.marks.markAllRead({ sessionId: 's1' });
    await vi.advanceTimersByTimeAsync(1000);
    expect(t.unread()).toEqual([]);
    t.toasts.getToastsSnapshot()[0]?.action?.run();
    expect(t.unread()).toEqual(['t2']);
  });

  it('marks error news locally and brings it back with Undo', async () => {
    const t = await load();
    t.toasts.pushToast({ message: 'Saved', variant: 'info' });
    t.toasts.pushToast({ message: 'Upload failed', variant: 'error' });
    await vi.advanceTimersByTimeAsync(5000);
    expect(t.toasts.getToastsSnapshot()).toEqual([]);
    expect(t.toasts.getErrorNews().map(({ message }) => message)).toEqual(['Upload failed']);
    t.marks.markAllRead();
    expect(t.toasts.getErrorNews()).toEqual([]);
    t.toasts.getToastsSnapshot()[0]?.action?.run();
    expect(t.toasts.getErrorNews()).toHaveLength(1);
    expect(bridge.posted).toEqual([]);
  });

  it('sends what waits as the window closes, once', async () => {
    const t = await owner();
    t.marks.markAllRead();
    vi.advanceTimersByTime(1000);
    t.marks.flushMarks();
    expect(bridge.posted.map((m) => m.type).sort()).toEqual([
      'attention:seen',
      'mcp:dismissItems',
      'mcp:markAllRead',
    ]);
    vi.advanceTimersByTime(5000);
    expect(bridge.posted).toHaveLength(3);
    expect(t.unread()).toEqual([]);
  });

  it('asks each machine for itself and brings back only the one that failed', async () => {
    const t = await load();
    say(stateOf(null));
    say(stateOf(THERE, { threads: [thread(THERE, 't1', AT + 5)] }), THERE);
    t.marks.markAllRead();
    vi.advanceTimersByTime(5000);
    const [here, there] = calls('mcp:markAllRead');
    expect(here).not.toHaveProperty('machine');
    expect(here).toMatchObject({ upTo: iso(AT) });
    expect(there).toMatchObject({ machine: THERE, upTo: iso(AT + 5) });
    await answer(here, { ok: true, ids: ['m'] });
    await answer(there, { ok: false }, THERE);
    expect(t.unread()).toEqual([qualify(THERE, 't1')]);
    expect(t.toasts.getToastsSnapshot().filter((x) => x.variant === 'error')).toHaveLength(1);
  });

  const errors = (t: Awaited<ReturnType<typeof load>>) =>
    t.toasts.getToastsSnapshot().filter((x) => x.variant === 'error');

  it('says once that machines failed', async () => {
    const t = await load();
    say(stateOf(null));
    say(stateOf(THERE), THERE);
    t.marks.markAllRead();
    await vi.advanceTimersByTimeAsync(5000);
    await answer(calls('mcp:markAllRead')[0], { ok: false });
    expect(errors(t)).toHaveLength(1);
    // The first toast is gone by the time the other machine's answer is given up on.
    await vi.advanceTimersByTimeAsync(10_000);
    expect(t.unread()).toHaveLength(2);
    expect(errors(t)).toHaveLength(0);
  });

  it('takes no answer for a failure', async () => {
    const t = await load();
    say(stateOf(null));
    t.marks.markAllRead();
    await vi.advanceTimersByTimeAsync(15_000);
    expect(t.unread()).toEqual(['t1']);
    expect(errors(t)).toHaveLength(1);
    expect(t.toasts.getErrorNews()).toEqual([]);
  });

  it('calls a machine again while there is more, until a call marks nothing', async () => {
    const t = await load();
    say(stateOf(null));
    t.marks.markAllRead();
    vi.advanceTimersByTime(5000);
    await answer(calls('mcp:markAllRead')[0], { ok: true, ids: ['a'], more: true });
    expect(calls('mcp:markAllRead')).toHaveLength(2);
    expect(calls('mcp:markAllRead')[1]).toMatchObject({ upTo: iso(AT) });
    await answer(calls('mcp:markAllRead')[1], { ok: true, ids: [], more: true });
    expect(calls('mcp:markAllRead')).toHaveLength(2);
    // What it would not mark is in sight again.
    expect(t.unread()).toEqual(['t1']);
  });

  it('keeps an open question and an urgent message in sight', async () => {
    const t = await load();
    say(
      stateOf(null, {
        threads: [thread(null, 'plain'), thread(null, 'asked'), thread(null, 'urgent')],
        attention: [
          item(null, 'plain'),
          item(null, 'asked'),
          item(null, 'urgent', { urgent: true }),
        ],
        open: [{ id: 'r', thread: 'asked', messageId: 'm', session: 's1' }],
      }),
    );
    t.marks.markAllRead();
    expect(t.unread()).toEqual(['asked', 'urgent']);
  });

  it('takes the rows of threads beyond those it lists', async () => {
    const t = await load();
    say(
      stateOf(null, {
        threads: [thread(null, 't1')],
        attention: [item(null, 't1'), item(null, 'old', { at: iso(AT - 1000) })],
      }),
    );
    t.marks.markAllRead();
    expect(t.state()?.attention).toEqual([]);
  });

  it('marks only the messages of the agent it names', async () => {
    const t = await owner();
    say(
      stateOf(null, {
        threads: [thread(null, 't1'), thread(null, 't2')],
        attention: [item(null, 't1'), item(null, 't2', { senders: ['other'] }), notice],
      }),
    );
    t.marks.markAllRead({ sessionId: 's1' });
    expect(t.unread()).toEqual(['t2']);
    vi.advanceTimersByTime(5000);
    expect(bridge.posted).toEqual([expect.objectContaining({ sessionId: 's1' })]);
  });

  it('splits lists that are longer than one call takes', async () => {
    const t = await load();
    const sessions = Array.from({ length: 450 }, (_, i) => agent(null, { id: `a${i}` }));
    say(
      stateOf(null, {
        threads: [],
        attention: Array.from({ length: 600 }, (_, i) => ({
          ...notice,
          id: `unsent-notice:h${i}:`,
        })),
      }),
    );
    t.source({ sessions, done: sessions.map((s) => s.id as string) });
    t.marks.markAllRead();
    vi.advanceTimersByTime(5000);
    expect(calls('attention:seen').map((m) => (m.episodes as unknown[]).length)).toEqual([
      200, 200, 50,
    ]);
    expect(calls('mcp:dismissItems').map((m) => (m.itemIds as unknown[]).length)).toEqual([
      500, 100,
    ]);
  });

  it('holds what is for a machine that is away until it is back', async () => {
    const t = await load();
    say(stateOf(THERE), THERE);
    t.marks.markAllRead();
    t.machines.machineStatus(THERE, 'offline');
    vi.advanceTimersByTime(5000);
    expect(bridge.posted).toEqual([]);
    expect(t.unread()).toEqual([]);
    vi.advanceTimersByTime(10_000);
    expect(t.unread()).toEqual([]);
    say(stateOf(THERE), THERE);
    expect(calls('mcp:markAllRead')).toHaveLength(1);
    await answer(calls('mcp:markAllRead')[0], { ok: true, ids: ['m1'] }, THERE);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(t.unread()).toEqual([qualify(THERE, 't1')]);
  });
});

describe('who is offered what', () => {
  const rows = (machine: string | null): AttentionEntry[] => [
    {
      key: `session:${qualify(machine, 's1')}`,
      kind: 'session',
      sessionId: qualify(machine, 's1'),
      threadId: null,
      reason: null,
      handle: null,
      news: true,
    },
    {
      key: qualify(machine, 'message-to-you:you:t1'),
      kind: 'message',
      sessionId: null,
      threadId: qualify(machine, 't1'),
      reason: 'message-to-you',
      handle: 'you',
      news: true,
    },
  ];

  it('offers the owner everything, and nothing to mark on a row that needs them', async () => {
    const t = await load();
    say(stateOf(THERE), THERE);
    t.source({ sessions: [agent(THERE)], done: [qualify(THERE, 's1')] });
    const [agentRow, message] = rows(THERE) as [AttentionEntry, AttentionEntry];
    for (const row of [agentRow, message])
      expect(t.marks.offersFor(row)).toEqual({ markRead: true, snooze: true, mute: true });
    const { news: _, ...needs } = message;
    expect(t.marks.offersFor(needs).markRead).toBe(false);
    expect(t.marks.canMarkAll()).toBe(true);
  });

  it.each([
    ['an older machine', true, { markRead: false, snooze: false, mute: false }, true],
    ['a guest', false, { markRead: false, snooze: false, mute: false }, false],
  ])('offers %s no mark-all and no mute', async (_, owns, message, mine) => {
    const t = await load();
    say(stateOf(THERE, { quiet: null }), THERE);
    t.source({ sessions: [agent(THERE)], done: [qualify(THERE, 's1')], owns: () => owns });
    const [agentRow, messageRow] = rows(THERE) as [AttentionEntry, AttentionEntry];
    expect(t.marks.offersFor(messageRow)).toEqual(message);
    // Seen in this window, and snooze in this window, are what an older machine has today.
    expect(t.marks.offersFor(agentRow)).toEqual({ markRead: mine, snooze: mine, mute: false });
    expect(t.marks.canMarkAll()).toBe(false);
    t.marks.markAllRead();
    t.marks.mute({ sessionId: qualify(THERE, 's1') });
    vi.advanceTimersByTime(10_000);
    expect(t.unread()).toHaveLength(1);
    expect(bridge.posted).toEqual([]);
  });

  it('marks a finished agent of an older machine in this window only', async () => {
    const t = await load();
    say(stateOf(THERE, { quiet: null }), THERE);
    const old = agent(THERE, { episode: undefined, seenCompletions: undefined });
    t.source({ sessions: [old], done: [qualify(THERE, 's1')] });
    t.marks.markRead(rows(THERE)[0] as AttentionEntry);
    expect(t.store.markedSessions([old] as never, t.store.getOverlay())).toMatchObject([
      { seenCompletions: 2 },
    ]);
    expect(bridge.posted).toEqual([]);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(t.store.getOverlay().seen.has(qualify(THERE, 's1'))).toBe(true);
  });
});

describe('pending marks', () => {
  it.each([false, true])(
    'keeps a replacement notice when the pending machine is offline: %s',
    async (offline) => {
      const t = await load();
      const notice = (id: string, at: number) =>
        item(THERE, 't1', { id: qualify(THERE, id), reason: 'unsent-notice', at: iso(at) });
      const unchanged = notice('unchanged', AT);
      const original = stateOf(THERE, {
        threads: [],
        attention: [notice('replaced', AT), unchanged],
      });
      const replacement = notice('replaced', AT + 1);
      const updated = stateOf(THERE, { threads: [], attention: [replacement, unchanged] });
      say(original, THERE);
      if (offline) t.machines.machineStatus(THERE, 'offline');
      t.marks.markAllRead();
      expect(t.state()?.attention).toEqual([]);
      if (offline) {
        await vi.advanceTimersByTimeAsync(5000);
        expect(calls('mcp:dismissItems')).toEqual([]);
      }
      say(updated, THERE);
      if (!offline) await vi.advanceTimersByTimeAsync(5000);
      expect(t.state()?.attention).toEqual([replacement]);
      expect(calls('mcp:dismissItems')).toEqual([
        { type: 'mcp:dismissItems', itemIds: [unchanged.id] },
      ]);
    },
  );

  it('keeps ambiguous counts until the machine identifies which thread was marked', async () => {
    const t = await load();
    const state = stateOf(null, {
      threads: [thread(null, 't1'), thread(null, 't2')],
      attention: [item(null, 't2')],
    });
    state.state.youUnread = 4;
    state.state.youUnreadByThread[0].count = 3;
    say(state);
    t.marks.markAllRead();
    expect(t.unread()).toEqual(['t1']);
    expect(t.state()?.youUnread).toBe(4);
    expect(t.state()?.youUnreadByThread.map((entry) => entry.count)).toEqual([3, 1]);
  });

  it.each(['older engine', 'guest'])(
    'releases all rows without sending when a machine returns as %s',
    async (machine) => {
      const t = await load();
      const sessionId = qualify(THERE, 's1');
      const attention = [
        item(THERE, 't1'),
        item(THERE, 'notice', {
          id: qualify(THERE, 'notice'),
          reason: 'unsent-notice',
          threadId: null,
        }),
      ];
      const source = { sessions: [agent(THERE)], done: [sessionId] };
      t.source(source);
      say(stateOf(THERE, { attention }), THERE);
      t.machines.machineStatus(THERE, 'offline');
      t.marks.markAllRead();
      await vi.advanceTimersByTimeAsync(5000);
      expect(t.state()?.attention).toEqual([]);
      expect(t.store.getOverlay().seen.has(sessionId)).toBe(true);
      t.source({ ...source, owns: () => machine !== 'guest' });
      say(
        stateOf(THERE, { attention, ...(machine === 'older engine' ? { quiet: null } : {}) }),
        THERE,
      );
      expect(t.state()?.attention).toHaveLength(2);
      expect(t.unread()).toEqual([qualify(THERE, 't1')]);
      expect(t.store.getOverlay().seen.has(sessionId)).toBe(false);
      expect(bridge.posted).toEqual([]);
    },
  );

  it('restores an urgent thread in the bell and unread counts through the pending overlay', async () => {
    const t = await load();
    const session = agent(null);
    t.source({ sessions: [session], done: [session.id] });
    say(stateOf(null));
    t.marks.markAllRead();
    expect(t.state()?.youUnread).toBe(0);
    const next = stateOf(null, { attention: [item(null, 't1', { urgent: true })] });
    next.state.youUnread = 2;
    next.state.youUrgent = 1;
    next.state.youUnreadByThread[0].count = 2;
    next.state.youUnreadByThread[0].urgent = 1;
    say(next);
    expect(t.state()?.attention).toMatchObject([{ urgent: true }]);
    expect(t.unread()).toEqual(['t1']);
    expect(t.state()).toMatchObject({
      youUnread: 2,
      youUrgent: 1,
      youUnreadByThread: [{ count: 2, urgent: 1 }],
    });
  });

  it('reveals a blocked finish and skips its seen mark at send time', async () => {
    const t = await load();
    const session = agent(null);
    t.source({ sessions: [session], done: [session.id] });
    say(stateOf(null));
    t.marks.markAllRead();
    const blocked = { ...session, attentionReason: 'blocked', needsAttention: true };
    t.source({ sessions: [blocked], done: [session.id] });
    expect(t.store.markedSessions([blocked], t.store.getOverlay())).toEqual([blocked]);
    await vi.advanceTimersByTimeAsync(5000);
    expect(calls('attention:seen')).toEqual([]);
  });

  it('does not offer or send another bulk mark for rows already pending', async () => {
    const t = await load();
    const session = agent(null);
    t.source({ sessions: [session], done: [session.id] });
    say(stateOf(null));
    t.marks.markAllRead();
    expect(t.marks.canMarkAll()).toBe(false);
    t.marks.markAllRead();
    expect(t.toasts.getToastsSnapshot()).toMatchObject([{ message: '2 read' }]);
    await vi.advanceTimersByTimeAsync(5000);
    expect(calls('mcp:markAllRead')).toHaveLength(1);
    expect(calls('attention:seen')).toHaveLength(1);
  });
});

describe('one row', () => {
  it('rejects a mark from a menu opened before its thread became urgent', async () => {
    const t = await load();
    say(stateOf(THERE), THERE);
    const entry: AttentionEntry = {
      key: qualify(THERE, 'message-to-you:you:t1'),
      kind: 'message',
      sessionId: null,
      threadId: qualify(THERE, 't1'),
      reason: 'message-to-you',
      handle: null,
      news: true,
    };
    expect(t.marks.offersFor(entry).markRead).toBe(true);
    say(stateOf(THERE, { attention: [item(THERE, 't1', { urgent: true })] }), THERE);
    expect(t.marks.offersFor(entry).markRead).toBe(false);
    await t.marks.markRead(entry);
    expect(calls('mcp:thread:get')).toEqual([]);
    expect(t.unread()).toEqual([qualify(THERE, 't1')]);
  });

  it('holds an offline thread mark until the thread can be read', async () => {
    const t = await load();
    say(stateOf(THERE), THERE);
    t.machines.machineStatus(THERE, 'offline');
    const threadId = qualify(THERE, 't1');
    await t.marks.markRead({
      key: threadId,
      kind: 'message',
      sessionId: null,
      threadId,
      reason: 'message-to-you',
      handle: 'you',
      news: true,
    });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(t.unread()).toEqual([]);
    expect(calls('mcp:thread:get')).toEqual([]);
    say(stateOf(THERE), THERE);
    const get = calls('mcp:thread:get')[0];
    expect(get).toMatchObject({ threadId });
    const messageId = qualify(THERE, 'm');
    say(
      {
        type: 'mcp:thread',
        requestId: get?.requestId,
        thread: {
          messages: [{ messageId, sentAt: iso(AT), recipients: { you: { status: 'queued' } } }],
        },
      },
      THERE,
    );
    await vi.advanceTimersByTimeAsync(0);
    expect(calls('mcp:markRead')).toEqual([{ type: 'mcp:markRead', messageIds: [messageId] }]);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(t.unread()).toEqual([threadId]);
  });

  it('marks the messages of a thread read, leaving an open question', async () => {
    const t = await load();
    say(stateOf(null, { open: [{ id: 'r', thread: 'other', messageId: 'q', session: 's1' }] }));
    const done = t.marks.markRead({
      key: 'message-to-you:you:t1',
      kind: 'message',
      sessionId: null,
      threadId: 't1',
      reason: 'message-to-you',
      handle: 'you',
      news: true,
    });
    expect(t.unread()).toEqual([]);
    const get = calls('mcp:thread:get')[0];
    const unread = { sentAt: iso(AT), recipients: { you: { status: 'queued' } } };
    say({
      type: 'mcp:thread',
      requestId: get?.requestId,
      thread: {
        messages: [
          { messageId: 'm', ...unread },
          { messageId: 'q', ...unread },
          { messageId: 'fetched-question', kind: 'question', ...unread },
          { messageId: 'fetched-urgent', priority: 'urgent', ...unread },
          { messageId: 'old', sentAt: iso(AT), recipients: { you: { status: 'read' } } },
        ],
      },
    });
    await done;
    expect(calls('mcp:markRead')).toEqual([{ type: 'mcp:markRead', messageIds: ['m'] }]);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(t.unread()).toEqual(['t1']);
  });

  it('dismisses a notice, and shows a later one with the same id', async () => {
    const t = await load();
    const notice = item(null, 'x', { id: 'unsent-notice:codex-1:', reason: 'unsent-notice' });
    say(stateOf(null, { attention: [notice] }));
    await t.marks.markRead({
      key: 'unsent-notice:codex-1:',
      kind: 'message',
      sessionId: null,
      threadId: null,
      reason: 'unsent-notice',
      handle: null,
      news: true,
    });
    expect(t.state()?.attention).toEqual([]);
    expect(calls('mcp:dismissItems')).toHaveLength(1);
    say(stateOf(null, { attention: [{ ...notice, at: iso(AT + 1) }] }));
    expect(t.state()?.attention).toHaveLength(1);
  });

  it('snoozes and mutes through the machine, and shows what its state says', async () => {
    const t = await load();
    say(stateOf(THERE), THERE);
    const sessionId = qualify(THERE, 's1');
    t.marks.snooze({ sessionId });
    t.marks.mute({ threadId: qualify(THERE, 't1') });
    t.marks.unmute({ sessionId });
    expect(calls('attention:quiet')).toEqual([
      { type: 'attention:quiet', target: { sessionId }, until: Date.now() + 600_000 },
      { type: 'attention:quiet', target: { threadId: qualify(THERE, 't1') }, until: 'muted' },
      { type: 'attention:quiet', target: { sessionId }, until: null },
    ]);
    expect(t.state()?.quiet).toEqual({ sessions: {}, threads: {} });
  });
});

describe('an agent that is looked at', () => {
  it.each([
    ['a finished one', agent(null), OWNS, 1],
    ['a ringing one', agent(null, { seenCompletions: 2, attentionReason: 'bell' }), OWNS, 1],
    ['one with nothing new', agent(null, { seenCompletions: 2 }), OWNS, 0],
    ['one whose number the window has not', agent(null, { episode: undefined }), OWNS, 0],
    ['one of an older machine', agent(null), null, 0],
  ])('tells the machine about %s', async (_, session, quiet, sent) => {
    const t = await load();
    say(stateOf(null, { quiet }));
    t.marks.seeAgent(session as never);
    t.marks.seeAgent(session as never);
    expect(calls('attention:seen')).toHaveLength(sent);
  });
});
