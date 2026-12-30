import { needsThere, needYouEntries, projectNeedsYou } from '@conduit/workspace/attention';
import { qualify } from '@conduit/workspace/contracts/machine-id';
import { quitConfirmCopy } from '@conduit/workspace/quit-guard';
import { trayCounts } from '@conduit/workspace/tray-counts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  TRAY_LIMITS,
  type TrayCounts,
} from '../../../../packages/workspace/contracts/tray-protocol';
import { createNeedsCounts } from './needs-counts';

const STARTING = { running: 0, needsYou: 0, health: 'starting', stopping: null };
const busy = { id: 'a', status: 'running', busy: true } as const;
const waiting = { id: 'b', status: 'running', needsAttention: true } as const;
const quiet = { requests: { open: [] }, waitingAsks: 0 };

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

it('counts an agent that waits on an approval and is blocked too only once', () => {
  const { counts, published, settle, snapshot } = setup();
  snapshot();
  const blocked = { id: 'a', status: 'running', attentionReason: 'blocked' } as const;
  counts.sessions([blocked]);
  counts.needs({ ...quiet, waitingAsks: 1, awaitingApproval: ['a'] });
  settle();
  expect(published.at(-1)?.needsYou).toBe(1);
});

it('counts the messages on other machines that the window says need you, as the bell does', () => {
  const { counts, published, settle, snapshot } = setup();
  snapshot();
  const item = (id: string, urgent: boolean) => ({
    id,
    reason: urgent ? ('message-to-you' as const) : ('unsent-notice' as const),
    handle: 'worker',
    sessionId: null,
    threadId: null,
    messageId: null,
    at: '',
    urgent,
  });
  const there = [
    item(qualify('00000000-0000-4000-8000-00000000000b', 'urgent'), true),
    {
      ...item(qualify('00000000-0000-4000-8000-00000000000b', 'paused'), false),
      reason: 'thread-paused' as const,
    },
    item(qualify('00000000-0000-4000-8000-00000000000b', 'news'), false),
  ];
  const rows = needYouEntries([waiting], [item('here', true), ...there], new Map(), 0);
  const bell = projectNeedsYou({
    requests: [],
    requestSession: () => null,
    accessCount: 0,
    approvals: [],
    messages: rows.filter((r) => r.kind === 'message'),
    agents: [{ sessionId: 'b' }],
  }).count;
  counts.needs({ ...quiet, attention: [item('here', true)] });
  counts.messagesThere(needsThere(there, undefined, new Map(), 0));
  settle();
  expect(published.at(-1)?.needsYou).toBe(bell);
  expect(bell).toBe(4);
});

it('counts access requests and Library reviews independently', () => {
  vi.useFakeTimers();
  try {
    const { counts, published, settle, snapshot } = setup();
    snapshot();
    settle();
    const before = published.at(-1)?.needsYou ?? 0;
    counts.accessRequests(2);
    counts.libraryApprovals(3);
    settle();
    expect(published.at(-1)?.needsYou).toBe(before + 5);
    counts.accessRequests(0);
    settle();
    expect(published.at(-1)?.needsYou).toBe(before + 3);
    counts.libraryApprovals(0);
    settle();
    expect(published.at(-1)?.needsYou).toBe(before);
  } finally {
    vi.useRealTimers();
  }
});

it('keeps Bell, Dock, tray and quit counts aligned', () => {
  const { counts, published, settle, snapshot } = setup();
  snapshot();
  const local = { id: 'local-stuck', status: 'running', attentionReason: 'stuck' } as const;
  const localRequest = { session: 'local-request', machine: 'local' } as const;
  const requests = [localRequest];
  const message = {
    id: 'message',
    reason: 'message-to-you',
    handle: 'worker',
    sessionId: null,
    threadId: 'thread',
    messageId: 'message',
    at: '',
  } as const;
  const accessCount = 1;
  const libraryCount = 2;
  const bell = projectNeedsYou({
    requests,
    requestSession: (r) => r.session,
    accessCount,
    libraryCount,
    approvals: [{ sessionId: 'awaiting-approval' }],
    messages: [message],
    agents: [{ sessionId: local.id }],
  });
  const need = {
    openRequests: requests,
    waitingAsks: 1,
    attention: [message],
    accessCount,
    libraryCount,
  };
  counts.sessions([local]);
  counts.needs({ requests: { open: requests }, waitingAsks: 1, attention: [message] });
  counts.accessRequests(accessCount);
  counts.libraryApprovals(libraryCount);
  settle();
  const tray = trayCounts([local], 'ready', null, need);
  const quit = quitConfirmCopy({
    reason: 'quit',
    running: 1,
    busy: 0,
    accessRequests: accessCount,
    needsYou: bell.count - accessCount,
  });
  expect(bell.count).toBe(7);
  expect(tray.needsYou).toBe(bell.count);
  expect(published.at(-1)?.needsYou).toBe(bell.count);
  expect(quit.body).toContain(`${bell.count - accessCount} items need your attention`);
});
