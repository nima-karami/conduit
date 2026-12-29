import type { AccessCheck, Principal } from '@conduit/protocol/network/access';
import type { RequestView } from '@conduit/workspace/conduit-mcp/request-types';
import { emptyPolicyUi, type McpUiState } from '@conduit/workspace/conduit-mcp/ui-types';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { testTempDir } from '../../../test/helpers/temp-roots';
import { createHost } from './host';
import { hostDeps } from './host-deps.fake';
import { made } from './outbox';
import { createStatePart } from './state-part';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

function sampleMcpState() {
  const badge = {
    handle: 'visible',
    unread: 12,
    urgent: 9,
    paused: false,
    unavailable: null,
    connected: true,
    gate: null,
    extra: 'not listed',
  };
  const request: RequestView = {
    id: 'one',
    origin: 'here',
    source: 'agent',
    kind: 'confirm',
    requester: 'visible',
    session: 'one',
    space: null,
    lead: 'private-lead',
    machine: 'here',
    title: 'Continue?',
    body: 'Visible question',
    options: [],
    multi: false,
    draft: null,
    thread: 'private-thread',
    messageId: null,
    blocked: null,
    priority: 'normal',
    createdAt: 'now',
    expiresAt: null,
    default: null,
    contentKey: 'key',
    state: 'open',
    endedAt: null,
    answer: null,
    withdrawnBy: null,
    withdrawReason: null,
    supersededBy: null,
    deliveredAt: null,
    permission: null,
    waiting: true,
    waitingUntil: null,
  };
  Object.assign(request, {
    waitsIn: { name: 'private' },
    withheldRules: ['private'],
    extra: 'not listed',
  });
  const state: McpUiState = {
    enabled: true,
    loading: false,
    storeError: 'private',
    native: {},
    sessions: { one: badge, two: { ...badge, handle: 'hidden' } },
    threads: [],
    attention: [],
    youUnread: 34,
    youUrgent: 2,
    youUnreadByThread: [{ participants: ['hidden'], count: 34, urgent: 0 }],
    switchable: ['one', 'two'],
    notConnected: {
      one: { cli: 'claude', install: 'not-installed', launch: 1, reason: 'no-initialize' },
    },
    awaitingApproval: ['one', 'two'],
    waitingAsks: 3,
    requests: {
      open: [
        request,
        {
          ...request,
          id: 'linked',
          remote: { machineName: 'Linked machine' },
        },
        { ...request, id: 'two', session: 'two', body: 'hidden' },
        { ...request, id: 'owner', session: null, body: 'private' },
      ],
      ended: [
        {
          ...request,
          state: 'answered',
          answer: { outcome: 'approved', answeredBy: { kind: 'you', windowId: 21 }, at: 'then' },
        },
      ],
    },
    policy: { ...emptyPolicyUi(), editToken: 'private' },
    quiet: { sessions: { one: 'muted' }, threads: { 'private-thread': 'muted' } },
  };
  return { ...state, extra: 'not listed' };
}
function setup(
  level: 'owner' | 'control' | 'view',
  who: Principal = { person: 'me', device: 'phone', via: 'client' },
) {
  const state = sampleMcpState();
  let removed = false;
  const access: Pick<AccessCheck, 'decide'> = {
    decide: (_, action, on) => {
      if (!removed && level === 'owner') return { ok: true, files: 'owner' };
      if (
        !removed &&
        on.kind === 'session' &&
        on.session === 'one' &&
        (action === 'view' || level === 'control')
      )
        return { ok: true, files: 'filtered' };
      return { ok: false, error: 'no_access' };
    },
  };
  const queued: (() => { type: 'mcp:state'; state: McpUiState } | null)[] = [];
  const part = createStatePart({
    access,
    who,
    machine: () => 'here',
    read: () => state,
    pending: () => ['one', 'one', 'two'],
    later: (make) => {
      queued.push(make);
    },
  });
  part.start();
  const take = () => queued.shift()?.()?.state;
  return {
    take,
    part,
    state,
    queued,
    remove: () => {
      removed = true;
      part.changed();
    },
  };
}
it('sends setup information and requests to the owner on connect, leaving unlisted fields here', () => {
  const { take } = setup('owner');
  const state = take();
  expect(state).toMatchObject({
    storeError: 'private',
    notConnected: { one: { launch: 1 } },
    youUnread: 34,
    waitingAsks: 3,
    quiet: { sessions: { one: 'muted' } },
  });
  expect(state?.requests.ended[0].answer?.answeredBy).toEqual({ kind: 'you', windowId: null });
  expect(state?.requests.open).toHaveLength(4);
  expect(JSON.stringify(state)).not.toContain('not listed');
});
it.each(['view', 'control'] as const)(
  'sends only visible badges and answerable requests to %s',
  (level) => {
    const state = setup(level).take();
    expect(state?.sessions.one).toMatchObject({ handle: 'visible', unread: 0, urgent: 0 });
    expect(state).toMatchObject({
      youUnread: 0,
      youUrgent: 0,
      notConnected: {},
      switchable: [],
      waitingAsks: level === 'view' ? 0 : 2,
      awaitingApproval: level === 'view' ? [] : ['one'],
    });
    expect(state?.requests.open.map((row) => row.id)).toEqual(level === 'view' ? [] : ['one']);
    if (level === 'control')
      expect(state?.requests.open[0]).toMatchObject({ lead: null, thread: null });
    expect(state).not.toHaveProperty('quiet');
    expect(JSON.stringify(state)).not.toMatch(/hidden|private|not listed|Linked machine/);
  },
);
it('checks access as a queued message leaves, also clearing what the client saw before', () => {
  const t = setup('control');
  expect(t.take()?.sessions.one).toBeDefined();
  t.part.changed();
  vi.advanceTimersByTime(500);
  expect(t.queued).toHaveLength(1);
  t.remove();
  expect(t.take()).toMatchObject({ sessions: {}, awaitingApproval: [], requests: { open: [] } });
});
it('coalesces changes, suppresses duplicates and disposes its timer', () => {
  const t = setup('owner');
  t.take();
  for (let i = 0; i < 50; i++) t.part.changed();
  vi.advanceTimersByTime(500);
  expect(t.queued).toHaveLength(1);
  expect(t.take()).toBeUndefined();
  t.state.youUnread++;
  t.part.changed();
  vi.advanceTimersByTime(500);
  expect(t.take()?.youUnread).toBe(35);
  t.part.changed();
  t.part.close();
  vi.advanceTimersByTime(500);
  expect(t.queued).toHaveLength(0);
});
it('sends nothing to an agent even if its person owns this machine', () => {
  const t = setup('owner', { via: 'agent', session: 'one', device: 'here', person: 'me' });
  t.part.changed();
  vi.advanceTimersByTime(500);
  expect(t.queued).toHaveLength(0);
});

