import {
  ANSWER_REASON_MAX,
  ANSWER_VALUE_MAX,
  ANSWER_VALUES_MAX,
  OWNER_ANSWER_MIN_MINOR,
  PERMISSION_WHY_MAX,
  REQUEST_BODY_MAX_BYTES,
  REQUEST_MIRROR_MAX,
  REQUEST_OPTION_DESCRIPTION_MAX,
  REQUEST_OPTION_LABEL_MAX,
  REQUEST_TITLE_MAX,
  REQUESTER_MAX,
  type RequestAnswerBody,
  type RequestMirror,
} from '../contracts/link-protocol';
import { MAX_NAME_CHARS } from '../network/addresses';
import { isAskDetail } from './ask-detail';
import type { GrantChoice } from './grant-store';
import type { PermissionAnswer, PolicyEditResult, PolicyTarget } from './policy-types';
import {
  type CreateInput,
  parseListRequests,
  parseRequestInput,
  parseWaitRequest,
  parseWithdrawRequest,
  validateAnswer,
} from './request-args';
import { emptyPresence, parseRequestsFile, serializeRequestsFile } from './request-file';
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
  type AnsweredBy,
  type AnswerInput,
  type HumanPresence,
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
} from './request-types';
import {
  createRequestWaits,
  REQUEST_WAITS_PER_CALLER,
  type RequestWaits,
  requestWaitMs,
} from './request-waits';
import type { ToolName } from './tool-policy';
import type { Caller } from './tools';
import { type Handle, type Result, toolError } from './types';
import type { CallKey } from './window-waits';

export const PERSIST_COALESCE_MS = 250;
// A peer's answer is applied once; the map only has to outlive a duplicated frame, so it is bounded.
const REMOTE_ANSWER_DEDUPE_MAX = 256;
// Ended requests stay in the mirror this long, so A can show how they ended.
const MIRROR_ENDED_MS = 10 * 60_000;
const MIRROR_DETAIL_MAX_BYTES = 1024 * 1024;

export type RemoteAnswerResult =
  | { ok: true }
  | {
      ok: false;
      reason:
        | 'not_found'
        | 'already_ended'
        | 'invalid_args'
        | 'policy_unavailable'
        | 'peer_unreachable';
      message: string;
    };

export type RemotePermissionPreflightResult =
  | { ok: true; createdGrantIds: readonly string[] }
  | Extract<RemoteAnswerResult, { ok: false }>;

export interface RemotePermissionFields {
  tool: ToolName;
  why: string;
  targets: PolicyTarget[];
  grantable: boolean;
  detail?: string | null;
}

const capBytes = (s: string, maxBytes: number): string => {
  const enc = new TextEncoder();
  let bytes = 0;
  let out = '';
  for (const ch of s) {
    const n = enc.encode(ch).length;
    if (bytes + n > maxBytes) break;
    bytes += n;
    out += ch;
  }
  return out;
};

// The wire refuses control characters in single-line fields, so one stray newline would drop the
// whole mirror; a space keeps the words apart.
const sanitizeLine = (s: string, maxBytes: number): string =>
  capBytes(s.replace(/\p{Cc}/gu, ' ').trim(), maxBytes) || '-';

// Bodies keep their line breaks, which the wire allows.
const sanitizeText = (s: string, maxBytes: number): string =>
  capBytes(
    s.replace(/\p{Cc}/gu, (c) => (c === '\n' || c === '\r' || c === '\t' ? c : ' ')),
    maxBytes,
  );

const mirrorAnswerOf = (
  a: RequestAnswer,
  machineName: (id: string) => string,
): RequestMirror['answer'] => ({
  ...(a.answeredBy.kind === 'remote'
    ? { by: 'machine', byName: sanitizeLine(machineName(a.answeredBy.machineId), MAX_NAME_CHARS) }
    : { by: a.answeredBy.kind }),
  outcome: a.outcome,
  ...(a.text === undefined ? {} : { text: sanitizeText(a.text, REQUEST_BODY_MAX_BYTES) }),
  ...(a.values === undefined
    ? {}
    : {
        values: a.values.slice(0, ANSWER_VALUES_MAX).map((v) => sanitizeLine(v, ANSWER_VALUE_MAX)),
      }),
  ...(a.reason === undefined ? {} : { reason: sanitizeLine(a.reason, ANSWER_REASON_MAX) }),
  at: a.at,
});

