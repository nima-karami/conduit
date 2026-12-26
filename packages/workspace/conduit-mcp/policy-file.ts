// Node-free: pure text in, text out.
// Unknown fields are kept and written back (SERVER_FILE_VERSION reader rule); a narrowing field needs a version bump.
import { parseNativeModes } from '../contracts/native-launch';
import {
  REMOTE_POLICY_EXCEPTIONS_MAX,
  REMOTE_POLICY_NAME_MAX,
  REMOTE_POLICY_PATH_MAX,
} from '../contracts/remote-policy';
import { judgePersistedVersion, type ServerFile } from '../contracts/session-identity';
import { printableName } from '../network/addresses';
import { GRANT_FORS } from './grant-store';
import { supportsNativePoint } from './policy-native';
import { OBSERVER } from './policy-profiles';
import { withPinned } from './policy-projection';
import type {
  Assignment,
  AssignmentPoint,
  Decision,
  Exception,
  Grant,
  GrantState,
  GrantWho,
  MigrationSummaryRow,
  OneUseOverride,
  PolicyTarget,
  Profile,
  ProfileId,
  Scope,
  SessionDenial,
  ToolRule,
} from './policy-types';
import {
  CLI_KINDS,
  type CliKind,
  isToolName,
  isValidField,
  MOVE_VALUES,
  REACH_VALUES,
  TOOL_NAMES,
  type ToolName,
  WHEN_VALUES,
} from './tool-policy';

export interface PolicyFile {
  version: 1 | 2 | 3;
  /** Earlier versions wrote it; it stays readable so their files stay valid. */
  rev?: number;
  profiles: Profile[];
  assignments: Array<{ point: AssignmentPoint; assignment: Assignment }>;
  overrides: OneUseOverride[];
  activityReceipts?: { id: string; at: string }[];
  activityReceiptCutoff?: string;
  sessionDenials?: SessionDenial[];
  migratedFrom: 'v0.64' | null;
  notes: {
    onScreenOnlyOffered: string[];
    migrationAcknowledged?: boolean;
    migrationSummary?: MigrationSummaryRow[];
    migrationSummaryTruncated?: boolean;
  };
}

export interface GrantsFile {
  version: 1;
  grants: Grant[];
}

// A profile may omit tools a newer build added; completeRules fills them from Observer.
type RawProfile = Omit<Profile, 'rules'> & { rules: Partial<Record<ToolName, ToolRule>> };
type RawPolicyFile = Omit<PolicyFile, 'profiles'> & { profiles: RawProfile[] };

type Obj = Record<string, unknown>;

const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const isRev = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0;
const isStr = (v: unknown): v is string => typeof v === 'string';
const isBool = (v: unknown): v is boolean => typeof v === 'boolean';
const isIso = (v: unknown): v is string => isStr(v) && !Number.isNaN(Date.parse(v));
const oneOf =
  <T extends string>(values: readonly T[]) =>
  (v: unknown): v is T =>
    values.some((x) => x === v);
const orNull =
  <T>(guard: (v: unknown) => v is T) =>
  (v: unknown): v is T | null =>
    v === null || guard(v);
const arrayOf =
  <T>(guard: (v: unknown) => v is T) =>
  (v: unknown): v is T[] =>
    Array.isArray(v) && v.every(guard);

const DECISIONS: readonly Decision[] = ['allow', 'ask', 'deny'];
const isDecision = oneOf(DECISIONS);
const isWhenOrNull = orNull(oneOf(WHEN_VALUES));
const isReachOrNull = orNull(oneOf(REACH_VALUES));
const isMoveOrNull = orNull(oneOf(MOVE_VALUES));
const isCliKind = (v: unknown): v is CliKind => oneOf(CLI_KINDS)(v);

const isProfileId = (v: unknown): v is ProfileId =>
  isStr(v) && (v === 'observer' || v === 'worker' || v === 'lead' || v.startsWith('p-'));

const isMigrationRow = (v: unknown): v is MigrationSummaryRow =>
  isObj(v) &&
  isObj(v.point) &&
  (v.provenance === undefined ||
    (v.provenance === 'resolved-global' && v.point.kind === 'default')) &&
  (v.point.kind === 'default' ||
    (v.point.kind === 'cli' && isCliKind(v.point.cli)) ||
    (v.point.kind === 'session' && isStr(v.point.sessionId) && v.point.sessionId.length <= 256)) &&
  Array.isArray(v.fields) &&
  v.fields.length <= 128 &&
  v.fields.every(
    (f: unknown) =>
      isObj(f) &&
      isToolName(f.tool) &&
      oneOf(['access', 'when', 'reach', 'move'] as const)(f.field) &&
      isValidField(f.tool, f.field, f.value),
  ) &&
  (v.profileId === 'worker' || v.profileId === 'lead') &&
  Number.isSafeInteger(v.exceptions) &&
  (v.exceptions as number) >= 0 &&
  (v.exceptions as number) <= 512 &&
  isBool(v.onScreenOnly);

