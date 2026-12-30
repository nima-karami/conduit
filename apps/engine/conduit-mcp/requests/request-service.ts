import type { PermissionAnswer, PolicyTarget } from '@conduit/workspace/conduit-mcp/policy-types';
import {
  type CreateInput,
  parseListRequests,
  parseRequestInput,
  parseWaitRequest,
  parseWithdrawRequest,
  validateAnswer,
} from '@conduit/workspace/conduit-mcp/request-args';
import {
  type AnsweredBy,
  type AnswerInput,
  isVisibleRequest,
  type ListRequestsOutput,
  type PermissionAnswerResult,
  type RemoteRequester,
  type RequestAnswer,
  type RequestAnswerOut,
  type RequestAnswerResult,
  type RequestCallOutput,
  type RequestRecord,
  type RequestsUiState,
  type RequestView,
  requesterOfRemote,
  type VisibleRequestRecord,
} from '@conduit/workspace/conduit-mcp/request-types';
import type { ToolName } from '@conduit/workspace/conduit-mcp/tool-policy';
import { type Handle, type Result, toolError } from '@conduit/workspace/conduit-mcp/types';
import type { RemoteAsk } from '@conduit/workspace/conduit-mcp/ui-types';
import type { DepartureChoice, DepartureRequest } from '../../network/session/departures';
import type { Caller } from '../tools';
import type { CallKey } from '../window-waits';
import { departureKey, isDepartureRequest } from './departure-request';
import { parseRequestsFile, serializeRequestsFile } from './request-file';
import type { RequestsIo } from './request-file-fs';
import { createRequestQueue, ENDED_IN_UI, type RequestQueue, type Stamp } from './request-queue';
import {
  type QuestionMessage,
  reconcileAttention,
  reconcileQuestions,
  type SessionNeedsYou,
  type SourceAction,
} from './request-sources';
import {
  createRequestWaits,
  REQUEST_WAITS_PER_CALLER,
  type RequestWaits,
  requestWaitMs,
} from './request-waits';
import {
  isUnconfirmedSend,
  SEND_AGAIN,
  type UnconfirmedSend,
  unconfirmedKey,
} from './unconfirmed-send';

export const PERSIST_COALESCE_MS = 250;
export const PERSIST_RETRY_MS = 30_000;
export interface RemotePermissionFields {
  tool: ToolName;
  title: string;
  why: string;
  targets: PolicyTarget[];
  grantable: boolean;
}

export type PermissionFields = Pick<RequestRecord, 'title' | 'body' | 'permission'> & {
  requester: Handle;
};

export interface RequestServiceDeps {
  io: RequestsIo;
  machineId: string;
  machineName(machineId: string): string;
  sessionShown(sessionId: string): boolean;
  now(): number;
  newId(): string;
  setTimer(fn: () => void, ms: number): unknown;
  clearTimer(t: unknown): void;
  warn(message: string, data?: unknown): void;
  stampOf(sessionId: string): { session: string | null; space: string | null; lead: string | null };
  budgetMs(caller: Caller): number;
  deliver(r: RequestRecord): Promise<boolean>;
  onChanged(): void;
  onNew(r: RequestRecord): void;
  replyToQuestion(r: RequestRecord, text: string): Promise<boolean>;
  onPermissionAnswer(
    r: RequestRecord,
    a: PermissionAnswer,
    by: AnsweredBy,
  ): Promise<PermissionAnswerResult>;
  scheduler: {
    resumeNow(sessionId: string): Promise<boolean>;
    autoResumeOn(sessionId: string): boolean;
    dismissIssue(sessionId: string): void;
  };
}

