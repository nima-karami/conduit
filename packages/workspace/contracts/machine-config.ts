import type { LauncherDTO } from '../agents/launchers';
import type { ActivityPage, ActivityQuery } from '../conduit-mcp/activity-query';
import { parseActivityQuery } from '../conduit-mcp/activity-query';
import { AGENT_CLIS } from '../conduit-mcp/install-types';
import { validatePolicyAssignment, validatePolicyProfile } from '../conduit-mcp/policy-file';
import type {
  Assignment,
  AssignmentPoint,
  LocalPolicyEdit,
  PolicyBatchReview,
  PolicyConsequence,
  PolicyUiState,
  ProfileId,
} from '../conduit-mcp/policy-types';
import { POLICY_BATCH_MAX_EDITS } from '../conduit-mcp/policy-types';
import type {
  ProjectSetupPlan,
  ProjectSetupRequest,
  ProjectSetupResult,
  ProjectSetupStatus,
  SetupPlan,
  SetupRequest,
  SetupResult,
  SetupStatus,
} from '../conduit-mcp/setup-types';
import { CLI_KINDS, TOOL_NAMES } from '../conduit-mcp/tool-policy';
import type { RemotePolicyEdit } from '../conduit-mcp/ui-types';
import type { ServerSettings } from './server-protocol';
import {
  arrayOf,
  bool,
  hasKeys,
  isCallId,
  isPrintableCapped,
  isRec,
  isWireSessionId,
  nullable,
  oneOf,
  optional,
  str,
} from './wire-checks';

export const REMOTE_SETTINGS_KEYS = [
  'conduitMcp',
  'autoResume',
  'autoRelaunchStale',
  'restoreSessions',
  'scrollbackPersistence',
  'trackCwd',
  'defaultAgentId',
] as const satisfies readonly (keyof ServerSettings)[];

export type RemoteSettings = Pick<ServerSettings, (typeof REMOTE_SETTINGS_KEYS)[number]>;
export type ConfigFile = 'agents';
export const CONFIG_FILE_MAX_BYTES = 256 * 1024;
export type Consequence = PolicyConsequence;

export const CONFIG_AREAS = [
  'settings',
  'agents',
  'launchers',
  'setup',
  'sessionRules',
  'policy',
] as const;
export type ConfigArea = (typeof CONFIG_AREAS)[number];
export type ConfigOp =
  | { op: 'settings.get' }
  | {
      op: 'settings.set';
      baseRev: string;
      patch: Partial<RemoteSettings>;
      confirmed: Consequence[];
    }
  | { op: 'file.get'; file: ConfigFile }
  | { op: 'file.set'; file: ConfigFile; baseRev: string; text: string }
  | { op: 'launchers.get' }
  | { op: 'launchers.add'; commandLine: string; label: string | null }
  | { op: 'projectSetup.get' }
  | { op: 'projectSetup.plan'; request: ProjectSetupRequest }
  | { op: 'projectSetup.apply'; planId: string }
  | { op: 'setup.get' }
  | { op: 'setup.plan'; request: SetupRequest }
  | { op: 'setup.apply'; planId: string }
  | { op: 'sessionRules.get' }
  | {
      op: 'sessionRules.set';
      baseRev: string;
      sessionId: string;
      assignment: Assignment | null;
      confirmed: Consequence[];
    }
  | { op: 'policy.get' }
  | { op: 'policy.set'; baseRev: string; edit: RemotePolicyEdit; confirmed: Consequence[] }
  | { op: 'policy.batch.review'; requestId: string; edits: LocalPolicyEdit[] }
  | {
      op: 'policy.batch.save';
      requestId: string;
      edits: LocalPolicyEdit[];
      editToken: string;
      digest: string;
      confirmed: Consequence[];
    }
  | { op: 'policy.retry'; baseRev: string }
  | { op: 'grant.revoke'; id: string }
  | { op: 'activity.get'; query: ActivityQuery };

export type ConfigResult =
  | { op: 'settings'; rev: string; values: RemoteSettings }
  | { op: 'file'; file: ConfigFile; rev: string; text: string }
  | {
      op: 'launchers';
      rev: string;
      launchers: LauncherDTO[];
      agents: { id: string; label: string }[];
    }
  | { op: 'projectSetup'; rev: string; projects: ProjectSetupStatus[] }
  | { op: 'projectSetupPlan'; plan: ProjectSetupPlan }
  | { op: 'projectSetupApplied'; result: ProjectSetupResult }
  | { op: 'setup'; rev: string; status: SetupStatus }
  | { op: 'setupPlan'; plan: SetupPlan }
  | { op: 'setupApplied'; results: SetupResult[] }
  | {
      op: 'sessionRules';
      rev: string;
      rows: {
        sessionId: string;
        assignment: Assignment | null;
        inheritedPoint: AssignmentPoint;
        inheritedProfileId: ProfileId;
      }[];
      spaces: { projectId: string; name: string }[];
      controllers: { machineId: string; name: string }[];
    }
  /** `rev` is new after every change of the policy, also one made at the machine itself. */
  | { op: 'policy'; rev: string; policy: PolicyUiState }
  | ({ op: 'policyBatchReview'; requestId: string } & Omit<
      Extract<PolicyBatchReview, { ok: true }>,
      'ok'
    >)
  | { op: 'activity'; page: ActivityPage };

