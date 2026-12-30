import { describe, expect, it } from 'vitest';
import { attentionClass, attentionSessions, needYouEntries, silencesRunEnd } from '../attention';
import type { RequestSource } from '../conduit-mcp/request-types';
import type { McpAttentionItem, McpAttentionReason } from '../conduit-mcp/types';
import { qualify } from '../contracts/machine-id';
import type { RuntimeHealth, SessionView } from '../contracts/server-protocol';
import { runningSessions } from '../quit-guard';
import type { AttentionReason } from '../types';
import { trayCounts } from './tray-counts';

const NO_NEEDS = { openRequests: [], waitingAsks: 0 };
const request = (session: string | null, source: RequestSource) => ({
  session,
  source,
  machine: 'local',
});

describe('trayCounts', () => {
  it('a waiting ask counts once in needsYou, with no request in the open list', () => {
    const waitingPermission = { openRequests: [], waitingAsks: 1 };
    expect(trayCounts([], 'ready', null, waitingPermission).needsYou).toBe(1);
  });

  const sessions = [
    { id: 'a', status: 'running', needsAttention: true },
    { id: 'b', status: 'running', needsAttention: true, busy: true },
    { id: 'c', status: 'running', busy: false },
    { id: 'd', status: 'exited', needsAttention: true },
    { id: 'e', status: 'stale', needsAttention: true },
  ] as const;

  it('shares running and attention derivations, without changing the input', () => {
    const before = structuredClone(sessions);
    expect(trayCounts(sessions, 'ready', null, NO_NEEDS)).toEqual({
      running: runningSessions(sessions).length,
      needsYou: attentionSessions(runningSessions(sessions)).length,
      health: 'ready',
      stopping: null,
    });
    expect(trayCounts(sessions, 'ready', null, NO_NEEDS)).toMatchObject({
      running: 3,
      needsYou: 1,
    });
    expect(sessions).toEqual(before);
  });

  const twoAttention = [
    { id: 'a', status: 'running', needsAttention: true },
    { id: 'f', status: 'running', needsAttention: true },
  ] as const;

  it('counts open requests and waiting asks', () => {
    const needs = {
      openRequests: [request('c', 'agent'), request(null, 'message')],
      waitingAsks: 3,
    };
    expect(trayCounts(sessions, 'ready', null, needs)).toMatchObject({ needsYou: 6 });
  });

  it('a session with an open attend request is counted once', () => {
    const needs = { openRequests: [request('a', 'observed')], waitingAsks: 0 };
    expect(trayCounts(twoAttention, 'ready', null, needs)).toMatchObject({ needsYou: 2 });
  });

  it('a session with an open scheduler request is counted once', () => {
    const needs = { openRequests: [request('a', 'scheduler')], waitingAsks: 0 };
    expect(trayCounts(twoAttention, 'ready', null, needs)).toMatchObject({ needsYou: 2 });
  });

  it('a session that asked and also needs attention is counted once', () => {
    const needs = {
      openRequests: [request('a', 'message'), request('a', 'agent')],
      waitingAsks: 0,
    };
    expect(trayCounts(twoAttention, 'ready', null, needs)).toMatchObject({ needsYou: 3 });
  });

  it('a question message request counts once', () => {
    const quiet = [{ id: 'c', status: 'running', busy: false }] as const;
    const needs = { openRequests: [request('c', 'message')], waitingAsks: 0 };
    expect(trayCounts(quiet, 'ready', null, needs)).toMatchObject({ running: 1, needsYou: 1 });
  });

  it.each<RuntimeHealth['state']>(['ready', 'starting', 'degraded', 'unavailable'])(
    'preserves %s health and the stopping reason at zero sessions',
    (health) => {
      expect(trayCounts([], health, 'stopAll', NO_NEEDS)).toEqual({
        running: 0,
        needsYou: 0,
        health,
        stopping: 'stopAll',
      });
    },
  );

  it('accepts the server SessionView and preserves generic running-session fields', () => {
    const serverSessions: readonly SessionView[] = [];
    expect(trayCounts(serverSessions, 'ready', 'idle', NO_NEEDS).stopping).toBe('idle');
    const minimal = [{ id: 'x', status: 'running', terminal: 'hc-1' }] as const;
    expect(runningSessions(minimal)[0]).toBe(minimal[0]);
    expect(runningSessions(minimal)[0].terminal).toBe('hc-1');
  });
});

it('counts one blocked agent with or without its request and omits an unseen completion', () => {
  const sessions = [
    { id: 'blocked', status: 'running', busy: true, attentionReason: 'blocked' },
    { id: 'finished', status: 'running', needsAttention: true, attentionReason: null },
  ] as const;
  expect(trayCounts(sessions, 'ready', null, NO_NEEDS).needsYou).toBe(1);
  const requested = { openRequests: [request('blocked', 'observed')], waitingAsks: 0 };
  expect(trayCounts(sessions, 'ready', null, requested).needsYou).toBe(1);
});

it('counts an agent on another machine once, with or without its request', () => {
  const machine = '00000000-0000-4000-8000-00000000000b';
  const needs = { ...NO_NEEDS, remoteAgents: [{ machine, session: 'one' }] };
  expect(trayCounts([], 'ready', null, needs).needsYou).toBe(1);
  const asked = {
    ...needs,
    openRequests: [
      {
        session: qualify(machine, 'one'),
        machine,
        remote: { machineName: 'Mac', stale: false, permission: null },
      },
    ],
  };
  expect(trayCounts([], 'ready', null, asked).needsYou).toBe(1);
});

it('counts a question an agent of another machine asks here', () => {
  const needs = { ...NO_NEEDS, remoteAskCount: 1 };
  expect(trayCounts([], 'ready', null, needs).needsYou).toBe(1);
});

