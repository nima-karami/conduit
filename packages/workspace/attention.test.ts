import { describe, expect, it } from 'vitest';
import {
  applySnooze,
  attentionChipLabel,
  attentionClass,
  attentionEntries,
  attentionSessions,
  needYouEntries,
  nextSnoozeExpiry,
  pruneSnoozed,
  SNOOZE_MS,
  silencesRunEnd,
  visibleSessionIds,
} from './attention';
import type { McpAttentionItem } from './conduit-mcp/types';
import type { Session } from './types';

type Flags = Pick<Session, 'status' | 'busy' | 'needsAttention' | 'attentionReason'> & {
  id: string;
};

const s = (id: string, over: Partial<Flags> = {}): Flags => ({
  id,
  status: 'running',
  busy: false,
  needsAttention: false,
  ...over,
});

describe('visibleSessionIds', () => {
  it('reports the active session and the split pane', () => {
    expect(visibleSessionIds('a', 'b')).toEqual(['a', 'b']);
  });

  it('drops the empty slots', () => {
    expect(visibleSessionIds('a', null)).toEqual(['a']);
    expect(visibleSessionIds(null, 'b')).toEqual(['b']);
    expect(visibleSessionIds(undefined, undefined)).toEqual([]);
    expect(visibleSessionIds('', null)).toEqual([]);
  });

  it('dedupes a split that is the active session', () => {
    expect(visibleSessionIds('a', 'a')).toEqual(['a']);
  });
});

describe('attentionSessions', () => {
  it('selects only running sessions that are waiting on the user', () => {
    const list = [
      s('a'),
      s('b', { needsAttention: true }),
      s('c', { busy: true, needsAttention: true }),
      s('d', { status: 'exited', needsAttention: true }),
      s('e', { needsAttention: true }),
    ];
    expect(attentionSessions(list).map((x) => x.id)).toEqual(['b', 'e']);
  });

  it('is empty when nothing is waiting', () => {
    expect(attentionSessions([s('a'), s('b', { busy: true })])).toEqual([]);
    expect(attentionSessions([])).toEqual([]);
  });

  it('keeps list order, so the chip focuses the topmost waiting session', () => {
    const list = [s('x', { needsAttention: true }), s('y', { needsAttention: true })];
    expect(attentionSessions(list)[0].id).toBe('x');
  });
});

describe('attentionChipLabel', () => {
  it('is suppressed at zero rather than rendered as "0"', () => {
    expect(attentionChipLabel(0)).toBeNull();
    expect(attentionChipLabel(-1)).toBeNull();
  });

  it('agrees with itself in number', () => {
    expect(attentionChipLabel(1)).toBe('1 needs you');
    expect(attentionChipLabel(2)).toBe('2 need you');
    expect(attentionChipLabel(11)).toBe('11 need you');
  });
});

describe('Snooze (D16)', () => {
  const T0 = 1_000_000;
  const waiting = [s('a', { needsAttention: true }), s('b', { needsAttention: true })];

  it('silences one session for ten minutes and leaves the rest alone', () => {
    const snoozed = new Map([['a', T0 + SNOOZE_MS]]);
    const after = applySnooze(waiting, snoozed, T0);
    expect(attentionSessions(after).map((x) => x.id)).toEqual(['b']);
    expect(SNOOZE_MS).toBe(10 * 60 * 1000);
  });

  it('does not mutate the session — the host flag is untouched, so nothing answers the prompt', () => {
    const snoozed = new Map([['a', T0 + SNOOZE_MS]]);
    applySnooze(waiting, snoozed, T0);
    expect(waiting[0].needsAttention).toBe(true);
  });

  it('raises the session again once the window lapses', () => {
    const snoozed = new Map([['a', T0 + SNOOZE_MS]]);
    const after = applySnooze(waiting, snoozed, T0 + SNOOZE_MS + 1);
    expect(attentionSessions(after).map((x) => x.id)).toEqual(['a', 'b']);
  });

  it('is a no-op for a session that is not waiting', () => {
    const quiet = [s('a')];
    expect(applySnooze(quiet, new Map([['a', T0 + SNOOZE_MS]]), T0)).toEqual(quiet);
  });

  it('prunes lapsed entries and keeps the same map when none lapsed', () => {
    const snoozed = new Map([
      ['a', T0 + 10],
      ['b', T0 + 20],
    ]);
    expect(pruneSnoozed(snoozed, T0)).toBe(snoozed);
    expect([...pruneSnoozed(snoozed, T0 + 15).keys()]).toEqual(['b']);
    expect(pruneSnoozed(snoozed, T0 + 100).size).toBe(0);
  });

  it('reports the earliest expiry so one timer covers every snooze', () => {
    expect(nextSnoozeExpiry(new Map())).toBeUndefined();
    expect(
      nextSnoozeExpiry(
        new Map([
          ['a', T0 + 50],
          ['b', T0 + 10],
        ]),
      ),
    ).toBe(T0 + 10);
  });
});