export const CONFIG_ERRORS = [
  'stale',
  'invalid_value',
  'needs_confirmation',
  'unavailable',
  'too_large',
  'not_found',
  'refused',
] as const;
export type ConfigError = (typeof CONFIG_ERRORS)[number];
export type ConfigReply =
  | { ok: true; result: ConfigResult }
  | {
      ok: false;
      error: ConfigError | 'peer_unreachable' | 'peer_incompatible' | 'peer_revoked' | 'no_answer';
      message: string;
      key?: string;
      consequences?: Consequence[];
      current?: ConfigResult;
    };

export const SETUP_ITEMS = ['mcp', 'skill', 'hook'] as const;
export const isConfigRev = (v: unknown): boolean => isPrintableCapped(v, 128);
export const isConfigFile = (v: unknown): boolean => v === 'agents';
export const isConfigText = (v: unknown): boolean =>
  str(v) &&
  v.length <= CONFIG_FILE_MAX_BYTES &&
  new TextEncoder().encode(v).byteLength <= CONFIG_FILE_MAX_BYTES;
export const isConsequences = (v: unknown): boolean =>
  Array.isArray(v) &&
  v.length <= 2 &&
  v.every((item) => item === 'agents_lose_access' || item === 'native_launch');

export function isConfigSettings(v: unknown, partial: boolean): boolean {
  return (
    hasKeys(v, partial ? [] : REMOTE_SETTINGS_KEYS, partial ? REMOTE_SETTINGS_KEYS : []) &&
    Object.entries(v).every(([key, value]) => {
      if (key === 'autoResume') return oneOf(value, ['on', 'ask', 'off']);
      if (key === 'defaultAgentId') return str(value);
      return bool(value);
    })
  );
}

const RULE_FIELDS = ['decision', 'when', 'reach', 'move'] as const;

export const isConfigAssignment = (v: unknown, sessionId: string): boolean =>
  v === null || isAssignmentAt({ kind: 'session', sessionId }, v);

export function isAssignmentAt(point: AssignmentPoint, v: unknown): boolean {
  return (
    hasKeys(v, ['profileId', 'exceptions', 'onScreenOnly'], ['applyNative', 'pinned']) &&
    arrayOf(
      v.exceptions,
      (ex) =>
        hasKeys(ex, ['tool', 'scope', 'rule']) &&
        isRec(ex.scope) &&
        hasKeys(
          ex.scope,
          ['kind'],
          ex.scope.kind === 'anywhere'
            ? []
            : [
                ex.scope.kind === 'space'
                  ? 'projectId'
                  : ex.scope.kind === 'session'
                    ? 'sessionId'
                    : 'path',
              ],
        ) &&
        hasKeys(ex.rule, [], RULE_FIELDS),
    ) &&
    validatePolicyAssignment(point, v) !== null
  );
}

export function isRemotePoint(v: unknown): v is Exclude<AssignmentPoint, { kind: 'session' }> {
  if (!isRec(v)) return false;
  switch (v.kind) {
    case 'default':
      return hasKeys(v, ['kind']);
    case 'cli':
      return hasKeys(v, ['kind', 'cli']) && oneOf(v.cli, CLI_KINDS);
    case 'peer':
      return hasKeys(v, ['kind', 'machineId']) && isPrintableCapped(v.machineId, 128);
    default:
      return false;
  }
}

const isOwnProfileId = (v: unknown): boolean => str(v) && /^p-./.test(v);

function isPolicyEdit(v: unknown, allowSession = false): boolean {
  if (!isRec(v) || new TextEncoder().encode(JSON.stringify(v)).byteLength > CONFIG_FILE_MAX_BYTES)
    return false;
  switch (v.kind) {
    case 'assignment':
      return (
        hasKeys(v, ['kind', 'point', 'assignment']) &&
        ((isRemotePoint(v.point) &&
          (v.assignment === null || isAssignmentAt(v.point, v.assignment))) ||
          (allowSession &&
            isRec(v.point) &&
            hasKeys(v.point, ['kind', 'sessionId']) &&
            v.point.kind === 'session' &&
            str(v.point.sessionId) &&
            isWireSessionId(v.point.sessionId) &&
            isConfigAssignment(v.assignment, v.point.sessionId)))
      );
    case 'profile':
      return (
        hasKeys(v, ['kind', 'profile']) &&
        hasKeys(v.profile, ['id', 'name', 'builtIn', 'rules'], ['nativeModes']) &&
        optional(v.profile, 'nativeModes', (modes) => hasKeys(modes, [], ['claude', 'codex'])) &&
        hasKeys(v.profile.rules, TOOL_NAMES) &&
        Object.values(v.profile.rules).every((rule) => hasKeys(rule, RULE_FIELDS)) &&
        validatePolicyProfile(v.profile) !== null
      );
    case 'delete-profile':
      return (
        hasKeys(v, ['kind', 'profileId', 'replacement']) &&
        isOwnProfileId(v.profileId) &&
        (oneOf(v.replacement, ['observer', 'worker', 'lead']) || isOwnProfileId(v.replacement))
      );
    default:
      return false;
  }
}

