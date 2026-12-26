import type { AccessCheck, Principal } from '@conduit/protocol/network/access';
import type { RequestView } from '@conduit/workspace/conduit-mcp/request-types';
import {
  emptyPolicyUi,
  type McpSessionBadge,
  type McpUiState,
} from '@conduit/workspace/conduit-mcp/ui-types';
import type { HostToWebview } from '@conduit/workspace/protocol';
import { z } from 'zod';
import type { RequestService } from '../conduit-mcp/requests/request-service';
import { allowed } from './config/config-part';
import { parsed, typeOf } from './part';
import { requestUnavailable } from './refusals';

interface StateDeps {
  who: Principal;
  machine(): string | null;
  access: Pick<AccessCheck, 'decide'> | null;
  read(): McpUiState;
  answer?: RequestService['answerFromDevice'];
  reply?(make: () => Extract<HostToWebview, { type: 'mcp:requestResult' }> | null): void;
  pending(): readonly string[];
  later(make: () => { type: 'mcp:state'; state: McpUiState } | null): void;
}
// A request can name a private lead or thread even when its session is shared.
function requestFor(r: RequestView, owner: boolean): RequestView {
  const answer = owner ? r.answer : null;
  return {
    id: r.id,
    origin: r.origin,
    source: r.source,
    kind: r.kind,
    requester: r.requester,
    session: r.session,
    space: owner ? r.space : null,
    lead: owner ? r.lead : null,
    machine: r.machine,
    title: r.title,
    body: r.body,
    options: r.options.map(({ label, description }) => ({ label, description })),
    multi: r.multi,
    draft: r.draft,
    thread: owner ? r.thread : null,
    messageId: owner ? r.messageId : null,
    blocked: r.blocked,
    priority: r.priority,
    createdAt: r.createdAt,
    expiresAt: r.expiresAt,
    default: r.default,
    contentKey: owner ? r.contentKey : '',
    state: r.state,
    endedAt: r.endedAt,
    answer:
      answer?.answeredBy.kind === 'you'
        ? { ...answer, answeredBy: { kind: 'you', windowId: null } }
        : answer,
    withdrawnBy: r.withdrawnBy,
    withdrawReason: r.withdrawReason,
    supersededBy: r.supersededBy,
    deliveredAt: r.deliveredAt,
    permission: null,
    waiting: r.waiting,
    waitingUntil: r.waitingUntil,
    ...(owner && r.remote ? { remote: r.remote } : {}),
    ...(owner && r.answeredOn ? { answeredOn: r.answeredOn } : {}),
  };
}

function stateFor(d: StateDeps, s: McpUiState): McpUiState {
  const { access, who } = d;
  const machine = d.machine();
  const owner = allowed(d);
  const can = (session: string, action: 'view' | 'answer') =>
    owner || !!(machine && access?.decide(who, action, { kind: 'session', machine, session }).ok);
  const sessions: Record<string, McpSessionBadge> = Object.fromEntries(
    Object.entries(s.sessions).flatMap(([id, b]) =>
      can(id, 'view')
        ? [
            [
              id,
              {
                handle: b.handle,
                unread: owner ? b.unread : 0,
                urgent: owner ? b.urgent : 0,
                paused: b.paused,
                unavailable: b.unavailable,
                connected: b.connected,
                gate: b.gate,
              },
            ],
          ]
        : [],
    ),
  );
  const awaitingApproval = s.awaitingApproval.filter((id) => can(id, 'answer'));
  const open = s.requests.open.filter(
    (r) => owner || (r.source !== 'message' && !r.remote && r.session && can(r.session, 'answer')),
  );
  return {
    enabled: s.enabled && (owner || Object.keys(sessions).length > 0),
    loading: owner && s.loading,
    storeError: owner ? s.storeError : null,
    sessions,
    threads: owner ? s.threads : [],
    attention: owner ? s.attention : [],
    youUnread: owner ? s.youUnread : 0,
    youUrgent: owner ? s.youUrgent : 0,
    youUnreadByThread: owner ? s.youUnreadByThread : [],
    switchable: owner ? s.switchable : [],
    notConnected: owner ? s.notConnected : {},
    awaitingApproval,
    waitingAsks: d.pending().filter((id) => can(id, 'answer')).length,
    requests: {
      open: open.map((row) => requestFor(row, owner)),
      ended: owner ? s.requests.ended.map((row) => requestFor(row, true)) : [],
      presence: owner
        ? s.requests.presence
        : { state: 'here', since: '1970-01-01T00:00:00.000Z', until: null, lastAway: null },
    },
    native: owner ? s.native : {},
    policy: owner ? s.policy : emptyPolicyUi(),
  };
}

/** Build each message as it leaves the queue. The client may have lost access while it waited. */
export function createStatePart(d: StateDeps) {
  let closed = false;
  let waiting = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let told = '';
  function queue() {
    if (closed || waiting || d.who.via !== 'client') return;
    waiting = true;
    d.later(() => {
      waiting = false;
      if (closed) return null;
      const state = stateFor(d, d.read());
      const text = JSON.stringify(state);
      if (text === told) return null;
      told = text;
      return { type: 'mcp:state', state };
    });
  }
  const requestAnswer = z.object({
    type: z.literal('mcp:requestAnswer'),
    requestId: z.string().min(1).max(256),
    answer: z.unknown(),
  });

  function mayAnswer(request: RequestView) {
    if (closed || d.who.via !== 'client') return false;
    if (allowed(d)) return true;
    const { session } = request;
    if (request.source === 'message') return false;
    const machine = d.machine();
    return !!(
      session &&
      machine &&
      d.access?.decide(d.who, 'answer', { kind: 'session', machine, session }).ok
    );
  }

  async function answer(message: unknown) {
    const { requestId, answer } = parsed(requestAnswer, message);
    const request = d.read().requests.open.find((r) => r.id === requestId && !r.remote);
    if (!request || !mayAnswer(request) || !d.answer) {
      d.reply?.(() => (closed ? null : requestUnavailable(requestId)));
      return;
    }
    const result = await d.answer(requestId, answer, d.who.device);
    d.reply?.(() => {
      if (closed) return null;
      if (!mayAnswer(request)) return requestUnavailable(requestId);
      const row = result.request && requestFor(result.request, allowed(d));
      return {
        type: 'mcp:requestResult',
        requestId,
        result: result.ok
          ? { ok: true, request: requestFor(result.request, allowed(d)) }
          : { ...result, request: row },
      };
    });
  }

  return {
    part: {
      post: (message: unknown) =>
        typeOf(message) === 'mcp:requestAnswer' ? answer(message) : null,
      call: () => null,
      close: () => {},
    },
    start: queue,
    changed() {
      if (closed || waiting || timer || d.who.via !== 'client') return;
      timer = setTimeout(() => {
        timer = undefined;
        queue();
      }, 250);
    },
    close() {
      closed = true;
      clearTimeout(timer);
    },
  };
}