describe('attentionEntries (conduit-mcp §8 chip)', () => {
  const item = (o: Partial<McpAttentionItem>): McpAttentionItem => ({
    id: 'urgent-waiting:codex-2:m1',
    reason: 'urgent-waiting',
    handle: 'codex-2',
    sessionId: 'b',
    threadId: 't1',
    messageId: 'm1',
    at: '2026-10-25T10:00:00.000Z',
    ...o,
  });
  const NOW = 1_000_000;

  it('session entries first, then items by at', () => {
    const sessions = [s('a', { needsAttention: true }), s('b')];
    const items = [
      item({ id: 'late', at: '2026-10-25T11:00:00.000Z' }),
      item({ id: 'early', at: '2026-10-25T09:00:00.000Z', reason: 'message-to-you' }),
    ];
    const entries = attentionEntries(sessions, items, new Map(), NOW);
    expect(entries.map((e) => e.key)).toEqual(['session:a', 'early', 'late']);
    expect(entries[0]).toMatchObject({ kind: 'session', sessionId: 'a', reason: null });
    expect(entries[1]).toMatchObject({ kind: 'message', threadId: 't1', reason: 'message-to-you' });
  });

  it('items of a snoozed session are hidden; thread items stay', () => {
    const sessions = [s('b', { needsAttention: true })];
    const items = [item({ id: 'tied' }), item({ id: 'thread', sessionId: null })];
    const snoozed = new Map([['b', NOW + SNOOZE_MS]]);
    expect(attentionEntries(sessions, items, snoozed, NOW).map((e) => e.key)).toEqual(['thread']);
    // A lapsed snooze hides nothing.
    const lapsed = new Map([['b', NOW - 1]]);
    expect(attentionEntries(sessions, items, lapsed, NOW).map((e) => e.key)).toEqual([
      'session:b',
      'tied',
      'thread',
    ]);
  });

  it('count includes items', () => {
    const sessions = [s('a', { needsAttention: true })];
    expect(attentionChipLabel(attentionEntries(sessions, [item({})], new Map(), NOW).length)).toBe(
      '2 need you',
    );
  });
});

describe('attentionEntries with asks', () => {
  const NOW = 1_000_000;
  const ask = { askId: 'a1', callerSessionId: 's1', callerHandle: 'fake-1' };

  it('asks come first and are not snoozable', () => {
    const sessions = [s('s1', { needsAttention: true }), s('s2', { needsAttention: true })];
    const snoozed = new Map([['s1', NOW + SNOOZE_MS]]);
    const entries = attentionEntries(sessions, [], snoozed, NOW, [ask]);
    expect(entries.map((e) => e.key)).toEqual(['ask:a1', 'session:s2']);
    expect(entries[0]).toEqual({
      key: 'ask:a1',
      kind: 'ask',
      sessionId: 's1',
      threadId: null,
      reason: null,
      handle: 'fake-1',
    });
  });

  it('chip label counts asks', () => {
    const sessions = [s('s2', { needsAttention: true })];
    const entries = attentionEntries(sessions, [], new Map(), NOW, [ask, { ...ask, askId: 'a2' }]);
    expect(attentionChipLabel(entries.length)).toBe('3 need you');
  });
});

