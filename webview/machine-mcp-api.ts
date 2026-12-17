import { nativeProjection } from '../src/conduit-mcp/policy-native';
import { pointKey } from '../src/conduit-mcp/policy-profiles';
import type {
  AssignmentPoint,
  LocalPolicyEdit,
  PolicyEditError,
  PolicyEditResult,
  PolicyUiState,
  ProfileReviewDisplay,
} from '../src/conduit-mcp/policy-types';
import type { RemotePolicyEdit } from '../src/conduit-mcp/ui-types';
import type { ConfigReply, ConfigResult } from '../src/contracts/machine-config';
import type { MachineRef, SettingsTarget } from './settings-target';
import type { ConduitMcpApi } from './use-conduit-mcp';

export type MachineSessionRules = Extract<ConfigResult, { op: 'sessionRules' }>;

export function machineSpaceName(
  machine: string,
  spaces: MachineSessionRules['spaces'],
  projectId: string,
): string {
  return spaces.find((space) => space.projectId === projectId)?.name ?? `a space on ${machine}`;
}

const CONFIG_EDIT_ERRORS: Record<Extract<ConfigReply, { ok: false }>['error'], PolicyEditError> = {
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
  const assignments = [...portable.assignments];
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

export function machineMcpApi(
  base: Pick<ConduitMcpApi, 'state' | 'remoteEdit' | 'remotePolicy' | 'revokeGrant'>,
  machine: MachineRef,
  config: SettingsTarget['config'],
  sessionRules?: MachineSessionRules,
  onSessionRules?: (rules: MachineSessionRules) => void,
): ConduitMcpApi {
  const { machineId } = machine;
  const remote = base.state?.policy.machines.find((row) => row.machineId === machineId);
  const policy =
    remote && (sessionRules ? sessionPolicy(remote.policy, sessionRules) : remote.policy);
  const portable = (edit: RemotePolicyEdit, token: string, digest?: string) =>
    base.remoteEdit(
      machineId,
      editTokens(token).portable,
      edit,
      digest === reviewed(edit, token) ? true : undefined,
    );

  async function saveSessionRule(
    point: Extract<AssignmentPoint, { kind: 'session' }>,
    assignment: Extract<LocalPolicyEdit, { kind: 'assignment' }>['assignment'],
    token: string,
    digest?: string,
  ): Promise<PolicyEditResult> {
    if (machine.state !== 'up' && machine.state !== 'degraded') {
      return { ok: false, error: 'read-only' };
    }
    const reply = await config({
      op: 'sessionRules.set',
      sessionId: point.sessionId,
      baseRev: editTokens(token).session,
      assignment,
      confirmed:
        digest === reviewed({ kind: 'assignment', point, assignment }, token)
          ? ['native_launch']
          : [],
    });
    if (reply.ok) {
      if (reply.result.op !== 'sessionRules') return { ok: false, error: 'save-failed' };
      onSessionRules?.(reply.result);
      return { ok: true };
    }
    if (reply.current?.op === 'sessionRules') onSessionRules?.(reply.current);
    return { ok: false, error: CONFIG_EDIT_ERRORS[reply.error] };
  }

  return {
    state:
      base.state && remote && policy
        ? {
            ...base.state,
            native: {},
            nativeImpact: null,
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
            requests: { ...base.state.requests, open: [], ended: [] },
            policy: { ...policy, machines: [remote] },
          }
        : null,
    acknowledgeMigration: noResult,
    saveAssignment(point, assignment, token, digest) {
      return point.kind === 'session'
        ? saveSessionRule(point, assignment, token, digest)
        : portable({ kind: 'assignment', point, assignment }, token, digest);
    },
    saveProfile: (profile, token, digest) => portable({ kind: 'profile', profile }, token, digest),
    deleteProfile: (profileId, replacement, token, digest) =>
      portable({ kind: 'delete-profile', profileId, replacement }, token, digest),
    async reviewLocalPolicy(edit, token) {
      const receiverToken =
        edit.kind === 'assignment' && edit.point.kind === 'peer'
          ? remote?.policy.editToken
          : policy?.editToken;
      if (!policy || (policy.editToken !== token && receiverToken !== token)) {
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
      remote ? base.remotePolicy(machineId, 'retry-save', remote.policy.editToken) : noResult(),
    async getActivity(query) {
      const reply = await config({
        op: 'activity.get',
        query: query.limit === undefined ? query : { ...query, limit: Math.min(query.limit, 100) },
      });
      return reply.ok && reply.result.op === 'activity' ? reply.result.page : null;
    },
    getActivityRow: noResult,
    previewPolicy: noResult,
    replayPolicy: noResult,
    getOwnerPermissions: noResult,
    linkCodexThread: async () => ({ status: 'unavailable' }),
    codexPostureQuery: async () => ({ status: 'unavailable' }),
    dismissNativeImpact: async () => false,
    async grantLifecycle(operation) {
      if (operation.kind !== 'revoke') return null;
      return (await base.revokeGrant(operation.id, machineId))
        ? { ok: true }
        : { ok: false, error: 'save-failed' };
    },
    revokeGrant: (id) => base.revokeGrant(id, machineId),
    getThread: noResult,
    send: noResult,
    getAttachment: noResult,
    markRead: noEffect,
    allowMore: noEffect,
    pause: noEffect,
    retry: noEffect,
    remoteEdit: (_machine, token, edit, consent) =>
      base.remoteEdit(machineId, editTokens(token).portable, edit, consent),
    remotePolicy: (_machine, action, token, consent) =>
      base.remotePolicy(machineId, action, editTokens(token).portable, consent),
    answerRequest: async () => ({ ...remoteOnly, request: null }),
    answerPermission: async () => remoteOnly,
    setAway: noEffect,
  };
}
