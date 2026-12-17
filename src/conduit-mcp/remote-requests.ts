// A's mirror of the open requests on the machines it controls (CON-42, plan decision 2). B is the
// only writer; nothing here reaches disk. Node-free: the renderer reads the views through McpUiState.

import { cleanStatusText, STATUS_TEXT_LIMIT } from '../agent-status-text';
import {
  OWNER_ANSWER_MIN_MINOR,
  type RequestAnswerBody,
  type RequestMirror,
} from '../contracts/link-protocol';
import type { RemoteRequestSink } from './remote-routing';
import type {
  ListRequestsOutput,
  RemoteRequestFacts,
  RequestsUiState,
  RequestView,
} from './request-types';
import { type Result, toolError } from './types';

/** A mirrored request as the Needs-you queue shows it; `remote.stale` while its link is down. */
export type RemoteRequestView = RequestView & { remote: RemoteRequestFacts };

export interface RemoteRequestRef {
  machineId: string;
  requestId: string;
  mirror: RequestMirror;
  view: RemoteRequestView;
}

export interface RemoteRequests extends RemoteRequestSink {
  views(): RemoteRequestView[];
  resolve(id: string): RemoteRequestRef | null;
}

interface MachineSet {
  /** The seq floor: a snapshot at or below it is stale news. Null until the link's first one. */
  seq: number | null;
  name: string;
  stale: boolean;
  ownerAnswerSupported: boolean;
  requests: RequestMirror[];
}

/** `<requestId>@<machineId>`. Machine ids carry no '@', so the last one splits the id. */
const remoteRequestId = (requestId: string, machineId: string): string =>
  `${requestId}@${machineId}`;

const splitId = (id: string): { requestId: string; machineId: string } | null => {
  const at = id.lastIndexOf('@');
  if (at <= 0 || at === id.length - 1) return null;
  return { requestId: id.slice(0, at), machineId: id.slice(at + 1) };
};

// A permission is answered as an approve/deny, so it is an `attend` blocked on permission (the
// shape typeOf already reads as 'approve'). Its tool and grant detail stay in the mirror.
function viewOf(
  machineId: string,
  set: MachineSet,
  m: RequestMirror,
  machineNameOf: (id: string) => string | undefined,
): RemoteRequestView {
  const permission = m.permission !== null;
  const by = set.ownerAnswerSupported ? m.answer?.by : undefined;
  const byMachineId = by === 'machine' ? m.answer?.byMachineId : undefined;
  const byName = byMachineId === undefined ? undefined : machineNameOf(byMachineId);
  const answeredOn = by === 'you' ? set.name : byName;
  const visiblePermission =
    m.permission === null || set.ownerAnswerSupported
      ? m.permission
      : { tool: m.permission.tool, why: m.permission.why, grantable: false };
  return {
    id: remoteRequestId(m.id, machineId),
    origin: machineId,
    source: permission ? 'policy' : 'agent',
    kind: m.kind === 'permission' ? 'attend' : m.kind,
    requester: m.requester,
    session: null,
    space: null,
    lead: null,
    machine: machineId,
    title: m.title,
    body: m.body,
    options: m.options,
    multi: m.multi,
    draft: m.draft,
    thread: null,
    messageId: null,
    blocked: permission ? 'permission' : null,
    priority: m.priority,
    createdAt: m.createdAt,
    expiresAt: m.expiresAt,
    default: null,
    contentKey: '',
    state: m.state,
    endedAt: null,
    // B's answer names B's own answerer; A has no RequestAnswer for it, so the row carries none.
    answer: null,
    withdrawnBy: null,
    withdrawReason: null,
    supersededBy: null,
    deliveredAt: null,
    permission: null,
    waiting: false,
    waitingUntil: null,
    ...(answeredOn === undefined ? {} : { answeredOn }),
    remote: {
      machineName: set.name,
      stale: set.stale,
      permission: visiblePermission,
      ownerAnswerSupported: set.ownerAnswerSupported,
      ...(set.ownerAnswerSupported && m.sessionId ? { sessionId: m.sessionId } : {}),
      ...(by === undefined ? {} : { by }),
      ...(byName === undefined ? {} : { byName }),
    },
  };
}

export function createRemoteRequests(deps: {
  onChanged(): void;
  machineNameOf(id: string): string | undefined;
}): RemoteRequests {
  const machines = new Map<string, MachineSet>();

  const views = (): RemoteRequestView[] =>
    [...machines].flatMap(([machineId, set]) =>
      set.requests.map((m) => viewOf(machineId, set, m, deps.machineNameOf)),
    );

  return {
    apply(machineId, seq, requests, machineName, minor) {
      const current = machines.get(machineId);
      if (current !== undefined && current.seq !== null && seq <= current.seq) return false;
      const cleaned = requests.map((r) =>
        r.kind === 'attend' ? { ...r, body: cleanStatusText(r.body, STATUS_TEXT_LIMIT) ?? '' } : r,
      );
      machines.set(machineId, {
        seq,
        name: machineName,
        stale: false,
        ownerAnswerSupported: (minor ?? 0) >= OWNER_ANSWER_MIN_MINOR,
        requests: cleaned,
      });
      deps.onChanged();
      return true;
    },

    setLinkState(machineId, state) {
      if (state === 'gone') {
        if (machines.delete(machineId)) deps.onChanged();
        return;
      }
      const current = machines.get(machineId);
      if (current === undefined) return;
      // A new link starts its own seq: B may have restarted, so the floor is reset on up.
      current.stale = state === 'down';
      if (state === 'up') current.seq = null;
      deps.onChanged();
    },

    views,

    resolve(id) {
      const parts = splitId(id);
      if (parts === null) return null;
      const set = machines.get(parts.machineId);
      const mirror = set?.requests.find((m) => m.id === parts.requestId);
      if (set === undefined || mirror === undefined) return null;
      return {
        machineId: parts.machineId,
        requestId: parts.requestId,
        mirror,
        view: viewOf(parts.machineId, set, mirror, deps.machineNameOf),
      };
    },
  };
}

