import { deepEqualConfig } from '@conduit/workspace/conduit-mcp/install-entries';
import { nativeProjection } from '@conduit/workspace/conduit-mcp/policy-native';
import { pointKey } from '@conduit/workspace/conduit-mcp/policy-profiles';
import type {
  Assignment,
  AssignmentPoint,
  GrantLifecycleResult,
  LocalPolicyEdit,
  PolicyEditError,
  PolicyEditResult,
  PolicyUiState,
  ProfileReviewDisplay,
} from '@conduit/workspace/conduit-mcp/policy-types';
import type { RemotePolicyEdit } from '@conduit/workspace/conduit-mcp/ui-types';
import type {
  ConfigOp,
  ConfigReply,
  ConfigResult,
  Consequence,
} from '@conduit/workspace/contracts/machine-config';
import type {
  PermissionCalls,
  PermissionError,
  PermissionOp,
  PermissionReply,
  PermissionResult,
} from '@conduit/workspace/contracts/machine-permissions';
import type { CodexPostureView } from '@conduit/workspace/contracts/native-launch';
import type { ConduitMcpApi, PolicySaveResult } from '../messages/use-conduit-mcp';
import { machineRequests } from '../permissions/machine-requests';
import type { MachineRef, SettingsTarget } from '../settings/settings-target';

export type MachinePolicy = Extract<ConfigResult, { op: 'policy' }>;
type NativeModes = Extract<PermissionResult, { op: 'native' }>;
export type MachineSessionRules = Extract<ConfigResult, { op: 'sessionRules' }>;

export function machineSpaceName(
  machine: string,
  spaces: MachineSessionRules['spaces'],
  projectId: string,
): string {
  return spaces.find((space) => space.projectId === projectId)?.name ?? `a space on ${machine}`;
}

const EDIT_ERRORS: Record<
  Extract<ConfigReply, { ok: false }>['error'] | PermissionError,
  PolicyEditError
> = {
  ended: 'not-found',
  stale: 'conflict',
  invalid_value: 'invalid-value',
  needs_confirmation: 'native-review-required',
  unavailable: 'save-failed',
  too_large: 'too-large',
  not_found: 'not-found',
  refused: 'read-only',
  peer_unreachable: 'read-only',
  peer_incompatible: 'read-only',
  peer_revoked: 'read-only',
  no_answer: 'save-failed',
};

function editTokens(token: string): { portable: string; session: string } {
  if (token.startsWith('[')) {
    try {
      const raw: unknown = JSON.parse(token);
      if (Array.isArray(raw) && raw.length === 2 && raw.every((part) => typeof part === 'string')) {
        return { portable: raw[0], session: raw[1] };
      }
    } catch {
      return { portable: token, session: token };
    }
  }
  return { portable: token, session: token };
}

const reviewed = (edit: LocalPolicyEdit, token: string): string => JSON.stringify([edit, token]);
const noResult = async () => null;
const noEffect = () => undefined;
const remoteOnly = {
  ok: false as const,
  reason: 'not_answerable' as const,
  message: 'Open this request on the machine that owns it.',
};

function sessionPolicy(portable: PolicyUiState, sessionRules: MachineSessionRules): PolicyUiState {
  const sessions: PolicyUiState['sessions'] = {};
  const assignments = portable.assignments.filter(({ point }) => point.kind !== 'session');
  for (const row of sessionRules.rows) {
    const { sessionId, assignment, inheritedPoint, inheritedProfileId } = row;
    const point = { kind: 'session' as const, sessionId };
    const profileId = assignment?.profileId ?? inheritedProfileId;
    if (assignment) assignments.push({ point, assignment });
    sessions[sessionId] = {
      profileId,
      sourcePoint: assignment ? point : inheritedPoint,
      inheritedPoint,
      inheritedProfileId,
      launchedCli: inheritedPoint.kind === 'cli' ? inheritedPoint.cli : null,
      profileName: portable.profiles.find(({ id }) => id === profileId)?.name ?? profileId,
      exceptions: assignment?.exceptions.length ?? 0,
      source: assignment ? 'session' : inheritedPoint.kind === 'cli' ? 'cli' : 'default',
      label: null,
    };
  }
  return {
    ...portable,
    assignments,
    sessions,
    editToken: JSON.stringify([portable.editToken, sessionRules.rev]),
  };
}