// See the remote-settings plan, E2, for the only permission facts that cross the link.
const mirrorOfRecord = (
  r: RequestRecord,
  deps: Pick<RequestServiceDeps, 'machineName' | 'sessionShown' | 'permissionChoices'>,
  detail: string | undefined,
): RequestMirror => ({
  id: r.id,
  kind: r.kind,
  title: sanitizeLine(r.title, REQUEST_TITLE_MAX),
  body: sanitizeText(r.body, REQUEST_BODY_MAX_BYTES),
  options: r.options.map((o) => ({
    label: sanitizeLine(o.label, REQUEST_OPTION_LABEL_MAX),
    ...(o.description === undefined
      ? {}
      : { description: sanitizeLine(o.description, REQUEST_OPTION_DESCRIPTION_MAX) }),
  })),
  multi: r.multi,
  draft: r.draft === null ? null : sanitizeText(r.draft, REQUEST_BODY_MAX_BYTES),
  priority: r.priority,
  createdAt: r.createdAt,
  expiresAt: r.expiresAt,
  requester: sanitizeLine(r.requester, REQUESTER_MAX),
  state: r.state,
  ...(r.session && deps.sessionShown(r.session) ? { sessionId: r.session } : {}),
  answer: r.answer === null ? null : mirrorAnswerOf(r.answer, deps.machineName),
  permission:
    r.permission === null
      ? null
      : {
          tool: r.permission.tool,
          why: sanitizeLine(r.permission.why, PERMISSION_WHY_MAX),
          grantable: r.permission.grantable !== false,
          ...(detail === undefined
            ? {}
            : {
                detail,
                choices: r.permission.grantable === false ? [] : deps.permissionChoices(r),
                canDenySession: r.remote == null && r.session !== null,
              }),
        },
});

export type PermissionFields = Pick<RequestRecord, 'title' | 'body' | 'permission'> & {
  requester: Handle;
  detail?: string | null;
};

export interface RequestServiceDeps {
  io: RequestsIo;
  machineId: string;
  machineName(machineId: string): string;
  sessionShown(sessionId: string): boolean;
  permissionChoices(record: RequestRecord): GrantChoice[];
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
  onRemotePermissionAnswer(
    record: RequestRecord,
    answer: AnswerInput,
  ): RemotePermissionPreflightResult;
  rollbackRemotePermissionGrants(record: RequestRecord, ids: readonly string[]): PolicyEditResult;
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
  onQuestions(unread: readonly QuestionMessage[]): void;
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
  answerFromRenderer(
    requestId: string,
    answer: unknown,
    windowId: number | null,
  ): Promise<RequestAnswerResult>;
  setAway(away: boolean, until: string | null): void;
  humanActive(): void;
  cancelCalls(match: (w: { sessionId: string; key: CallKey }) => boolean): void;
  onSessionDeleted(sessionId: string): void;
  retryDeliveries(): void;
  purge(): void;
  ui(): RequestsUiState;
  ownerPermissions(): RequestRecord[];
  presence(): HumanPresence;
  createPermission(sessionId: string, fields: PermissionFields, expiresAt: string): RequestRecord;
  /** A permission a peer asked for over the link; `ended` settles on its answer or expiry. */
  createRemotePermission(
    principal: RemoteRequester,
    fields: RemotePermissionFields,
    expiresAt: string,
  ): { id: string; ended: Promise<RequestRecord> };
  /** B's open requests plus those that ended in the last 10 min, in the wire form. */
  mirrorOf(): RequestMirror[];
  /** True while the mirror holds an ended entry, so the sender re-sends it as the window closes. */
  hasEnded(): boolean;
  onMirrorChange(listener: () => void): () => void;
  onPresenceChanged(): void;
  applyRemoteAnswer(
    requestId: string,
    answer: RequestAnswerBody,
    answerId: string,
    machineId: string,
    minor: number | null,
  ): Promise<RemoteAnswerResult>;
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
  let presence: HumanPresence = emptyPresence(deps.now());
  let dirty = false;
  let stopping = false;
  const activeWrites = new Set<Promise<void>>();
  let persistTimer: Timer | null = null;
  let awayTimer: Timer | null = null;
  const inFlight = new Set<string>();
  const remoteWaits = new Map<string, (r: RequestRecord) => void>();
  const remoteAnswers = new Map<
    string,
    { result: Promise<RemoteAnswerResult>; settled: boolean }
  >();
  const mirrorListeners = new Set<() => void>();
  const permissionDetails = new Map<string, string>();

  const view = (r: VisibleRequestRecord): RequestView => {
    // The record's `remote` names a peer that asked for a permission; a visible row never carries it.
    const { remote: _asker, ...visible } = r;
    const until = waits.waitingUntil(r.id);
    return {
      ...visible,
      waiting: until !== null,
      waitingUntil: until === null ? null : new Date(until).toISOString(),
    };
  };