const isToolRule = (v: unknown): v is ToolRule =>
  isObj(v) &&
  isDecision(v.decision) &&
  isWhenOrNull(v.when) &&
  isReachOrNull(v.reach) &&
  isMoveOrNull(v.move);

const isRules = (v: unknown): v is Partial<Record<ToolName, ToolRule>> =>
  isObj(v) && TOOL_NAMES.every((t) => v[t] === undefined || isToolRule(v[t]));

const isProfile = (v: unknown): v is RawProfile =>
  isObj(v) &&
  isProfileId(v.id) &&
  isStr(v.name) &&
  isBool(v.builtIn) &&
  isRules(v.rules) &&
  (v.nativeModes === undefined || parseNativeModes(v.nativeModes) !== null);

const isScope = (v: unknown): v is Scope =>
  isObj(v) &&
  (v.kind === 'anywhere' ||
    (v.kind === 'space' && isStr(v.projectId)) ||
    (v.kind === 'folder' && isStr(v.path)) ||
    (v.kind === 'path' && isStr(v.path)) ||
    (v.kind === 'session' && isStr(v.sessionId)));

const isPartialRule = (v: unknown): v is Partial<ToolRule> =>
  isObj(v) &&
  (v.decision === undefined || isDecision(v.decision)) &&
  (v.when === undefined || isWhenOrNull(v.when)) &&
  (v.reach === undefined || isReachOrNull(v.reach)) &&
  (v.move === undefined || isMoveOrNull(v.move));

const isException = (v: unknown): v is Exception =>
  isObj(v) && isToolName(v.tool) && isScope(v.scope) && isPartialRule(v.rule);

// pinned is additive: an older build drops it, which only lets those sessions follow the default again.
const isAssignment = (v: unknown): v is Assignment =>
  isObj(v) &&
  isProfileId(v.profileId) &&
  arrayOf(isException)(v.exceptions) &&
  isBool(v.onScreenOnly) &&
  (v.pinned === undefined || arrayOf(isStr)(v.pinned)) &&
  (v.applyNative === undefined || isBool(v.applyNative));

const isPoint = (v: unknown): v is AssignmentPoint =>
  isObj(v) &&
  ((v.kind === 'session' && isStr(v.sessionId)) ||
    (v.kind === 'peer' && isStr(v.machineId)) ||
    (v.kind === 'cli' && isCliKind(v.cli)) ||
    v.kind === 'default');

const isAssignmentEntry = (v: unknown): v is PolicyFile['assignments'][number] =>
  isObj(v) &&
  isPoint(v.point) &&
  isAssignment(v.assignment) &&
  (v.assignment.applyNative !== true || supportsNativePoint(v.point));

const isTarget = (v: unknown): v is PolicyTarget =>
  isObj(v) &&
  orNull(isStr)(v.sessionId) &&
  orNull(isStr)(v.path) &&
  orNull(isStr)(v.folder) &&
  orNull(isStr)(v.projectId);

const isOverride = (v: unknown): v is OneUseOverride =>
  isObj(v) &&
  isStr(v.id) &&
  isStr(v.sessionId) &&
  isToolName(v.tool) &&
  isTarget(v.target) &&
  isIso(v.createdAt) &&
  (v.generation === undefined || (Number.isSafeInteger(v.generation) && Number(v.generation) > 0));

export const ACTIVITY_RECEIPTS_MAX = 4096;
const isCanonicalUtc = (v: unknown): v is string => isIso(v) && new Date(v).toISOString() === v;
const isActivityReceipt = (v: unknown): v is { id: string; at: string } =>
  isObj(v) &&
  Object.keys(v).length === 2 &&
  isStr(v.id) &&
  v.id.length > 0 &&
  v.id.length <= 512 &&
  !/\p{C}/u.test(v.id) &&
  isCanonicalUtc(v.at);

export const SESSION_DENIALS_MAX = 4096;
const isSessionDenial = (v: unknown): v is SessionDenial =>
  isObj(v) &&
  isStr(v.id) &&
  isStr(v.requestId) &&
  isStr(v.sessionId) &&
  isToolName(v.tool) &&
  isIso(v.createdAt) &&
  new Date(v.createdAt).toISOString() === v.createdAt;