describe('needYouEntries (sidebar-agent-tree spec §4 footer projection)', () => {
  const NOW = 1_000_000;
  const msg = (id: string, at: string, sessionId: string | null = null): McpAttentionItem => ({
    id,
    reason: 'message-to-you',
    handle: 'codex-2',
    sessionId,
    threadId: 't1',
    messageId: id,
    at,
  });
  const ask = { askId: 'k1', callerSessionId: 'c', callerHandle: 'fake-1' };

  it('counts reason-bearing sessions, even busy, and drops legacy finished-unseen ones', () => {
    const sessions = [
      s('legacy', { needsAttention: true }),
      s('blocked', { attentionReason: 'blocked', busy: true }),
      s('bell', { attentionReason: 'bell' }),
      s('quiet'),
    ];
    expect(needYouEntries(sessions, [], new Map(), NOW).map((e) => e.key)).toEqual([
      'session:blocked',
      'session:bell',
    ]);
  });

  it('keeps asks first, reason sessions in input order, then messages by time', () => {
    const sessions = [s('b', { attentionReason: 'bell' }), s('a', { attentionReason: 'blocked' })];
    const items = [
      msg('late', '2026-10-25T11:00:00.000Z'),
      msg('early', '2026-10-25T09:00:00.000Z'),
    ];
    const entries = needYouEntries(sessions, items, new Map(), NOW, [ask]);
    expect(entries.map((e) => e.key)).toEqual([
      'ask:k1',
      'session:b',
      'session:a',
      'early',
      'late',
    ]);
    expect(entries[0]).toMatchObject({ kind: 'ask', sessionId: 'c', handle: 'fake-1' });
  });

  it('asks lead, then requests, and a session with an open request is not counted again', () => {
    const sessions = [s('a', { attentionReason: 'blocked' }), s('b', { attentionReason: 'bell' })];
    const entries = needYouEntries(
      sessions,
      [],
      new Map(),
      NOW,
      [ask],
      [
        { id: 'r1', session: 'a' },
        { id: 'r2', session: null },
      ],
    );
    expect(entries.map((e) => e.key)).toEqual(['ask:k1', 'request:r1', 'request:r2', 'session:b']);
    expect(entries[1]).toMatchObject({ kind: 'request', requestId: 'r1', sessionId: 'a' });
  });

  it('an ask alone adds no session entry', () => {
    const entries = needYouEntries([s('c')], [], new Map(), NOW, [ask]);
    expect(entries.map((e) => e.key)).toEqual(['ask:k1']);
  });

  it('snooze hides a reason session and its items, never its ask', () => {
    const sessions = [s('c', { attentionReason: 'blocked' })];
    const snoozed = new Map([['c', NOW + SNOOZE_MS]]);
    const entries = needYouEntries(
      sessions,
      [msg('tied', '2026-10-25T09:00:00.000Z', 'c')],
      snoozed,
      NOW,
      [ask],
    );
    expect(entries.map((e) => e.key)).toEqual(['ask:k1']);
  });

  it('never mutates the input sessions, and the legacy aggregator still reads needsAttention', () => {
    const sessions = [
      s('a', { attentionReason: 'blocked', busy: true }),
      s('l', { needsAttention: true }),
    ];
    const copy = structuredClone(sessions);
    needYouEntries(sessions, [], new Map(), NOW);
    expect(sessions).toEqual(copy);
    expect(attentionEntries(sessions, [], new Map(), NOW).map((e) => e.key)).toEqual(['session:l']);
  });
});

describe('needYouEntries — stuck sessions (CON-151)', () => {
  it('a stuck session is one needs-you entry carrying the reason, outranking busy', () => {
    const sessions = [
      {
        ...s('a', { busy: true, attentionReason: 'stuck' }),
        stuckReason: 'Codex usage limit reached',
      },
      s('b'),
    ];
    const entries = needYouEntries(sessions, [], new Map(), 0);
    expect(entries).toEqual([
      expect.objectContaining({
        key: 'session:a',
        sessionId: 'a',
        detail: 'Codex usage limit reached',
      }),
    ]);
  });
});