it('pushes an empty state through the host when a guest loses access', async () => {
  const state = sampleMcpState();
  const listeners = new Set<() => void>();
  let visible = true;
  const host = createHost({
    ...hostDeps(testTempDir('state-access')),
    mcpState: { read: () => state, answer: vi.fn() },
    machine: () => 'here',
    sessions: { all: () => ['one'], roots: () => [], space: () => null },
    access: {
      decide: (_, action, on) =>
        visible &&
        on.kind === 'session' &&
        on.session === 'one' &&
        (action === 'view' || action === 'answer')
          ? { ok: true, files: 'filtered' }
          : { ok: false, error: 'no_access' },
      onChanged(cb) {
        listeners.add(cb);
        return () => listeners.delete(cb);
      },
      apply: vi.fn(),
    },
  });
  const sent: unknown[] = [];
  const client = host.open({ person: 'guest', device: 'phone', via: 'client' }, async (out) => {
    sent.push(made(out));
  });
  await client.post({ type: 'visible', ids: ['one'] });
  await client.sent();
  expect(sent).toContainEqual(
    expect.objectContaining({
      type: 'mcp:state',
      state: expect.objectContaining({
        sessions: expect.objectContaining({ one: expect.anything() }),
      }),
    }),
  );
  sent.length = 0;
  visible = false;
  for (const notify of listeners) notify();
  vi.advanceTimersByTime(500);
  await client.sent();
  expect(sent).toContainEqual(
    expect.objectContaining({
      type: 'mcp:state',
      state: expect.objectContaining({
        sessions: {},
        requests: expect.objectContaining({ open: [] }),
      }),
    }),
  );
  client.close();
  host.close();
});

it('settles an answer with no request data if the person lost access before it left', async () => {
  const read = sampleMcpState();
  let visible = true;
  const queued: (() => unknown)[] = [];
  const state = createStatePart({
    who: { person: 'guest', device: 'phone', via: 'client' },
    machine: () => 'here',
    access: {
      decide: (_, action, on) =>
        visible && action === 'answer' && on.kind === 'session'
          ? { ok: true, files: 'filtered' }
          : { ok: false, error: 'no_access' },
    },
    read: () => read,
    pending: () => [],
    later: () => {},
    answer: async () => ({ ok: true, request: read.requests.open[0] }),
    reply: (make) => queued.push(make),
  });
  await state.part.post({
    type: 'mcp:requestAnswer',
    requestId: 'one',
    answer: { outcome: 'approved' },
  });
  visible = false;
  expect(queued).toHaveLength(1);
  expect(queued[0]()).toMatchObject({
    type: 'mcp:requestResult',
    requestId: 'one',
    result: { ok: false, reason: 'not_found', request: null },
  });
});