function candidate(policy: PolicyUiState, edit: LocalPolicyEdit) {
  let { assignments, profiles } = policy;
  if (edit.kind === 'assignment') {
    assignments = assignments.filter(({ point }) => pointKey(point) !== pointKey(edit.point));
    if (edit.assignment) assignments.push({ point: edit.point, assignment: edit.assignment });
  } else if (edit.kind === 'profile') {
    profiles = [...profiles.filter(({ id }) => id !== edit.profile.id), edit.profile];
  } else {
    profiles = profiles.filter(({ id }) => id !== edit.profileId);
    assignments = assignments.map((entry) =>
      entry.assignment.profileId === edit.profileId
        ? { ...entry, assignment: { ...entry.assignment, profileId: edit.replacement } }
        : entry,
    );
  }
  return { assignments, profiles };
}

const LOST: ReadonlySet<Extract<PermissionReply, { ok: false }>['error']> = new Set([
  'no_answer',
  'peer_unreachable',
]);

function holds(now: PolicyUiState, edit: LocalPolicyEdit): boolean {
  switch (edit.kind) {
    case 'profile':
      return deepEqualConfig(
        now.profiles.find(({ id }) => id === edit.profile.id),
        edit.profile,
      );
    case 'delete-profile':
      return !now.profiles.some(({ id }) => id === edit.profileId);
    case 'assignment':
      return deepEqualConfig(
        now.assignments.find(({ point }) => pointKey(point) === pointKey(edit.point))?.assignment ??
          null,
        edit.assignment,
      );
  }
}

function holdsRule(now: MachineSessionRules, edit: LocalPolicyEdit): boolean {
  if (edit.kind !== 'assignment' || edit.point.kind !== 'session') return false;
  const { sessionId } = edit.point;
  const row = now.rows.find((entry) => entry.sessionId === sessionId);
  return row !== undefined && deepEqualConfig(row.assignment, edit.assignment);
}

type GrantOperation = Parameters<ConduitMcpApi['grantLifecycle']>[0];
const GRANT_OPS = {
  extend: 'grant.extend',
  renew: 'grant.renew',
  revoke: 'grant.revokeWithUndo',
} as const;

function grantOp(operation: GrantOperation): PermissionOp {
  if (operation.kind === 'undo') return { op: 'grant.undo', token: operation.token };
  const { kind, id, revision, expectedToken } = operation;
  return { op: GRANT_OPS[kind], baseRev: editTokens(expectedToken).portable, id, revision };
}

interface MachineMcpDeps {
  machine: MachineRef;
  config: SettingsTarget['config'];
  /** From `machineActivity`, made once per machine: a list loads again whenever this is a new one. */
  getActivity: ConduitMcpApi['getActivity'];
  permissions: PermissionCalls['permissions'];
  native?: NativeModes;
  policy?: MachinePolicy;
  sessionRules?: MachineSessionRules;
  /** False while the newest rules couldn't be read. What is shown may be out of date by then. */
  current: boolean;
  onPolicy(policy: MachinePolicy): void;
  onSessionRules(rules: MachineSessionRules): void;
  confirm(consequences: Consequence[]): Promise<boolean>;
}

/** The policy of another machine as this app reads its own. */
export function machinePolicy({
  machine,
  policy: read,
  sessionRules,
  current,
}: Pick<MachineMcpDeps, 'machine' | 'policy' | 'sessionRules' | 'current'>) {
  const writable = current && (machine.state === 'up' || machine.state === 'degraded');
  const portable: PolicyUiState | undefined = read && {
    ...read.policy,
    editToken: read.rev,
    readOnly: read.policy.readOnly || !writable,
  };
  const policy = portable && (sessionRules ? sessionPolicy(portable, sessionRules) : portable);
  return { writable, portable, policy };
}

export function machineActivity(config: SettingsTarget['config']): ConduitMcpApi['getActivity'] {
  return async (query) => {
    const reply = await config({
      op: 'activity.get',
      query: query.limit === undefined ? query : { ...query, limit: Math.min(query.limit, 100) },
    });
    return reply.ok && reply.result.op === 'activity' ? reply.result.page : null;
  };
}