describe('attentionClass: what needs me and what is news', () => {
  it.each(['ask', 'request', 'access', 'library'] as const)('%s needs me', (kind) => {
    expect(attentionClass({ kind })).toBe('needs');
  });

  it('a failed action is news', () => {
    expect(attentionClass({ kind: 'failure' })).toBe('news');
  });

  it.each([
    ['blocked', 'needs'],
    ['stuck', 'needs'],
    ['bell', 'news'],
    ['done', 'news'],
  ] as const)('an agent that is %s: %s', (state, expected) => {
    expect(attentionClass({ kind: 'agent', state })).toBe(expected);
  });

  it.each([
    ['thread-paused', undefined, 'needs'],
    ['urgent-waiting', undefined, 'needs'],
    ['message-to-you', true, 'needs'],
    ['message-to-you', false, 'news'],
    // An older engine doesn't say, so it counts as it did.
    ['message-to-you', undefined, 'needs'],
    ['unread-after-renotice', undefined, 'news'],
    ['unread-after-renotice', true, 'needs'],
    ['unsent-notice', undefined, 'news'],
  ] as const)('a %s message, urgent %s: %s', (reason, urgent, expected) => {
    expect(attentionClass({ kind: 'message', reason, urgent })).toBe(expected);
  });
});

describe('needYouEntries: news and quiet', () => {
  const NOW = 1_000_000;
  const item = (id: string, over: Partial<McpAttentionItem> = {}): McpAttentionItem => ({
    id,
    reason: 'unsent-notice',
    handle: 'codex-2',
    sessionId: 'a',
    threadId: 't1',
    messageId: null,
    at: '2026-10-25T10:00:00.000Z',
    ...over,
  });
  const ask = { askId: 'k', callerSessionId: 'a', callerHandle: 'fake-1' };
  const quiet = (
    sessions: Record<string, number | 'muted'> = {},
    threads: Record<string, number | 'muted'> = {},
  ) => ({ sessions, threads });
  const listed = (entries: ReturnType<typeof needYouEntries>) =>
    entries.map((e) => `${e.key}${e.news ? ' news' : ''}`);

  it('marks a rung bell and news messages as news', () => {
    const entries = needYouEntries(
      [s('a', { attentionReason: 'bell' }), s('b', { attentionReason: 'blocked' })],
      [item('to-you', { reason: 'message-to-you', sessionId: null, urgent: false })],
      new Map(),
      NOW,
    );
    expect(listed(entries)).toEqual(['session:a news', 'session:b', 'to-you news']);
  });

  it.each([
    ['a blocked agent', [s('a', { attentionReason: 'blocked' })], [], []],
    ['a waiting ask', [s('a')], [ask], []],
    ['an open request', [s('a')], [], [{ id: 'r', session: 'a' }]],
  ] as const)('holds back the news of %s', (_, sessions, asks, requests) => {
    const entries = needYouEntries(sessions, [item('n')], new Map(), NOW, asks, requests);
    expect(entries.map((e) => e.key)).not.toContain('n');
    expect(entries).toHaveLength(1);
  });

  it('gives an agent one news row', () => {
    const entries = needYouEntries(
      [s('a', { attentionReason: 'bell' })],
      [item('n'), item('m', { reason: 'unread-after-renotice' })],
      new Map(),
      NOW,
    );
    expect(listed(entries)).toEqual(['session:a news']);
  });

  it('a muted agent that is blocked still shows; its news does not', () => {
    const muted = quiet({ a: 'muted', b: 'muted' });
    const entries = needYouEntries(
      [s('a', { attentionReason: 'blocked' }), s('b', { attentionReason: 'bell' })],
      [
        item('notice', { sessionId: 'b' }),
        item('urgent', { reason: 'urgent-waiting', sessionId: 'b' }),
      ],
      new Map(),
      NOW,
      [],
      [],
      muted,
    );
    expect(listed(entries)).toEqual(['session:a', 'urgent']);
  });

  it('snooze hides everything of the agent, but not an approval a call waits on', () => {
    const entries = needYouEntries(
      [s('a', { attentionReason: 'blocked' })],
      [item('urgent', { reason: 'urgent-waiting' })],
      new Map(),
      NOW,
      [ask],
      [],
      quiet({ a: NOW + 1 }),
    );
    expect(listed(entries)).toEqual(['ask:k']);
    const lapsed = needYouEntries(
      [s('a', { attentionReason: 'blocked' })],
      [],
      new Map(),
      NOW,
      [],
      [],
      quiet({ a: NOW }),
    );
    expect(listed(lapsed)).toEqual(['session:a']);
  });

  it('a muted thread keeps what needs me, and a sender that is muted silences its message', () => {
    const toMe = (id: string, over: Partial<McpAttentionItem>) =>
      item(id, { reason: 'message-to-you', sessionId: null, urgent: false, ...over });
    const entries = needYouEntries(
      [],
      [
        toMe('in-thread', { threadId: 'muted' }),
        item('paused', { reason: 'thread-paused', sessionId: null, threadId: 'muted' }),
        toMe('from-muted', { threadId: 't2', senders: ['a'] }),
        toMe('from-both', { threadId: 't3', senders: ['a', 'b'] }),
        toMe('urgent', { threadId: 't4', senders: ['a'], urgent: true }),
      ],
      new Map(),
      NOW,
      [],
      [],
      quiet({ a: 'muted' }, { muted: 'muted' }),
    );
    expect(entries.map((e) => e.key).sort()).toEqual(['from-both', 'paused', 'urgent']);
  });
});