  const viewOf = (r: RequestRecord): RequestView | null => (isVisibleRequest(r) ? view(r) : null);

  const visibleOnly = (rs: RequestRecord[]): VisibleRequestRecord[] =>
    rs.flatMap((r) => (isVisibleRequest(r) ? [r] : []));

  const isNonPolicy = (r: RequestRecord): boolean => r.source !== 'policy';

  const markDirty = (): void => {
    if (!writable) return;
    dirty = true;
    if (stopping || persistTimer !== null) return;
    persistTimer = {
      handle: deps.setTimer(() => {
        persistTimer = null;
        const write = writeNow();
        activeWrites.add(write);
        void write.finally(() => activeWrites.delete(write));
      }, PERSIST_COALESCE_MS),
    };
  };

  const writeNow = async (): Promise<void> => {
    if (!writable || !dirty) return;
    dirty = false;
    const text = serializeRequestsFile({
      version: 1,
      requests: queue.records(),
      presence,
    });
    try {
      await deps.io.write(text);
    } catch (e) {
      // Still dirty: the next change or stop() writes it again rather than losing it.
      dirty = true;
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
    notifyMirror();
  };
  const notifyMirror = (): void => {
    for (const listener of mirrorListeners) reportNotification(null, 'mirror', listener);
  };
  const rememberDetail = (id: string, detail: string | null | undefined): void => {
    if (!isAskDetail(detail)) return;
    permissionDetails.set(id, detail);
    notifyMirror();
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
      permissionDetails.delete(r.id);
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

  const disarmAway = (): void => {
    if (awayTimer === null) return;
    deps.clearTimer(awayTimer.handle);
    awayTimer = null;
  };

  const armAway = (until: string | null): void => {
    disarmAway();
    if (until === null) return;
    awayTimer = {
      handle: deps.setTimer(
        () => {
          awayTimer = null;
          setAway(false, null);
        },
        Math.max(0, Date.parse(until) - deps.now()),
      ),
    };
  };

  const setAway = (away: boolean, until: string | null): void => {
    if (until !== null && Number.isNaN(Date.parse(until))) {
      deps.warn('setAway ignored: until is not a valid date', { until });
      return;
    }
    const nowIso = iso(deps.now());
    if (away) {
      presence = { state: 'away', since: nowIso, until, lastAway: presence.lastAway };
      armAway(until);
    } else {
      if (presence.state !== 'away') return;
      presence = {
        state: 'here',
        since: nowIso,
        until: null,
        lastAway: { from: presence.since, to: nowIso },
      };
      disarmAway();
    }
    changed();
  };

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

  const describedPermissions = (open: readonly RequestRecord[]): Map<string, string> => {
    const result = new Map<string, string>();
    const encoder = new TextEncoder();
    let remaining = MIRROR_DETAIL_MAX_BYTES;
    for (const record of open.slice(0, REQUEST_MIRROR_MAX)) {
      const detail = permissionDetails.get(record.id);
      if (detail === undefined) continue;
      const size = encoder.encode(detail).byteLength;
      if (size > remaining) continue;
      remaining -= size;
      result.set(record.id, detail);
    }
    return result;
  };

  const applyRemote = (
    requestId: string,
    answer: RequestAnswerBody,
    machineId: string,
    minor: number | null,
  ): RemoteAnswerResult | Promise<RemoteAnswerResult> => {
    const refuse = (
      reason: Extract<RemoteAnswerResult, { ok: false }>['reason'],
      message: string,
    ): RemoteAnswerResult => ({ ok: false, reason, message });
    const r = queue.get(requestId);
    if (r === undefined) return refuse('not_found', `no request ${requestId}`);
    if (r.state !== 'open')
      return refuse('already_ended', `request ${requestId} already ${r.state}`);
    if (r.remote && r.remote.machineId !== machineId) {
      return refuse('invalid_args', 'answered on the machine that asked');
    }
    // Message questions and scheduler/observed requests carry side effects only the local path runs.
    if (r.permission === null && r.source !== 'agent') {
      return refuse('invalid_args', `${r.source} requests are answered on ${deps.machineId}`);
    }

    const { grant: legacyGrant, grantChoice, ...rest } = answer;
    const ownerAnswer = (minor ?? 0) >= OWNER_ANSWER_MIN_MINOR;
    if (legacyGrant === true || (!ownerAnswer && (grantChoice !== undefined || rest.scope))) {
      return refuse('invalid_args', 'update Conduit to save a grant or session denial from here');
    }
    if (r.permission !== null && rest.outcome === 'allowed') {
      const described = ownerAnswer
        ? describedPermissions(queue.open()).has(requestId)
        : r.remote != null;
      if (!described)
        return refuse('invalid_args', 'the full permission must be shown to allow it');
    }
    if (
      grantChoice !== undefined &&
      (r.permission === null ||
        r.permission.grantable === false ||
        !deps
          .permissionChoices(r)
          .some(
            (choice) =>
              choice.who === grantChoice.who &&
              choice.on === grantChoice.on &&
              choice.for === grantChoice.for,
          ))
    ) {
      return refuse('invalid_args', 'the requested grant choice is unavailable');
    }
    if (rest.scope !== undefined && r.remote != null) {
      return refuse('invalid_args', 'session scope requires a local permission');
    }
    const input = grantChoice === undefined ? rest : { ...rest, grant: grantChoice };
    const checked = validateAnswer(r, input);
    if (!checked.ok) return refuse('invalid_args', checked.error.message);
    const by: AnsweredBy = { kind: 'remote', machineId };
    if (r.permission !== null && r.remote == null) {
      const permission = toPermissionAnswer(checked.value);
      if (!permission) return refuse('invalid_args', 'not an answer to a permission');
      return deps.onPermissionAnswer(r, permission, by).then((result) => {
        if (result.ok) return result;
        if (result.reason === 'already_ended' || result.reason === 'not_found')
          return refuse(result.reason, result.message);
        return refuse(
          result.reason === 'invalid_answer' ? 'invalid_args' : 'policy_unavailable',
          result.message,
        );
      });
    }
    let createdGrantIds: readonly string[] = [];
    if (r.remote && r.permission) {
      let preflight: RemotePermissionPreflightResult;
      try {
        preflight = deps.onRemotePermissionAnswer(r, checked.value);
      } catch (error) {
        deps.warn('remote permission preflight failed', { requestId, stage: 'preflight', error });
        return refuse(
          'policy_unavailable',
          'Permissions could not be saved; no answer was committed',
        );
      }
      if (!preflight.ok) return preflight;
      createdGrantIds = preflight.createdGrantIds;
    }
    const res = queue.answer(requestId, checked.value, by);
    if (res.ok) return { ok: true };
    if (createdGrantIds.length > 0) {
      try {
        const rollback = deps.rollbackRemotePermissionGrants(r, createdGrantIds);
        if (!rollback.ok)
          deps.warn('remote permission rollback could not be saved', {
            requestId,
            stage: 'rollback',
            result: rollback,
          });
      } catch (error) {
        deps.warn('remote permission rollback failed', { requestId, stage: 'rollback', error });
      }
    }
    if (res.reason === 'not_found' || res.reason === 'already_ended')
      return refuse(res.reason, res.message);
    return refuse(
      res.reason === 'not_answerable' ? 'policy_unavailable' : 'invalid_args',
      res.message,
    );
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
      applyActions(reconcileAttention(open, facts, handledIssues));
    },

    onQuestions(unread) {
      const open = queue.open().filter((r) => r.messageId === null || !replying.has(r.messageId));
      const pending = unread.filter((q) => !replying.has(q.messageId));
      applyActions(reconcileQuestions(open, pending, handledQuestions()));
    },

    start() {
      let parsed: ReturnType<typeof parseRequestsFile>;
      try {
        parsed = parseRequestsFile(deps.io.read(), deps.now());
      } catch (e) {
        // Not writable this run: a file we could not read must not be overwritten by an empty queue.
        deps.warn('requests.json could not be read; starting empty and not saving', e);
        writable = false;
        parsed = parseRequestsFile(null, deps.now());
      }
      if (parsed.kind === 'newer') {
        writable = false;
        deps.warn('requests.json is from a newer version; requests will not be saved');
      } else if (parsed.kind === 'corrupt') {
        deps.warn('requests.json is unreadable; starting empty, and the next save replaces it');
      }
      if (parsed.dropped > 0) {
        deps.warn(`dropped ${parsed.dropped} unreadable request(s) from requests.json`);
      }
      presence = parsed.file.presence;
      queue.load(parsed.file.requests);
      if (presence.state !== 'away') return;
      if (presence.until === null) return;
      const untilMs = Date.parse(presence.until);
      if (Number.isNaN(untilMs)) {
        deps.warn('requests.json has an invalid away end; ending Away');
        setAway(false, null);
      } else if (untilMs <= deps.now()) {
        setAway(false, null);
      } else {
        armAway(presence.until);
      }
    },

    async stop() {
      stopping = true;
      for (const id of [...remoteWaits.keys()]) queue.withdraw(id, 'conduit', 'Conduit stopped');
      if (persistTimer !== null) {
        deps.clearTimer(persistTimer.handle);
        persistTimer = null;
      }
      disarmAway();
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

    async answerFromRenderer(requestId, answer, windowId) {
      const record = queue.get(requestId);
      if (record !== undefined && !isVisibleRequest(record)) {
        return {
          ok: false,
          reason: 'not_answerable',
          message: 'permission requests are answered through the policy',
          request: null,
        };
      }
      if (record !== undefined && record.source === 'message' && record.state === 'open') {
        const checked = validateAnswer(record, answer);
        if (!checked.ok) {
          return {
            ok: false,
            reason: 'invalid_answer',
            message: checked.error.message,
            request: viewOf(record),
          };
        }
        const { outcome, text } = checked.value;
        if (outcome === 'answered' && text !== undefined) {
          if (record.messageId !== null && replying.has(record.messageId)) {
            return {
              ok: false,
              reason: 'not_answerable',
              message: 'the reply is already being sent',
              request: viewOf(record),
            };
          }
          if (record.messageId !== null) replying.add(record.messageId);
          let sent: boolean;
          try {
            sent = await deps.replyToQuestion(record, text);
          } finally {
            if (record.messageId !== null) replying.delete(record.messageId);
          }
          if (!sent) {
            return {
              ok: false,
              reason: 'not_answerable',
              message: 'the reply could not be sent; try again',
              request: viewOf(record),
            };
          }
        }
      }

      const result = queue.answer(requestId, answer, { kind: 'you', windowId });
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
      if (answered.source === 'scheduler' && answered.session !== null) {
        // Before acting: acting can re-enter onAttention synchronously while the issue persists.
        handledIssues.set(answered.session, answered.body);
        actOnScheduler(answered, answered.session);
      }
      return { ok: true, request: view(answered) };
    },

    setAway,

    humanActive() {
      if (presence.state === 'away') setAway(false, null);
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
        presence,
      };
    },

    ownerPermissions() {
      return structuredClone(
        queue
          .records()
          .filter((r) => r.kind === 'permission' && r.remote == null && r.session !== null),
      );
    },

    presence() {
      return presence;
    },
    createPermission(sessionId, fields, expiresAt) {
      const created = queue.createBound(
        { requester: fields.requester, ...deps.stampOf(sessionId) },
        { title: fields.title, body: fields.body, permission: fields.permission, remote: null },
        expiresAt,
      );
      rememberDetail(created.id, fields.detail);
      return created;
    },

    createRemotePermission(principal, fields, expiresAt) {
      const remote: RemoteRequester = { handle: principal.handle, machineId: principal.machineId };
      const created = queue.createBound(
        { requester: requesterOfRemote(remote), session: null, space: null, lead: null },
        {
          title: fields.tool,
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
      rememberDetail(created.id, fields.detail);
      return { id: created.id, ended };
    },

    mirrorOf() {
      const inWindow = (r: RequestRecord): boolean =>
        r.endedAt !== null && deps.now() - Date.parse(r.endedAt) <= MIRROR_ENDED_MS;
      const open = queue.open();
      const details = describedPermissions(open);
      return [...open, ...queue.ended(REQUEST_MIRROR_MAX, inWindow)]
        .slice(0, REQUEST_MIRROR_MAX)
        .map((record) => mirrorOfRecord(record, deps, details.get(record.id)));
    },

    hasEnded() {
      return (
        queue.ended(
          1,
          (r) => r.endedAt !== null && deps.now() - Date.parse(r.endedAt) <= MIRROR_ENDED_MS,
        ).length > 0
      );
    },

    onMirrorChange(listener) {
      mirrorListeners.add(listener);
      return () => {
        mirrorListeners.delete(listener);
      };
    },

    onPresenceChanged: notifyMirror,

    applyRemoteAnswer(requestId, answer, answerId, machineId, minor) {
      const cacheKey = `${machineId}:${answerId}`;
      const seen = remoteAnswers.get(cacheKey);
      if (seen) return seen.result;

      const result = Promise.resolve()
        .then(() => applyRemote(requestId, answer, machineId, minor))
        .finally(() => {
          entry.settled = true;
          if (remoteAnswers.size <= REMOTE_ANSWER_DEDUPE_MAX) return;
          for (const [oldest, cached] of remoteAnswers) {
            if (cached.settled) {
              remoteAnswers.delete(oldest);
              break;
            }
          }
        });
      const entry = { result, settled: false };
      remoteAnswers.set(cacheKey, entry);
      return result;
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
      return deps.onPermissionAnswer(r, a, by);
    },
  };
}