const isFile = (v: unknown): v is RawPolicyFile =>
  isObj(v) &&
  (v.version === 1 || v.version === 2 || v.version === 3) &&
  !(v.version === 3 && v.kind === 'recovery-unavailable') &&
  (v.rev === undefined || isRev(v.rev)) &&
  arrayOf(isProfile)(v.profiles) &&
  arrayOf(isAssignmentEntry)(v.assignments) &&
  (v.version !== 1 ||
    (v.profiles.every((p) => !('nativeModes' in p)) &&
      v.assignments.every((a) => !('applyNative' in a.assignment)))) &&
  arrayOf(isOverride)(v.overrides) &&
  (v.version !== 3 ||
    (arrayOf(isSessionDenial)(v.sessionDenials) &&
      v.sessionDenials.length <= SESSION_DENIALS_MAX &&
      new Set(v.sessionDenials.map((d) => d.requestId)).size === v.sessionDenials.length &&
      new Set(v.sessionDenials.map((d) => d.id)).size === v.sessionDenials.length)) &&
  (v.activityReceipts === undefined ||
    (v.version === 3 &&
      arrayOf(isActivityReceipt)(v.activityReceipts) &&
      v.activityReceipts.length <= ACTIVITY_RECEIPTS_MAX &&
      new Set(v.activityReceipts.map((r) => r.id)).size === v.activityReceipts.length)) &&
  (v.activityReceiptCutoff === undefined ||
    (v.version === 3 && isCanonicalUtc(v.activityReceiptCutoff))) &&
  (v.activityReceipts === undefined || v.activityReceiptCutoff !== undefined) &&
  (v.migratedFrom === null || v.migratedFrom === 'v0.64') &&
  isObj(v.notes) &&
  arrayOf(isStr)(v.notes.onScreenOnlyOffered) &&
  (v.notes.migrationAcknowledged === undefined || isBool(v.notes.migrationAcknowledged)) &&
  (v.notes.migrationSummary === undefined ||
    (Array.isArray(v.notes.migrationSummary) &&
      v.notes.migrationSummary.length <= 16 &&
      v.notes.migrationSummary.every(isMigrationRow))) &&
  (v.notes.migrationSummaryTruncated === undefined || isBool(v.notes.migrationSummaryTruncated));

const GRANT_STATES: readonly GrantState[] = ['active', 'suspended', 'expired', 'revoked'];
const ENDED_STATES: readonly GrantState[] = ['expired', 'revoked'];

const isWho = (v: unknown): v is GrantWho =>
  isObj(v) &&
  ((v.kind === 'session' && isStr(v.sessionId)) ||
    (v.kind === 'cli' && isCliKind(v.cli)) ||
    (v.kind === 'peer' && isStr(v.machineId)));

const isGrant = (v: unknown): v is Grant =>
  isObj(v) &&
  isStr(v.id) &&
  isWho(v.who) &&
  isToolName(v.tool) &&
  isScope(v.on) &&
  oneOf(GRANT_FORS)(v.for) &&
  orNull(isStr)(v.anchorSessionId) &&
  isIso(v.createdAt) &&
  orNull(isIso)(v.expiresAt) &&
  orNull(isIso)(v.lastUsedAt) &&
  (v.lastConsentedAt === undefined || isIso(v.lastConsentedAt)) &&
  (v.useCount === undefined || (Number.isSafeInteger(v.useCount) && Number(v.useCount) >= 0)) &&
  (v.lifecycleRevision === undefined ||
    (Number.isSafeInteger(v.lifecycleRevision) && Number(v.lifecycleRevision) >= 0)) &&
  oneOf(GRANT_STATES)(v.state) &&
  (oneOf(ENDED_STATES)(v.state) ? isIso(v.endedAt) : v.endedAt === null) &&
  orNull(isStr)(v.requestId);

const isGrantsFile = (v: unknown): v is GrantsFile =>
  isObj(v) && v.version === 1 && arrayOf(isGrant)(v.grants);

// A file written before these tools were removed still names them in its lists. Those rows go and the
// rest is kept: an unknown name would otherwise make the whole file corrupt.
const RETIRED_TOOLS: ReadonlySet<unknown> = new Set(['connect_machine', 'disconnect_machine']);
const withoutRetired = (_key: string, value: unknown): unknown =>
  Array.isArray(value)
    ? value.filter((row) => !(isObj(row) && RETIRED_TOOLS.has(row.tool)))
    : value;

type Parsed<T> = { ok: true; file: T } | { ok: false; reason: 'corrupt' | 'newer' };

function parseVersioned<T>(
  text: string,
  file: ServerFile,
  guard: (v: unknown) => v is T,
): Parsed<T> {
  let raw: unknown;
  try {
    raw = JSON.parse(text, withoutRetired);
  } catch {
    return { ok: false, reason: 'corrupt' };
  }
  if (!isObj(raw)) return { ok: false, reason: 'corrupt' };
  const verdict = judgePersistedVersion(file, raw.version);
  if (verdict === 'newer') return { ok: false, reason: 'newer' };
  if (verdict === 'invalid') return { ok: false, reason: 'corrupt' };
  if (!guard(raw)) return { ok: false, reason: 'corrupt' };
  return { ok: true, file: raw };
}