function isPolicyBatch(edits: unknown): boolean {
  return (
    Array.isArray(edits) &&
    edits.length > 0 &&
    edits.length <= POLICY_BATCH_MAX_EDITS &&
    new TextEncoder().encode(JSON.stringify(edits)).byteLength <= CONFIG_FILE_MAX_BYTES &&
    edits.every((edit) => isPolicyEdit(edit, true))
  );
}

export function isConfigOp(v: unknown): v is ConfigOp {
  if (!isRec(v)) return false;
  switch (v.op) {
    case 'settings.get':
    case 'launchers.get':
    case 'projectSetup.get':
    case 'setup.get':
    case 'sessionRules.get':
    case 'policy.get':
      return hasKeys(v, ['op']);
    case 'settings.set':
      return (
        hasKeys(v, ['op', 'baseRev', 'patch', 'confirmed']) &&
        isConfigRev(v.baseRev) &&
        isConfigSettings(v.patch, true) &&
        isConsequences(v.confirmed)
      );
    case 'file.get':
      return hasKeys(v, ['op', 'file']) && isConfigFile(v.file);
    case 'file.set':
      return (
        hasKeys(v, ['op', 'file', 'baseRev', 'text']) &&
        isConfigFile(v.file) &&
        isConfigRev(v.baseRev) &&
        isConfigText(v.text)
      );
    case 'launchers.add':
      return (
        hasKeys(v, ['op', 'commandLine', 'label']) && str(v.commandLine) && nullable(v.label, str)
      );
    case 'setup.plan':
      return (
        hasKeys(v, ['op', 'request']) &&
        hasKeys(v.request, ['action'], ['cli', 'item']) &&
        oneOf(v.request.action, ['setup', 'remove', 'replace', 'adopt']) &&
        optional(v.request, 'cli', (cli) => oneOf(cli, AGENT_CLIS)) &&
        optional(v.request, 'item', (item) => oneOf(item, SETUP_ITEMS))
      );
    case 'projectSetup.plan': {
      if (!hasKeys(v, ['op', 'request']) || !isRec(v.request)) return false;
      const r = v.request;
      return (
        isPrintableCapped(r.path, 4096) &&
        oneOf(r.cli, AGENT_CLIS) &&
        r.action === 'remove' &&
        hasKeys(r, ['action', 'cli', 'path', 'entryScope']) &&
        (r.entryScope === 'project' || (r.entryScope === 'local' && r.cli === 'claude'))
      );
    }
    case 'projectSetup.apply':
    case 'setup.apply':
      return hasKeys(v, ['op', 'planId']) && isCallId(v.planId);
    case 'sessionRules.set':
      return (
        hasKeys(v, ['op', 'baseRev', 'sessionId', 'assignment', 'confirmed']) &&
        isConfigRev(v.baseRev) &&
        str(v.sessionId) &&
        isWireSessionId(v.sessionId) &&
        isConfigAssignment(v.assignment, v.sessionId) &&
        isConsequences(v.confirmed)
      );
    case 'policy.set':
      return (
        hasKeys(v, ['op', 'baseRev', 'edit', 'confirmed']) &&
        isConfigRev(v.baseRev) &&
        isPolicyEdit(v.edit) &&
        isConsequences(v.confirmed)
      );
    case 'policy.batch.review':
      return (
        hasKeys(v, ['op', 'requestId', 'edits']) && isCallId(v.requestId) && isPolicyBatch(v.edits)
      );
    case 'policy.batch.save':
      return (
        hasKeys(v, ['op', 'requestId', 'edits', 'editToken', 'digest', 'confirmed']) &&
        isCallId(v.requestId) &&
        isPolicyBatch(v.edits) &&
        isConfigRev(v.editToken) &&
        str(v.digest) &&
        /^[0-9a-f]{64}$/.test(v.digest) &&
        isConsequences(v.confirmed)
      );
    case 'policy.retry':
      return hasKeys(v, ['op', 'baseRev']) && isConfigRev(v.baseRev);
    case 'grant.revoke':
      return hasKeys(v, ['op', 'id']) && isCallId(v.id);
    case 'activity.get': {
      if (!hasKeys(v, ['op', 'query'])) return false;
      const query = parseActivityQuery(v.query);
      return query !== null && (query.limit === undefined || query.limit <= 100);
    }
    default:
      return false;
  }
}