export interface RequestService {
  start(): void;
  stop(): Promise<void>;
  onAttention(facts: readonly SessionNeedsYou[]): void;
  departures(
    groups: readonly DepartureRequest[],
    decide: (id: string, choice: DepartureChoice) => boolean,
  ): void;
  /** `act`: sends it again, or lets it go. False when it could not be sent, so it is asked again. */
  unconfirmedSends(
    sends: readonly UnconfirmedSend[],
    act: (id: string, again: boolean) => Promise<boolean>,
  ): void;
  onQuestions(unread: readonly QuestionMessage[]): void;
  /** Answered, or said to be no question. Until then reading its message would close it. */
  questionSettled(messageId: string): boolean;
  tools: {
    requestInput(
      caller: Caller,
      args: unknown,
      key: CallKey,
    ): Promise<Result<RequestCallOutput> | null>;
    waitRequest(
      caller: Caller,
      args: unknown,
      key: CallKey,
    ): Promise<Result<RequestCallOutput> | null>;
    withdrawRequest(
      caller: Caller,
      args: unknown,
    ): Result<{ state: 'withdrawn'; request_id: string }>;
    listRequests(caller: Caller, args: unknown): Result<ListRequestsOutput>;
  };
  answerFromDevice(id: string, answer: unknown, device: string): Promise<RequestAnswerResult>;
  answerFromRenderer(
    requestId: string,
    answer: unknown,
    windowId: number | null,
  ): Promise<RequestAnswerResult>;
  cancelCalls(match: (w: { sessionId: string; key: CallKey }) => boolean): void;
  onSessionDeleted(sessionId: string): void;
  retryDeliveries(): void;
  purge(): void;
  ui(): RequestsUiState;
  ownerPermissions(): RequestRecord[];
  createPermission(sessionId: string, fields: PermissionFields, expiresAt: string): RequestRecord;
  /** Open questions of agents on other machines. They have no session here, so no list shows them. */
  remoteAsks(): RemoteAsk[];
  /** A permission an agent of another machine asked for; `ended` settles on its answer or expiry. */
  createRemotePermission(
    principal: RemoteRequester,
    fields: RemotePermissionFields,
    expiresAt: string,
  ): { id: string; ended: Promise<RequestRecord> };
  endPermission(
    id: string,
    end: 'answered' | 'withdrawn',
    answer: AnswerInput | null,
    reason: string | null,
    by: AnsweredBy,
  ): void;
  answerPermission(
    requestId: string,
    answer: unknown,
    by: AnsweredBy,
  ): Promise<PermissionAnswerResult>;
  answerLate(requestId: string, grantId: string): PermissionAnswerResult;
}

interface Timer {
  handle: unknown;
}

const answerOut = (a: RequestAnswer): RequestAnswerOut => ({
  outcome: a.outcome,
  ...(a.text === undefined ? {} : { text: a.text }),
  ...(a.values === undefined ? {} : { values: a.values }),
  ...(a.reason === undefined ? {} : { reason: a.reason }),
  answered_by: a.answeredBy.kind === 'default' ? 'default' : 'you',
  at: a.at,
});

const outputOf = (r: RequestRecord): RequestCallOutput => {
  if (r.state === 'open') return { state: 'open', request_id: r.id };
  if (r.state === 'answered') {
    // The queue sets an answer on every answered transition (renderer, default at expiry).
    if (r.answer === null) throw new Error(`request ${r.id} is answered without an answer`);
    return { state: 'answered', request_id: r.id, answer: answerOut(r.answer) };
  }
  return {
    state: r.state,
    request_id: r.id,
    ...(r.withdrawReason ? { reason: r.withdrawReason } : {}),
  };
};

// A permission's late grant is the one answer the requester's inbox hears about.
const isAgentEnd = (r: RequestRecord): boolean =>
  r.permission !== null
    ? r.state === 'expired' && r.permission.lateGrant !== null
    : r.source === 'agent' && (r.state === 'answered' || r.state === 'expired');

const iso = (ms: number): string => new Date(ms).toISOString();

const toPermissionAnswer = (a: AnswerInput): PermissionAnswer | null => {
  if (a.outcome === 'allowed') {
    return a.grant === undefined ? { outcome: 'allowed' } : { outcome: 'allowed', grant: a.grant };
  }
  if (a.outcome === 'denied') {
    return {
      outcome: 'denied',
      ...(a.reason === undefined ? {} : { reason: a.reason }),
      ...(a.scope === undefined ? {} : { scope: a.scope }),
    };
  }
  return null;
};