const toText = (v: unknown): string => `${JSON.stringify(v, null, 2)}\n`;

// Every tool gets its own copy, so a parsed rule never aliases the built-in Worker profile.
function completeRules(rules: Partial<Record<ToolName, ToolRule>>): Record<ToolName, ToolRule> {
  const out = { ...OBSERVER.rules };
  for (const tool of TOOL_NAMES) out[tool] = { ...(rules[tool] ?? OBSERVER.rules[tool]) };
  return out;
}

const completeProfile = (p: RawProfile): Profile => ({
  ...p,
  ...(p.nativeModes && {
    nativeModes: { claude: p.nativeModes.claude, codex: p.nativeModes.codex },
  }),
  rules: completeRules(p.rules),
});

// Pins sit on non-default points only, sorted and unique (see plan third-pass rulings); a hand-edited file is brought to that shape.
const normaliseEntry = (
  e: PolicyFile['assignments'][number],
): PolicyFile['assignments'][number] => ({
  point: e.point,
  assignment: withPinned(
    e.assignment,
    e.point.kind === 'default' ? [] : (e.assignment.pinned ?? []),
  ),
});

export function parsePolicyFile(
  text: string,
): Parsed<PolicyFile> | { ok: false; reason: 'corrupt'; duplicateProfileId: string } {
  const parsed = parseVersioned(text, 'conduit-mcp/policy.json', isFile);
  if (!parsed.ok) return parsed;
  const { profiles, assignments, ...rest } = parsed.file;
  const seen = new Set<string>();
  for (const profile of profiles) {
    if (seen.has(profile.id)) {
      return {
        ok: false,
        reason: 'corrupt',
        duplicateProfileId: Array.from(profile.id)
          .filter((char) => !/\p{C}/u.test(char))
          .slice(0, 64)
          .join(''),
      };
    }
    seen.add(profile.id);
  }
  return {
    ok: true,
    file: {
      ...rest,
      sessionDenials: parsed.file.version === 3 ? parsed.file.sessionDenials : [],
      assignments: assignments.map(normaliseEntry),
      profiles: profiles.map(completeProfile),
    },
  };
}

export function parsePolicyBackup(
  text: string,
):
  | { kind: 'policy'; file: PolicyFile }
  | { kind: 'recovery-unavailable' }
  | { kind: 'bad'; reason: 'corrupt' | 'newer' } {
  try {
    const raw: unknown = JSON.parse(text);
    if (
      isObj(raw) &&
      raw.version === 3 &&
      raw.kind === 'recovery-unavailable' &&
      Object.keys(raw).length === 2
    )
      return { kind: 'recovery-unavailable' };
  } catch {
    /* parsed below */
  }
  const result = parsePolicyFile(text);
  return result.ok ? { kind: 'policy', file: result.file } : { kind: 'bad', reason: result.reason };
}

export function serializePolicyFile(f: PolicyFile): string {
  return toText({ ...f, version: f.version === 3 ? 3 : 2 });
}

export function parseGrantsFile(text: string): Parsed<GrantsFile> {
  return parseVersioned(text, 'conduit-mcp/grants.json', isGrantsFile);
}

export function serializeGrantsFile(f: GrantsFile): string {
  return toText(f);
}

export function validatePolicyAssignment(
  point: unknown,
  assignment: unknown,
): PolicyFile['assignments'][number] | null {
  const entry = { point, assignment };
  if (!isAssignmentEntry(entry)) return null;
  if (entry.assignment.exceptions.length > REMOTE_POLICY_EXCEPTIONS_MAX) return null;
  for (const exception of entry.assignment.exceptions) {
    const scope = exception.scope;
    if (
      (scope.kind === 'path' || scope.kind === 'folder') &&
      scope.path.length > REMOTE_POLICY_PATH_MAX
    )
      return null;
  }
  try {
    JSON.stringify({ point, assignment });
    return structuredClone(normaliseEntry(entry));
  } catch {
    return null;
  }
}

export function validatePolicyProfile(raw: unknown): Profile | null {
  if (
    !isProfile(raw) ||
    !raw.id.startsWith('p-') ||
    raw.id.length < 3 ||
    raw.builtIn ||
    !printableName(raw.name, REMOTE_POLICY_NAME_MAX) ||
    !TOOL_NAMES.every((tool) => isToolRule(raw.rules[tool]))
  )
    return null;
  try {
    JSON.stringify(raw);
    return structuredClone(completeProfile(raw));
  } catch {
    return null;
  }
}
