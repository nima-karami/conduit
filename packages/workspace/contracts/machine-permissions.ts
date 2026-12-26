import type {
  PermissionAnswer,
  PolicyDecision,
  PreviewDraft,
  PreviewIntent,
  ReplayResult,
} from '../conduit-mcp/policy-types';
import { validateAnswer } from '../conduit-mcp/request-args';
import type { OwnerPermissionCursor, OwnerPermissionPage } from '../conduit-mcp/request-types';
import {
  type ConfigError,
  type ConfigReply,
  isAssignmentAt,
  isConfigRev,
  isRemotePoint,
} from './machine-config';
import type { CodexPostureView, NativeSessionUi } from './native-launch';
import {
  hasKeys,
  isCallId,
  isPrintableCapped,
  isRec,
  isWireSessionId,
  nullable,
  oneOf,
  str,
} from './wire-checks';

/**
 * Permissions of one machine, for its owner's own clients only. Never for an agent or another person.
 * Not part of ConfigOp, which other machines may send: they never answer a request.
 * `baseRev` is the `rev` that `policy.get` answered.
 */
export type PermissionOp =
  | { op: 'replay'; baseRev: string; draft: PreviewDraft }
  /** What would happen, with the saved rules or with `draft`. Changes nothing. */
  | {
      op: 'check';
      baseRev: string;
      sessionId: string;
      intent: PreviewIntent;
      draft: PreviewDraft | null;
    }
  /** `revision` is the grant's own `lifecycleRevision`, 0 when it has none. */
  | { op: 'grant.extend' | 'grant.renew'; baseRev: string; id: string; revision: number }
  | { op: 'grant.revokeWithUndo'; baseRev: string; id: string; revision: number }
  /** Works for a few seconds, once, and only from the device that took the permission back. */
  | { op: 'grant.undo'; token: string }
  /** `id` and `at` of the row in Activity. */
  | { op: 'activity.allowOnce'; id: string; at: string }
  | { op: 'native.get' }
  | { op: 'codexThread.get'; sessionId: string; generation: number }
  | { op: 'codexThread.link'; sessionId: string; generation: number; threadId: string }
  | { op: 'requests.get'; state: 'open' | 'closed'; cursor: OwnerPermissionCursor | null }
  | { op: 'requests.answer'; id: string; answer: PermissionAnswer };

export interface NativeSessionView extends NativeSessionUi {
  /** Which start of the session this is, for `codexThread.*`. Null while it isn't running. */
  generation: number | null;
}

export type PermissionResult =
  | ({ op: 'replay'; rev: string } & Omit<Extract<ReplayResult, { ok: true }>, 'ok' | 'editToken'>)
  | { op: 'check'; rev: string; decision: PolicyDecision }
  /** `undoToken` only after taking back, and only while that can still be undone. */
  | { op: 'grant'; rev: string; undoToken: string | null }
  | { op: 'allowedOnce'; rev: string }
  | { op: 'native'; rev: string; sessions: Record<string, NativeSessionView> }
  | { op: 'codexThread'; sessionId: string; generation: number; view: CodexPostureView }
  | { op: 'requests'; rev: string; page: OwnerPermissionPage }
  | { op: 'answered'; rev: string; id: string };

/** `stale`: read again. `ended`: answered elsewhere, withdrawn or expired. */
export type PermissionError = ConfigError | 'ended';
export type PermissionReply =
  | { ok: true; result: PermissionResult }
  | {
      ok: false;
      error: PermissionError | Exclude<Extract<ConfigReply, { ok: false }>['error'], ConfigError>;
      message: string;
    };

export interface PermissionCalls {
  permissions(op: PermissionOp): Promise<PermissionReply>;
}

/** What `permissions:changed` names. A change of rules or grants comes as `config:changed`, area `policy`. */
export const PERMISSION_AREAS = ['native', 'requests'] as const;
export type PermissionArea = (typeof PERMISSION_AREAS)[number];
export interface PermissionsChanged {
  type: 'permissions:changed';
  revs: Partial<Record<PermissionArea, string>>;
}