export function machineMcpApi(d: MachineMcpDeps): ConduitMcpApi {
  const { config, permissions } = d;
  const { writable, portable, policy } = machinePolicy(d);

  function take(result: ConfigResult | undefined): boolean {
    if (result?.op === 'policy') d.onPolicy(result);
    else if (result?.op === 'sessionRules') d.onSessionRules(result);
    else return false;
    return true;
  }

  async function save(
    edit: LocalPolicyEdit,
    token: string,
    digest: string | undefined,
    op: (confirmed: Consequence[]) => ConfigOp,
  ): Promise<PolicySaveResult> {
    if (!writable) return { ok: false, error: 'read-only' };
    let confirmed: Consequence[] = digest === reviewed(edit, token) ? ['native_launch'] : [];
    for (;;) {
      const reply = await config(op(confirmed));
      if (!reply.ok && LOST.has(reply.error)) return settle(edit, token);
      if (reply.ok) return take(reply.result) ? { ok: true } : { ok: false, error: 'save-failed' };
      const open = (reply.consequences ?? []).filter((item) => !confirmed.includes(item));
      if (reply.error !== 'needs_confirmation' || open.length === 0) {
        take(reply.current);
        return { ok: false, error: EDIT_ERRORS[reply.error] };
      }
      if (!(await d.confirm(open))) return { ok: false, error: 'canceled' };
      confirmed = [...confirmed, ...open];
    }
  }
  const savePortable = (edit: RemotePolicyEdit, token: string, digest?: string) =>
    save(edit, token, digest, (confirmed) => ({
      op: 'policy.set',
      baseRev: editTokens(token).portable,
      edit,
      confirmed,
    }));
  const saveSessionRule = (
    point: Extract<AssignmentPoint, { kind: 'session' }>,
    assignment: Assignment | null,
    token: string,
    digest?: string,
  ) =>
    save({ kind: 'assignment', point, assignment }, token, digest, (confirmed) => ({
      op: 'sessionRules.set',
      sessionId: point.sessionId,
      baseRev: editTokens(token).session,
      assignment,
      confirmed,
    }));

  async function readAgain(op: 'policy.get' | 'sessionRules.get') {
    const reply = await config({ op });
    if (!reply.ok) return null;
    take(reply.result);
    return reply.result;
  }

  /** The answer to a save was lost, not the save: what the machine has now says which. */
  async function settle(edit: LocalPolicyEdit, token: string): Promise<PolicySaveResult> {
    const own = edit.kind === 'assignment' && edit.point.kind === 'session';
    const now = await readAgain(own ? 'sessionRules.get' : 'policy.get');
    const { portable, session } = editTokens(token);
    if (now?.op === 'policy' && holds(now.policy, edit)) return { ok: true };
    if (now?.op === 'sessionRules' && holdsRule(now, edit)) return { ok: true };
    if (now && 'rev' in now && now.rev === (own ? session : portable))
      return { ok: false, error: 'save-failed' };
    return { ok: false, error: 'no-answer' };
  }

  async function change(
    op: ConfigOp,
    done: (now: PolicyUiState) => boolean,
  ): Promise<PolicyEditResult | null> {
    if (!writable) return { ok: false, error: 'read-only' };
    const reply = await config(op);
    if (!reply.ok && LOST.has(reply.error)) {
      const now = await readAgain('policy.get');
      if (now?.op !== 'policy') return null;
      return done(now.policy) ? { ok: true } : { ok: false, error: 'save-failed' };
    }
    if (take(reply.ok ? reply.result : reply.current) && reply.ok) return { ok: true };
    return { ok: false, error: reply.ok ? 'save-failed' : EDIT_ERRORS[reply.error] };
  }

  const isRevoked = (id: string, { grants }: PolicyUiState) =>
    !grants.some((grant) => grant.id === id && grant.state === 'active');

  async function grantLifecycle(operation: GrantOperation): Promise<GrantLifecycleResult | null> {
    if (!writable) return { ok: false, error: 'read-only' };
    const reply = await permissions(grantOp(operation));
    if (reply.ok) {
      if (reply.result.op !== 'grant') return { ok: false, error: 'save-failed' };
      const { undoToken } = reply.result;
      return { ok: true, ...(undoToken !== null && { undoToken }) };
    }
    const now = await readAgain('policy.get');
    if (!LOST.has(reply.error)) return { ok: false, error: EDIT_ERRORS[reply.error] };
    if (now?.op !== 'policy' || operation.kind === 'undo') return null;
    const { kind, id, revision } = operation;
    const done =
      kind === 'revoke'
        ? isRevoked(id, now.policy)
        : now.policy.grants.some(
            (grant) => grant.id === id && (grant.lifecycleRevision ?? 0) > revision,
          );
    return done ? { ok: true } : { ok: false, error: 'save-failed' };
  }

  async function codexThread(op: PermissionOp): Promise<CodexPostureView> {
    const reply = await permissions(op);
    return reply.ok && reply.result.op === 'codexThread'
      ? reply.result.view
      : { status: 'unavailable' };
  }

  return {
    state: policy
      ? {
          enabled: true,
          storeError: null,
          loading: false,
          native: d.native?.sessions ?? {},
          sessions: {},
          threads: [],
          attention: [],
          youUnread: 0,
          youUrgent: 0,
          youUnreadByThread: [],
          switchable: [],
          notConnected: {},
          awaitingApproval: [],
          waitingAsks: 0,
          requests: {
            open: [],
            ended: [],
            presence: { state: 'here', since: '', until: null, lastAway: null },
          },
          policy,
        }
      : null,
    nativeGeneration: (id) => d.native?.sessions[id]?.generation,
    portableToken: portable?.editToken,
    acknowledgeMigration: noResult,
    saveAssignment(point, assignment, token, digest) {
      return point.kind === 'session'
        ? saveSessionRule(point, assignment, token, digest)
        : savePortable({ kind: 'assignment', point, assignment }, token, digest);
    },
    saveProfile: (profile, token, digest) =>
      savePortable({ kind: 'profile', profile }, token, digest),
    deleteProfile: (profileId, replacement, token, digest) =>
      savePortable({ kind: 'delete-profile', profileId, replacement }, token, digest),
    async reviewLocalPolicy(edit, token) {
      const receiverToken =
        edit.kind === 'assignment' && edit.point.kind === 'session'
          ? policy?.editToken
          : portable?.editToken;
      if (!policy || receiverToken !== token) {
        return { ok: false, error: 'conflict' };
      }
      const next = candidate(policy, edit);
      let display: ProfileReviewDisplay | undefined;
      if (edit.kind === 'profile') {
        display = {
          before: policy.profiles.find(({ id }) => id === edit.profile.id) ?? null,
          after: edit.profile,
          optedInPoints: next.assignments.flatMap(({ point, assignment }) =>
            assignment.profileId === edit.profile.id && assignment.applyNative === true
              ? [point]
              : [],
          ),
          affectedSessions: [],
          truncated: false,
        };
      }
      return nativeProjection(policy) === nativeProjection(next)
        ? { ok: true, requiresNativeReview: false, profileDisplay: display }
        : {
            ok: true,
            requiresNativeReview: true,
            digest: reviewed(edit, token),
            profileDisplay: display,
          };
    },
    retryPolicy: () =>
      portable
        ? change(
            { op: 'policy.retry', baseRev: portable.editToken },
            ({ saveError }) => saveError === null,
          )
        : noResult(),
    getActivity: d.getActivity,
    getActivityRow: noResult,
    async previewPolicy(sessionId, intent, draft, token) {
      const baseRev = editTokens(token).portable;
      const reply = await permissions({ op: 'check', baseRev, sessionId, intent, draft });
      if (reply.ok)
        return reply.result.op === 'check'
          ? { ok: true, decision: reply.result.decision, editToken: token, runtime: 'unevaluated' }
          : null;
      if (reply.error === 'stale') await readAgain('policy.get');
      const error = EDIT_ERRORS[reply.error];
      return error === 'conflict' || error === 'invalid-value' || error === 'not-found'
        ? { ok: false, error }
        : null;
    },
    async replayPolicy(draft, token) {
      const baseRev = editTokens(token).portable;
      const reply = await permissions({ op: 'replay', baseRev, draft });
      if (!reply.ok) {
        if (reply.error === 'stale') await readAgain('policy.get');
        const error = EDIT_ERRORS[reply.error];
        return error === 'conflict' || error === 'invalid-value' || error === 'read-only'
          ? { ok: false, error }
          : null;
      }
      if (reply.result.op !== 'replay') return null;
      const { sampled, changed, skipped, truncated, since } = reply.result;
      return { ok: true, editToken: token, sampled, changed, skipped, truncated, since };
    },
    ...machineRequests(permissions),
    linkCodexThread: (sessionId, generation, threadId) =>
      codexThread({ op: 'codexThread.link', sessionId, generation, threadId }),
    codexPostureQuery: (sessionId, generation) =>
      codexThread({ op: 'codexThread.get', sessionId, generation }),
    grantLifecycle,
    revokeGrant: async (id) =>
      (await change({ op: 'grant.revoke', id }, (now) => isRevoked(id, now)))?.ok ?? false,
    allowOnce: async (id, at) =>
      writable && (await permissions({ op: 'activity.allowOnce', id, at })).ok,
    getThread: noResult,
    send: noResult,
    getAttachment: noResult,
    markRead: noEffect,
    allowMore: noEffect,
    pause: noEffect,
    retry: noEffect,
    answerRequest: async () => ({ ...remoteOnly, request: null }),

    setAway: noEffect,
  };
}