/** The Needs-you queue's open and ended lists with the remote rows added after the local ones. */
export function mergeRemoteRequests(
  local: RequestsUiState,
  remote: readonly RemoteRequestView[],
): RequestsUiState {
  return {
    open: [...local.open, ...remote.filter((r) => r.state === 'open')],
    ended: [...local.ended, ...remote.filter((r) => r.state !== 'open')],
    presence: local.presence,
  };
}

export type RemoteListRow = ListRequestsOutput['requests'][number] & { machine: string };

const DEFAULT_LIST_LIMIT = 50;

/**
 * list_requests with the remote rows added. Agents read these only; they never answer them. The
 * local call has already validated the args, so only the limit and state are read here.
 */
export function mergeListRequests(
  local: Result<ListRequestsOutput>,
  remote: readonly RemoteRequestView[],
  args: unknown,
): Result<{ requests: (ListRequestsOutput['requests'][number] | RemoteListRow)[] }> {
  if (!local.ok) return local;
  const record: Record<string, unknown> = isRecord(args) ? args : {};
  const all = record.state === 'all';
  const limit = typeof record.limit === 'number' ? record.limit : DEFAULT_LIST_LIMIT;
  const rows: RemoteListRow[] = remote
    .filter((r) => all || r.state === 'open')
    .map((r) => ({
      request_id: r.id,
      kind: r.kind,
      title: r.title,
      state: r.state,
      created_at: r.createdAt,
      expires_at: r.expiresAt,
      waiting: false,
      answer: null,
      machine: r.remote.machineName,
    }));
  return { ok: true, value: { requests: [...local.value.requests, ...rows].slice(0, limit) } };
}

export type RemoteAnswerCheck =
  | { ok: true; body: RequestAnswerBody }
  | { ok: false; reason: 'already_ended' | 'invalid_answer'; message: string };

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * Decides an owner's answer to a mirrored request before anything is sent. B validates the full
 * answer against its own record; this keeps what A can know (the state, permission shape and
 * grantability) from crossing the link.
 */
export function checkRemoteAnswer(ref: RemoteRequestRef, answer: unknown): RemoteAnswerCheck {
  if (!isRecord(answer) || typeof answer.outcome !== 'string')
    return { ok: false, reason: 'invalid_answer', message: 'an answer names an outcome' };
  if (ref.mirror.state !== 'open')
    return {
      ok: false,
      reason: 'already_ended',
      message: `request ${ref.requestId} already ${ref.mirror.state}`,
    };
  const isPermission = ref.mirror.kind === 'permission';
  const permission = ref.view.remote.permission;
  const visible = ref.view.remote.ownerAnswerSupported === true && permission?.detail !== undefined;
  const isPermissionOutcome = answer.outcome === 'allowed' || answer.outcome === 'denied';
  if (!isPermission && isPermissionOutcome)
    return { ok: false, reason: 'invalid_answer', message: 'not an answer to a permission' };
  if (isPermission && !isPermissionOutcome)
    return { ok: false, reason: 'invalid_answer', message: 'a permission is allowed or denied' };
  if (answer.outcome === 'allowed' && !visible)
    return {
      ok: false,
      reason: 'invalid_answer',
      message: 'the full permission must be shown to allow it',
    };

  const grant = answer.grant;
  const grantChoice =
    answer.outcome === 'allowed' && permission?.grantable && isRecord(grant)
      ? permission.choices?.find(
          (choice) =>
            choice.who === grant.who && choice.on === grant.on && choice.for === grant.for,
        )
      : undefined;
  if (grant !== undefined && grantChoice === undefined)
    return {
      ok: false,
      reason: 'invalid_answer',
      message: 'the requested grant choice is unavailable',
    };
  if (
    answer.scope !== undefined &&
    (answer.scope !== 'session' ||
      answer.outcome !== 'denied' ||
      !visible ||
      !permission?.canDenySession)
  ) {
    return {
      ok: false,
      reason: 'invalid_answer',
      message: 'this permission has no session denial',
    };
  }
  const body: RequestAnswerBody = { outcome: answer.outcome };
  if (typeof answer.text === 'string') body.text = answer.text;
  const values = answer.values;
  if (Array.isArray(values) && values.every((v): v is string => typeof v === 'string'))
    body.values = values;
  if (typeof answer.reason === 'string') body.reason = answer.reason;
  if (grantChoice) body.grantChoice = grantChoice;
  if (answer.scope === 'session') body.scope = 'session';
  return { ok: true, body };
}

/** The refusal an unreachable machine gives, before anything is sent. */
export const unreachableRemote = (machineName: string) =>
  toolError(
    'peer_unreachable',
    `${machineName} is unreachable; the answer was not sent, answer it when the link is back`,
  );