export function createRequestService(deps: RequestServiceDeps): RequestService {
  let writable = true;
  let dirty = false;
  let stopping = false;
  const activeWrites = new Set<Promise<void>>();
  let persistTimer: (Timer & { wait: number }) | null = null;
  const inFlight = new Set<string>();
  const remoteWaits = new Map<string, (r: RequestRecord) => void>();

  const view = (r: VisibleRequestRecord): RequestView => {
    // The record's `remote` names a peer that asked for a permission; a visible row never carries it.
    const { remote: _asker, ...visible } = r;
    const until = waits.waitingUntil(r.id);
    return {
      ...visible,
      waiting: until !== null,
      waitingUntil: until === null ? null : new Date(until).toISOString(),
      ...(r.answer?.answeredBy.kind === 'remote'
        ? { answeredOn: deps.machineName(r.answer.answeredBy.machineId) }
        : {}),
    };
  };

  const viewOf = (r: RequestRecord): RequestView | null => (isVisibleRequest(r) ? view(r) : null);

  const visibleOnly = (rs: RequestRecord[]): VisibleRequestRecord[] =>
    rs.flatMap((r) => (isVisibleRequest(r) ? [r] : []));

  const isNonPolicy = (r: RequestRecord): boolean => r.source !== 'policy';

  const markDirty = (): void => {
    if (!writable) return;
    dirty = true;
    scheduleWrite(PERSIST_COALESCE_MS);
  };

  const scheduleWrite = (wait: number): void => {
    if (stopping) return;
    if (persistTimer !== null) {
      // A change doesn't wait for the retry.
      if (wait >= persistTimer.wait) return;
      deps.clearTimer(persistTimer.handle);
    }
    persistTimer = {
      wait,
      handle: deps.setTimer(() => {
        persistTimer = null;
        const write = writeNow();
        activeWrites.add(write);
        void write.finally(() => activeWrites.delete(write));
      }, wait),
    };
  };

  const writeNow = async (): Promise<void> => {
    if (!writable || !dirty) return;
    dirty = false;
    const text = serializeRequestsFile({ version: 1, requests: queue.records() });
    try {
      await deps.io.write(text);
    } catch (e) {
      // Still dirty: a retry, the next change or stop() writes it again rather than losing it.
      dirty = true;
      scheduleWrite(PERSIST_RETRY_MS);
      deps.warn('requests.json could not be saved', e);
    }
  };

  const reportNotification = (requestId: string | null, stage: string, fn: () => void): void => {
    try {
      fn();
    } catch (error) {
      deps.warn('request notification failed after commit', { requestId, stage, error });
    }
  };
  const changed = (): void => {
    markDirty();
    reportNotification(null, 'onChanged', () => deps.onChanged());
  };
  const deliverOne = async (id: string): Promise<void> => {
    if (inFlight.has(id)) return;
    const r = queue.get(id);
    if (r === undefined) return;
    inFlight.add(id);
    try {
      if (await deps.deliver(r)) queue.markDelivered(id);
    } catch (e) {
      deps.warn('a late request answer could not be delivered', e);
    } finally {
      inFlight.delete(id);
    }
  };

  const waits: RequestWaits = createRequestWaits({
    now: () => deps.now(),
    setTimer: (fn, ms) => deps.setTimer(fn, ms),
    clearTimer: (t) => deps.clearTimer(t),
    onWaitingChanged: () => deps.onChanged(),
  });

  const attendUpdates = new Map<
    string,
    { writtenAt: number; pending?: { handle: unknown; body: string } }
  >();
  const forgetAttendUpdate = (id: string) => {
    const pending = attendUpdates.get(id)?.pending;
    if (pending) deps.clearTimer(pending.handle);
    attendUpdates.delete(id);
  };

  const queue: RequestQueue = createRequestQueue({
    warn: deps.warn,
    now: () => deps.now(),
    newId: () => deps.newId(),
    machineId: deps.machineId,
    setTimer: (fn, ms) => deps.setTimer(fn, ms),
    clearTimer: (t) => deps.clearTimer(t),
    onEnded: (r) => {
      forgetAttendUpdate(r.id);
      const hadWaiter = waits.isWaiting(r.id);
      const settle = remoteWaits.get(r.id);
      remoteWaits.delete(r.id);
      reportNotification(r.id, 'remoteWait', () => settle?.(r));
      reportNotification(r.id, 'localWait', () => waits.ended(r.id));
      reportNotification(r.id, 'lateDelivery', () => {
        if (isAgentEnd(r) && !hadWaiter && r.deliveredAt === null) void deliverOne(r.id);
      });
    },
    onChanged: changed,
  });

  const notCapped = (sessionId: string): Result<never> | null =>
    waits.countFor(sessionId) >= REQUEST_WAITS_PER_CALLER
      ? {
          ok: false,
          error: toolError(
            'rate_limited',
            `${REQUEST_WAITS_PER_CALLER} calls are already waiting on requests`,
            sessionId,
            { hint: 'wait on the requests you already have, or let them end first' },
          ),
        }
      : null;

  const endedOutput = (r: RequestRecord): RequestCallOutput => {
    if (isAgentEnd(r)) queue.markDelivered(r.id);
    return outputOf(r);
  };

  const awaitRequest = async (
    caller: Caller,
    sessionId: string,
    requestId: string,
    waitS: number | null,
    key: CallKey,
  ): Promise<Result<RequestCallOutput> | null> => {
    const r = queue.get(requestId);
    if (r === undefined) {
      return { ok: false, error: toolError('not_found', `no request ${requestId}`, sessionId) };
    }
    if (r.state !== 'open') return { ok: true, value: endedOutput(r) };

    const { ms, clampedTo } = requestWaitMs(waitS, deps.budgetMs(caller));
    const end = await waits.open({ requestId, sessionId, key, timeoutMs: ms });
    if (end.kind === 'cancelled') return null;
    const after = queue.get(requestId);
    if (after === undefined) {
      return { ok: false, error: toolError('not_found', `no request ${requestId}`, sessionId) };
    }
    if (end.kind === 'ended') return { ok: true, value: endedOutput(after) };
    return {
      ok: true,
      value: {
        state: 'open',
        request_id: requestId,
        ...(clampedTo === undefined ? {} : { clamped_to: clampedTo }),
      },
    };
  };

  const noSession = (): Result<never> => ({
    ok: false,
    error: toolError('not_in_session', 'request tools need an agent session'),
  });

  const requestInput = async (
    caller: Caller,
    args: unknown,
    key: CallKey,
  ): Promise<Result<RequestCallOutput> | null> => {
    const sessionId = caller.sessionId;
    if (sessionId === null) return noSession();
    const parsed = parseRequestInput(args);
    if (!parsed.ok) return parsed;
    const capped = notCapped(sessionId);
    if (capped !== null) return capped;

    const input: CreateInput = parsed.value;
    const stamp: Stamp = { requester: caller.handle, ...deps.stampOf(sessionId) };
    const outcome = queue.createAgent(stamp, input);
    if (outcome.kind === 'refused') return { ok: false, error: outcome.error };
    if (outcome.kind === 'created') deps.onNew(outcome.request);
    return awaitRequest(caller, sessionId, outcome.request.id, input.waitS, key);
  };

  const waitRequest = async (
    caller: Caller,
    args: unknown,
    key: CallKey,
  ): Promise<Result<RequestCallOutput> | null> => {
    const sessionId = caller.sessionId;
    if (sessionId === null) return noSession();
    const parsed = parseWaitRequest(args);
    if (!parsed.ok) return parsed;
    const { requestId, waitS } = parsed.value;
    const r = queue.get(requestId);
    if (r === undefined || r.session !== sessionId || r.source === 'policy') {
      return {
        ok: false,
        error: toolError('not_found', `no request ${requestId} of yours`, sessionId),
      };
    }
    if (r.state === 'open') {
      const capped = notCapped(sessionId);
      if (capped !== null) return capped;
    }
    return awaitRequest(caller, sessionId, requestId, waitS, key);
  };

  const withdrawRequest = (
    caller: Caller,
    args: unknown,
  ): Result<{ state: 'withdrawn'; request_id: string }> => {
    const sessionId = caller.sessionId;
    if (sessionId === null) return noSession();
    const parsed = parseWithdrawRequest(args);
    if (!parsed.ok) return parsed;
    const { requestId, reason } = parsed.value;
    const r = queue.get(requestId);
    if (r === undefined || r.session !== sessionId || r.source === 'policy' || r.state !== 'open') {
      return {
        ok: false,
        error: toolError('not_found', `no open request ${requestId} of yours`, sessionId),
      };
    }
    queue.withdraw(requestId, 'requester', reason);
    return { ok: true, value: { state: 'withdrawn', request_id: requestId } };
  };

  const listRequests = (caller: Caller, args: unknown): Result<ListRequestsOutput> => {
    const sessionId = caller.sessionId;
    if (sessionId === null) return noSession();
    const parsed = parseListRequests(args);
    if (!parsed.ok) return parsed;
    const requests = queue
      .bySession(sessionId, parsed.value.state, parsed.value.limit, isNonPolicy)
      .flatMap((r) => (isVisibleRequest(r) ? [r] : []))
      .map((r) => ({
        request_id: r.id,
        kind: r.kind,
        title: r.title,
        state: r.state,
        created_at: r.createdAt,
        expires_at: r.expiresAt,
        waiting: waits.isWaiting(r.id),
        answer: r.answer === null ? null : answerOut(r.answer),
      }));
    return { ok: true, value: { requests } };
  };

  const handledIssues = new Map<string, string>();
  // Marking the question read during its reply fires the question source; it must not resolve the
  // request that is being answered, or the answer below would be refused as already ended.
  const replying = new Set<string>();

  const updateAttendBody = (id: string, body: string): void => {
    const r = queue.get(id);
    if (!r) return;
    const update = attendUpdates.get(id) ?? { writtenAt: Date.parse(r.createdAt) };
    if (update.pending) {
      update.pending.body = body;
      return;
    }
    if (r.body === body) return;
    const write = (text: string) => {
      delete update.pending;
      if (queue.get(id)?.body === text) return;
      update.writtenAt = deps.now();
      queue.updateAttendBody(id, text);
    };
    const wait = 1000 - (deps.now() - update.writtenAt);
    attendUpdates.set(id, update);
    if (wait <= 0) write(body);
    else {
      update.pending = {
        body,
        handle: deps.setTimer(() => {
          const pending = update.pending;
          if (pending) write(pending.body);
        }, wait),
      };
    }
  };

  const applyActions = (actions: readonly SourceAction[]): void => {
    for (const a of actions) {
      if (a.kind === 'resolve') {
        queue.resolve(a.id);
        continue;
      }
      if (a.kind === 'update-body') {
        updateAttendBody(a.id, a.body);
        continue;
      }
      const place =
        a.sessionId === null
          ? { session: null, space: null, lead: null }
          : deps.stampOf(a.sessionId);
      deps.onNew(
        queue.createSystem({ requester: a.requester, ...place }, { source: a.source, ...a.fields }),
      );
    }
  };

  // Every answered question, not only dismissed ones: a reply whose mark-read failed leaves the
  // message unread, and it must not be asked again.
  const handledQuestions = (): Set<string> => {
    const ids = new Set<string>();
    for (const r of queue.records()) {
      if (r.source === 'message' && r.state === 'answered' && r.messageId !== null) {
        ids.add(r.messageId);
      }
    }
    return ids;
  };

  const actOnScheduler = (r: VisibleRequestRecord, sessionId: string): void => {
    const answer = r.answer;
    if (answer === null) return;
    if (answer.outcome === 'dismissed') {
      deps.scheduler.dismissIssue(sessionId);
      return;
    }
    if (answer.values?.[0] === 'Resume now') {
      void deps.scheduler.resumeNow(sessionId).then(
        (ok) => {
          if (!ok)
            deps.warn('resume now did not send: the session has no open limit', { sessionId });
        },
        (e: unknown) => deps.warn('resume now failed', e),
      );
      return;
    }
    if (answer.values?.[0] === 'Turn auto-resume on' && !deps.scheduler.autoResumeOn(sessionId)) {
      deps.warn('auto-resume could not be turned on: the session is gone', { sessionId });
    }
  };

  let unconfirmed: readonly UnconfirmedSend[] = [];
  let actOnUnconfirmed: ((id: string, again: boolean) => Promise<boolean>) | undefined;
  /** Answered, and not settled yet: asking again now would show the same message twice. */
  const settling = new Set<string>();

  const syncUnconfirmed = (): void => {
    const keys = new Set(unconfirmed.map(({ id }) => unconfirmedKey(id)));
    const open = queue.open().filter(isUnconfirmedSend);
    for (const r of open) if (!keys.has(r.contentKey)) queue.resolve(r.id);
    for (const { id, sessionId, name, message } of unconfirmed) {
      const contentKey = unconfirmedKey(id);
      if (settling.has(contentKey) || open.some((r) => r.contentKey === contentKey)) continue;
      deps.onNew(
        queue.createSystem(
          { requester: 'conduit', ...deps.stampOf(sessionId) },
          {
            source: 'scheduler',
            kind: 'choose',
            title: `Maybe not delivered to ${name}`,
            body: message,
            options: [{ label: SEND_AGAIN }],
            thread: null,
            messageId: null,
            blocked: null,
            priority: 'normal',
            contentKey,
          },
        ),
      );
    }
  };

  const settleUnconfirmed = (r: VisibleRequestRecord): void => {
    const id = r.contentKey.slice(unconfirmedKey('').length);
    settling.add(r.contentKey);
    void Promise.resolve(actOnUnconfirmed?.(id, r.answer?.values?.[0] === SEND_AGAIN))
      .catch((e: unknown) => deps.warn('a timed message could not be sent again', e))
      .finally(() => {
        settling.delete(r.contentKey);
        syncUnconfirmed();
      });
  };

  let departures = new Map<string, DepartureRequest>();
  let decideDeparture: ((id: string, choice: DepartureChoice) => boolean) | undefined;

  const finishVisibleAnswer = (
    requestId: string,
    answer: unknown,
    by: AnsweredBy,
  ): RequestAnswerResult => {
    const record = queue.get(requestId);
    if (record?.state === 'open' && isDepartureRequest(record)) {
      const checked = validateAnswer(record, answer);
      if (!checked.ok)
        return {
          ok: false,
          reason: 'invalid_answer',
          message: checked.error.message,
          request: viewOf(record),
        };
      const group = departures.get(record.contentKey);
      const choice = checked.value.values?.[0] === 'Stop' ? 'Stop' : 'Keep';
      if (!group || !decideDeparture?.(group.id, choice))
        return {
          ok: false,
          reason: 'not_answerable',
          message: 'This departure is no longer available.',
          request: null,
        };
    }
    const result = queue.answer(requestId, answer, by);
    if (!result.ok) {
      const after = queue.get(requestId);
      return {
        ok: false,
        reason: result.reason,
        message: result.message,
        request: after === undefined ? null : viewOf(after),
      };
    }
    const answered = result.record;
    if (!isVisibleRequest(answered)) {
      return {
        ok: false,
        reason: 'not_answerable',
        message: 'permission requests are answered through the policy',
        request: null,
      };
    }
    if (isUnconfirmedSend(answered)) settleUnconfirmed(answered);
    else if (answered.source === 'scheduler' && answered.session !== null) {
      // Acting can re-enter onAttention synchronously while its issue persists.
      handledIssues.set(answered.session, answered.body);
      actOnScheduler(answered, answered.session);
    }
    return { ok: true, request: view(answered) };
  };

  const answerVisible = async (
    requestId: string,
    answer: unknown,
    by: AnsweredBy,
  ): Promise<RequestAnswerResult> => {
    const record = queue.get(requestId);
    if (record !== undefined && !isVisibleRequest(record)) {
      return {
        ok: false,
        reason: 'not_answerable',
        message: 'permission requests are answered through the policy',
        request: null,
      };
    }
    if (record?.source !== 'message' || record.state !== 'open') {
      return finishVisibleAnswer(requestId, answer, by);
    }

    const key = record.messageId ?? record.id;
    if (replying.has(key)) {
      return {
        ok: false,
        reason: 'already_ended',
        message: 'the reply is already being sent',
        request: view(record),
      };
    }
    const checked = validateAnswer(record, answer);
    if (!checked.ok) {
      return {
        ok: false,
        reason: 'invalid_answer',
        message: checked.error.message,
        request: view(record),
      };
    }
    const { outcome, text } = checked.value;
    if (outcome !== 'answered' || text === undefined) {
      return finishVisibleAnswer(requestId, checked.value, by);
    }

    replying.add(key);
    try {
      if (await deps.replyToQuestion(record, text)) {
        return finishVisibleAnswer(requestId, checked.value, by);
      }
      return {
        ok: false,
        reason: 'not_answerable',
        message: 'the reply could not be sent; try again',
        request: view(record),
      };
    } finally {
      replying.delete(key);
    }
  };

  return {
    onAttention(facts) {
      for (const [sessionId, issue] of handledIssues) {
        const f = facts.find((x) => x.sessionId === sessionId);
        if (f === undefined || f.resumeIssue !== issue) handledIssues.delete(sessionId);
      }
      const open = queue.open().map((r) => {
        const pending = attendUpdates.get(r.id)?.pending;
        return pending ? { ...r, body: pending.body } : r;
      });
      applyActions(
        reconcileAttention(
          open.filter((r) => !isDepartureRequest(r) && !isUnconfirmedSend(r)),
          facts,
          handledIssues,
        ),
      );
    },

    unconfirmedSends(sends, act) {
      unconfirmed = sends;
      actOnUnconfirmed = act;
      syncUnconfirmed();
    },

    departures(groups, decide) {
      departures = new Map(groups.map((group) => [departureKey(group.id), group]));
      decideDeparture = decide;
      const existing = new Map(
        queue
          .records()
          .filter(isDepartureRequest)
          .map((r) => [r.contentKey, r]),
      );
      for (const [key, r] of existing) {
        if (r.state === 'open' && !departures.has(key)) queue.resolve(r.id);
      }
      for (const [key, group] of departures) {
        const r = existing.get(key);
        const title = `${group.name} left the network`;
        const body = group.sessions.map(({ name }) => name).join('\n');
        if (r?.state === 'open') {
          queue.updateDeparture(r.id, title, body);
        } else if (!r || r.state === 'resolved') {
          deps.onNew(
            queue.createSystem(
              { requester: 'conduit', session: null, space: null, lead: null },
              {
                source: 'scheduler',
                kind: 'choose',
                title,
                body,
                options: [{ label: 'Keep' }, { label: 'Stop' }],
                thread: null,
                messageId: null,
                blocked: null,
                priority: 'normal',
                contentKey: key,
              },
            ),
          );
        }
      }
    },

    questionSettled: (messageId) => handledQuestions().has(messageId),

    onQuestions(unread) {
      const open = queue.open().filter((r) => r.messageId === null || !replying.has(r.messageId));
      const pending = unread.filter((q) => !replying.has(q.messageId));
      applyActions(reconcileQuestions(open, pending, handledQuestions()));
    },

    start() {
      let parsed: ReturnType<typeof parseRequestsFile>;
      try {
        parsed = parseRequestsFile(deps.io.read());
      } catch (e) {
        // Not writable this run: a file we could not read must not be overwritten by an empty queue.
        deps.warn('requests.json could not be read; starting empty and not saving', e);
        writable = false;
        parsed = parseRequestsFile(null);
      }
      if (parsed.kind === 'newer') {
        writable = false;
        deps.warn('requests.json is from a newer version; requests will not be saved');
      } else if (parsed.kind === 'corrupt') {
        deps.warn('requests.json is unreadable; starting empty, and the next save replaces it');
      }
      if (parsed.dropped > 0) {
        deps.warn('dropped unreadable requests from requests.json', { dropped: parsed.dropped });
      }
      queue.load(parsed.file.requests);
    },

    async stop() {
      stopping = true;
      for (const id of [...remoteWaits.keys()]) queue.withdraw(id, 'conduit', 'Conduit stopped');
      if (persistTimer !== null) {
        deps.clearTimer(persistTimer.handle);
        persistTimer = null;
      }
      waits.dispose();
      for (const id of attendUpdates.keys()) forgetAttendUpdate(id);
      queue.dispose();
      // A timer clears dirty before its write settles. Drain it before the final flush.
      await Promise.all(activeWrites);
      await writeNow();
    },

    tools: {
      requestInput,
      waitRequest,
      withdrawRequest,
      listRequests,
    },

    answerFromDevice(id, answer, device) {
      return answerVisible(id, answer, { kind: 'remote', machineId: device });
    },

    answerFromRenderer(requestId, answer, windowId) {
      return answerVisible(requestId, answer, { kind: 'you', windowId });
    },

    cancelCalls(match) {
      waits.cancel(match);
    },

    onSessionDeleted(sessionId) {
      waits.cancel((w) => w.sessionId === sessionId);
      queue.orphanSession(sessionId);
    },

    retryDeliveries() {
      for (const r of queue.records()) {
        if (isAgentEnd(r) && r.deliveredAt === null && !waits.isWaiting(r.id)) {
          void deliverOne(r.id);
        }
      }
    },

    purge() {
      queue.purge();
    },

    ui() {
      return {
        open: visibleOnly(queue.open()).map(view),
        ended: visibleOnly(queue.ended(ENDED_IN_UI, isVisibleRequest)).map(view),
      };
    },

    ownerPermissions() {
      return structuredClone(
        queue
          .records()
          .filter((r) => r.kind === 'permission' && (r.remote != null || r.session !== null)),
      );
    },

    createPermission(sessionId, fields, expiresAt) {
      const created = queue.createBound(
        { requester: fields.requester, ...deps.stampOf(sessionId) },
        { title: fields.title, body: fields.body, permission: fields.permission, remote: null },
        expiresAt,
      );
      return created;
    },

    remoteAsks() {
      return queue
        .records()
        .flatMap(({ id, kind, state, remote }) =>
          kind === 'permission' && state === 'open' && remote
            ? [{ id, handle: remote.handle, machineId: remote.machineId }]
            : [],
        );
    },

    createRemotePermission(principal, fields, expiresAt) {
      const remote: RemoteRequester = { handle: principal.handle, machineId: principal.machineId };
      const created = queue.createBound(
        { requester: requesterOfRemote(remote), session: null, space: null, lead: null },
        {
          title: fields.title,
          body: fields.why,
          permission: {
            tool: fields.tool,
            why: fields.why,
            targets: [...fields.targets],
            lateGrant: null,
            grantable: fields.grantable,
          },
          remote,
        },
        expiresAt,
      );
      const ended = new Promise<RequestRecord>((resolve) => remoteWaits.set(created.id, resolve));
      return { id: created.id, ended };
    },

    endPermission(id, end, answer, reason, by) {
      if (end === 'answered') {
        const res = queue.answer(id, answer, by);
        if (!res.ok) deps.warn('a permission could not be answered', { id, reason: res.reason });
        return;
      }
      queue.withdraw(id, 'conduit', reason);
    },

    answerLate(requestId, grantId) {
      const res = queue.answerLate(requestId, grantId);
      if (!res.ok) return { ok: false, reason: res.reason, message: res.message };
      void deliverOne(requestId);
      return { ok: true };
    },

    async answerPermission(requestId, answer, by) {
      const r = queue.get(requestId);
      if (r === undefined)
        return { ok: false, reason: 'not_found', message: `no request ${requestId}` };
      if (r.permission === null) {
        return {
          ok: false,
          reason: 'not_answerable',
          message: 'only permission requests are answered here',
        };
      }
      if (
        typeof answer === 'object' &&
        answer !== null &&
        'scope' in answer &&
        (r.remote != null || r.state !== 'open')
      )
        return {
          ok: false,
          reason: 'invalid_answer',
          message: 'session scope requires an open local request',
        };
      const checked = validateAnswer(r, answer);
      if (!checked.ok) {
        return { ok: false, reason: 'invalid_answer', message: checked.error.message };
      }
      const lateGrant =
        r.state === 'expired' &&
        r.permission.lateGrant === null &&
        r.permission.grantable !== false &&
        checked.value.outcome === 'allowed' &&
        checked.value.grant !== undefined;
      if (r.state !== 'open' && !lateGrant) {
        return {
          ok: false,
          reason: 'already_ended',
          message: `request ${requestId} already ${r.state}`,
        };
      }
      const a = toPermissionAnswer(checked.value);
      if (a === null) {
        return { ok: false, reason: 'invalid_answer', message: 'not an answer to a permission' };
      }
      if (r.remote == null) return deps.onPermissionAnswer(r, a, by);
      if (a.outcome === 'allowed' && a.grant !== undefined)
        return {
          ok: false,
          reason: 'invalid_answer',
          message: 'this call can be allowed only once',
        };
      // No window waits on an agent of another machine: the answer ends the record its call awaits.
      const res = queue.answer(requestId, checked.value, by);
      return res.ok ? { ok: true } : { ok: false, reason: 'already_ended', message: res.message };
    },
  };
}