const isCount = (v: unknown, least: number): boolean =>
  typeof v === 'number' && Number.isSafeInteger(v) && v >= least;
const isTime = (v: unknown): boolean =>
  str(v) && v.length === 24 && Number.isFinite(Date.parse(v)) && new Date(v).toISOString() === v;
const isRowId = (v: unknown): boolean => isPrintableCapped(v, 512);
const isThreadId = (v: unknown): boolean =>
  str(v) && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(v);

const isIntent = (v: unknown): boolean =>
  (hasKeys(v, ['tool', 'targetSessionId']) &&
    v.tool === 'close_session' &&
    isWireSessionId(v.targetSessionId)) ||
  (hasKeys(v, ['tool', 'path']) && v.tool === 'open_file' && isPrintableCapped(v.path, 512));

function isDraft(v: unknown): boolean {
  if (!hasKeys(v, ['point', 'assignment'])) return false;
  const { point, assignment } = v;
  if (isRec(point) && point.kind === 'session') {
    const { sessionId } = point;
    return (
      hasKeys(point, ['kind', 'sessionId']) &&
      isWireSessionId(sessionId) &&
      nullable(assignment, (a) => isAssignmentAt({ kind: 'session', sessionId }, a))
    );
  }
  return isRemotePoint(point) && nullable(assignment, (a) => isAssignmentAt(point, a));
}

const isAnswer = (v: unknown): boolean =>
  validateAnswer({ kind: 'permission', source: 'policy', options: [], multi: false }, v).ok;

export function isPermissionOp(v: unknown): v is PermissionOp {
  if (!isRec(v)) return false;
  switch (v.op) {
    case 'replay':
      return hasKeys(v, ['op', 'baseRev', 'draft']) && isConfigRev(v.baseRev) && isDraft(v.draft);
    case 'check':
      return (
        hasKeys(v, ['op', 'baseRev', 'sessionId', 'intent', 'draft']) &&
        isConfigRev(v.baseRev) &&
        isWireSessionId(v.sessionId) &&
        isIntent(v.intent) &&
        nullable(v.draft, isDraft)
      );
    case 'grant.extend':
    case 'grant.renew':
    case 'grant.revokeWithUndo':
      return (
        hasKeys(v, ['op', 'baseRev', 'id', 'revision']) &&
        isConfigRev(v.baseRev) &&
        isCallId(v.id) &&
        isCount(v.revision, 0)
      );
    case 'grant.undo':
      return hasKeys(v, ['op', 'token']) && isCallId(v.token);
    case 'activity.allowOnce':
      return hasKeys(v, ['op', 'id', 'at']) && isRowId(v.id) && isTime(v.at);
    case 'native.get':
      return hasKeys(v, ['op']);
    case 'codexThread.get':
      return (
        hasKeys(v, ['op', 'sessionId', 'generation']) &&
        isWireSessionId(v.sessionId) &&
        isCount(v.generation, 1)
      );
    case 'codexThread.link':
      return (
        hasKeys(v, ['op', 'sessionId', 'generation', 'threadId']) &&
        isWireSessionId(v.sessionId) &&
        isCount(v.generation, 1) &&
        isThreadId(v.threadId)
      );
    case 'requests.get':
      return (
        hasKeys(v, ['op', 'state', 'cursor']) &&
        oneOf(v.state, ['open', 'closed']) &&
        nullable(
          v.cursor,
          (c) => hasKeys(c, ['at', 'id']) && isTime(c.at) && isPrintableCapped(c.id, 256),
        )
      );
    case 'requests.answer':
      return (
        hasKeys(v, ['op', 'id', 'answer']) && isPrintableCapped(v.id, 256) && isAnswer(v.answer)
      );
    default:
      return false;
  }
}