it('counts an agent elsewhere once per question, and the questions that wait on other machines', () => {
  const machine = '00000000-0000-4000-8000-00000000000b';
  const agent = (questions: number) => ({ machine, session: 'one', questions });
  const count = (needs: Parameters<typeof trayCounts>[3]) =>
    trayCounts([], 'ready', null, needs).needsYou;
  expect(count({ ...NO_NEEDS, remoteAgents: [agent(3)] })).toBe(3);
  expect(count({ ...NO_NEEDS, remoteAgents: [agent(0)] })).toBe(1);
  expect(count({ ...NO_NEEDS, machineQuestions: 2 })).toBe(2);
});

const item = (
  reason: McpAttentionReason,
  over: Partial<McpAttentionItem> = {},
): McpAttentionItem => ({
  id: `${reason}:${over.sessionId ?? ''}`,
  reason,
  handle: 'codex-2',
  sessionId: null,
  threadId: 't1',
  messageId: null,
  at: '2026-10-25T10:00:00.000Z',
  ...over,
});
const agent = (id: string, attentionReason: 'blocked' | 'bell' | 'stuck') =>
  ({ id, status: 'running', attentionReason }) as const;

it('counts what needs me and leaves news out', () => {
  const needs = {
    ...NO_NEEDS,
    attention: [
      item('thread-paused'),
      item('urgent-waiting'),
      item('message-to-you', { urgent: true }),
      item('message-to-you', { urgent: false, threadId: 't2', id: 'plain' }),
      item('unread-after-renotice'),
      item('unsent-notice'),
    ],
  };
  const sessions = [agent('a', 'blocked'), agent('b', 'stuck'), agent('c', 'bell')];
  expect(trayCounts(sessions, 'ready', null, needs).needsYou).toBe(5);
});

it('counts a muted agent that needs me, and nothing of a snoozed one but its approval', () => {
  const sessions = [agent('muted', 'blocked'), agent('snoozed', 'blocked')];
  const needs = {
    openRequests: [],
    waitingAsks: 1,
    attention: [item('urgent-waiting', { sessionId: 'snoozed' })],
    quiet: { sessions: { muted: 'muted' as const, snoozed: 2000 }, threads: {} },
  };
  // The ask and the muted agent.
  expect(trayCounts(sessions, 'ready', null, needs, 1000).needsYou).toBe(2);
  expect(trayCounts(sessions, 'ready', null, needs, 3000).needsYou).toBe(4);
});

describe('the tray counts what the bell lists as needing you', () => {
  const agent = (id: string, attentionReason: 'blocked' | 'stuck' | 'bell') => ({
    id,
    status: 'running' as const,
    attentionReason,
  });
  const sessions = [agent('a', 'blocked'), agent('b', 'stuck'), agent('c', 'bell')];
  const message = (id: string, over: Partial<McpAttentionItem>): McpAttentionItem => ({
    id,
    reason: 'message-to-you',
    handle: 'you',
    sessionId: null,
    threadId: id,
    messageId: null,
    at: '2026-12-28T10:00:00.000Z',
    urgent: false,
    ...over,
  });
  const items = [
    message('plain', { senders: ['a'] }),
    message('urgent', { urgent: true, senders: ['a'] }),
    message('other', { urgent: true, senders: ['c'] }),
    message('waiting', { reason: 'urgent-waiting', sessionId: 'b', urgent: true }),
  ];
  const none = { sessions: {}, threads: {} };
  const later = Date.parse('2026-12-28T11:00:00.000Z');

  it.each([
    ['nothing quiet', none, 5],
    ['a snoozed agent and sender', { ...none, sessions: { a: later } }, 3],
    ['a muted agent and sender', { ...none, sessions: { a: 'muted' as const } }, 5],
    ['another snoozed agent', { ...none, sessions: { b: later, c: later } }, 2],
    ['a snoozed thread', { ...none, threads: { urgent: later } }, 4],
    ['a muted thread', { ...none, threads: { urgent: 'muted' as const } }, 5],
  ])('with %s', (_, quiet, expected) => {
    const now = later - 1_000;
    const bell = needYouEntries(sessions, items, new Map(), now, [], [], quiet);
    const tray = trayCounts(sessions, 'ready', null, { ...NO_NEEDS, attention: items, quiet }, now);
    expect(bell.filter((e) => !e.news)).toHaveLength(expected);
    expect(tray.needsYou).toBe(expected);
  });

  it('counts an agent once that waits on an approval and is blocked too', () => {
    const tray = trayCounts([agent('a', 'blocked')], 'ready', null, {
      ...NO_NEEDS,
      waitingAsks: 1,
      awaitingApproval: ['a'],
    });
    expect(tray.needsYou).toBe(1);
  });
});

// A new reason has to be listed here, and then every surface has to agree on it.
const REASONS: Record<NonNullable<AttentionReason>, true> = {
  blocked: true,
  stuck: true,
  bell: true,
};

it.each(Object.keys(REASONS) as (keyof typeof REASONS)[])(
  'agrees with the bell and the alert on an agent that is %s',
  (attentionReason) => {
    const sessions = [{ id: 'a', status: 'running' as const, attentionReason }];
    const needs = attentionClass({ kind: 'agent', state: attentionReason }) === 'needs';
    const bell = needYouEntries(sessions, [], new Map(), 0).filter((e) => !e.news);
    expect(bell).toHaveLength(needs ? 1 : 0);
    expect(trayCounts(sessions, 'ready', null, NO_NEEDS).needsYou).toBe(needs ? 1 : 0);
    const quiet = { sessions: { a: 'muted' as const }, threads: {} };
    expect(silencesRunEnd('a', attentionReason, quiet, 0)).toBe(!needs);
  },
);