describe('silencesRunEnd', () => {
  const quiet = { sessions: { m: 'muted' as const, z: 2000 }, threads: {} };

  it('keeps the sound of a muted or snoozed agent that only finished or rang', () => {
    for (const id of ['m', 'z']) {
      expect(silencesRunEnd(id, null, quiet, 1000)).toBe(true);
      expect(silencesRunEnd(id, 'bell', quiet, 1000)).toBe(true);
    }
    expect(silencesRunEnd('other', null, quiet, 1000)).toBe(false);
    expect(silencesRunEnd('z', null, quiet, 3000)).toBe(false);
  });

  it('keeps the call of a snoozed agent that is blocked or stuck, never of a muted one', () => {
    for (const reason of ['blocked', 'stuck'] as const) {
      expect(silencesRunEnd('z', reason, quiet, 1000)).toBe(true);
      expect(silencesRunEnd('m', reason, quiet, 1000)).toBe(false);
    }
  });
});

describe('needYouEntries: an agent that waits on an approval', () => {
  it('has the approval as its one row when it is blocked too', () => {
    const blocked = { id: 'a', status: 'running' as const, attentionReason: 'blocked' as const };
    const ask = { askId: 'k', callerSessionId: 'a', callerHandle: 'fake-1' };
    const entries = needYouEntries([blocked], [], new Map(), 0, [ask]);
    expect(entries.map((e) => e.key)).toEqual(['ask:k']);
  });
});

describe('attentionClass: a reason this build does not know', () => {
  it('counts as a need, for an agent and for a message', () => {
    const later = 'wedged' as 'blocked';
    expect(attentionClass({ kind: 'agent', state: later })).toBe('needs');
    const reason = 'owner-wanted' as 'thread-paused';
    expect(attentionClass({ kind: 'message', reason, urgent: false })).toBe('needs');
  });
});

describe('needYouEntries, agents that finished unseen', () => {
  const NOW = 1_000_000;
  const sessions = [
    s('a'),
    s('b', { attentionReason: 'blocked' }),
    s('c', { attentionReason: 'bell' }),
  ];
  const done = [{ id: 'a' }, { id: 'b' }, { id: 'c' }, { id: 'far', name: 'Far on Tower' }];
  const rows = (
    snoozed = new Map<string, number>(),
    quiet?: Parameters<typeof needYouEntries>[6],
  ) => needYouEntries(sessions, [], snoozed, NOW, [], [], quiet, done);

  it('lists one row of news for each, after what needs you', () => {
    expect(rows().map((e) => [e.key, e.news ?? false])).toEqual([
      ['session:b', false],
      ['session:c', true],
      ['session:a', true],
      ['session:far', true],
    ]);
    expect(rows().find((e) => e.sessionId === 'far')?.agentStatus).toEqual({
      name: 'Far on Tower',
      text: 'Finished',
    });
  });

  it('leaves out one that is snoozed or muted', () => {
    const quiet = { sessions: { a: 'muted' as const, far: NOW + 1 }, threads: {} };
    expect(rows(new Map([['c', NOW + 1]]), quiet).map((e) => e.key)).toEqual(['session:b']);
  });
});
