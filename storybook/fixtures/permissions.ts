import type { ActivityEntry } from '../../src/conduit-mcp/activity-log';
import type { ActivityPage } from '../../src/conduit-mcp/activity-query';
import { BUILT_IN_PROFILES, WORKER_PROFILE } from '../../src/conduit-mcp/policy-profiles';
import type { Assignment, PolicyUiState, Profile } from '../../src/conduit-mcp/policy-types';
import type { OwnerPermissionView } from '../../src/conduit-mcp/request-types';
import type { McpUiState, RemotePolicyUi } from '../../src/conduit-mcp/ui-types';
import type { NativeLaunchIntent, NativeSessionUi } from '../../src/contracts/native-launch';
import type { RemoteGrantView } from '../../src/contracts/remote-policy';
import type { HostToWebview } from '../../src/protocol';
import type { StoryHostSpec } from '../host/story-host';
import { demoActiveSessionId, demoHome, demoProjects } from './base';
import { workMcpState } from './screens-work';
import { workshop } from './settings-machines';

export const permissionTime = '2026-01-15T09:57:00.000Z';

export const catalogueProfile: Profile = {
  ...WORKER_PROFILE,
  id: 'p-catalogue-review',
  name: 'Catalogue reviewer',
  builtIn: false,
  nativeModes: { claude: 'plan', codex: 'read-only' },
};

export const workerAssignment: Assignment = {
  profileId: 'worker',
  onScreenOnly: false,
  exceptions: [],
};

export const catalogueAssignment: Assignment = {
  profileId: catalogueProfile.id,
  onScreenOnly: true,
  exceptions: [
    {
      tool: 'open_file',
      scope: { kind: 'folder', path: `${demoHome}/catalogue` },
      rule: { decision: 'allow' },
    },
    {
      tool: 'close_session',
      scope: { kind: 'space', projectId: demoProjects[0].id },
      rule: { decision: 'deny' },
    },
  ],
};

export const catalogueGrant: PolicyUiState['grants'][number] = {
  id: 'catalogue-grant',
  who: { kind: 'session', sessionId: demoActiveSessionId },
  tool: 'open_file',
  on: { kind: 'folder', path: `${demoHome}/catalogue` },
  for: '1h',
  anchorSessionId: null,
  createdAt: permissionTime,
  expiresAt: '2026-01-15T10:57:00.000Z',
  lastUsedAt: permissionTime,
  state: 'active',
  endedAt: null,
  requestId: 'catalogue-permission',
  expiring: true,
};

export const remoteGrant: RemoteGrantView = { ...catalogueGrant, who: 'Catalogue reviewer' };

const sessionPoint = { kind: 'session', sessionId: demoActiveSessionId } as const;
const defaultPoint = { kind: 'default' } as const;
export const cataloguePolicy: McpUiState['policy'] = {
  ...workMcpState.policy,
  editToken: 'orchard-policy-1',
  profiles: [...BUILT_IN_PROFILES, catalogueProfile],
  assignments: [
    { point: defaultPoint, assignment: workerAssignment },
    { point: sessionPoint, assignment: catalogueAssignment },
  ],
  sessions: {
    [demoActiveSessionId]: {
      profileId: catalogueProfile.id,
      profileName: catalogueProfile.name,
      sourcePoint: sessionPoint,
      source: 'session',
      inheritedPoint: defaultPoint,
      inheritedProfileId: 'worker',
      launchedCli: 'codex',
      exceptions: catalogueAssignment.exceptions.length,
      label: 'Catalogue review',
    },
  },
  grants: [catalogueGrant],
};

export const workshopPolicy: RemotePolicyUi = {
  machineId: workshop.machineId,
  name: workshop.name,
  link: 'up',
  rev: 7,
  status: 'applied',
  nativeSupport: true,
  nativeReviewRequired: false,
  refusal: null,
  policy: { ...cataloguePolicy, sessions: {}, grants: [] },
  conflict: null,
  grants: [remoteGrant],
};

export const codexReadOnly: NativeLaunchIntent = {
  family: 'codex',
  optedIn: true,
  requested: { sandbox: 'read-only', approval: 'on-request' },
};
export const codexWorkspace: NativeLaunchIntent = {
  family: 'codex',
  optedIn: true,
  requested: { sandbox: 'workspace-write', approval: 'on-request' },
};
export const catalogueNative: NativeSessionUi = {
  atLaunch: { intent: codexReadOnly, preparedAt: Date.parse(permissionTime) },
  next: { status: 'available', intent: codexWorkspace },
};

export const activityRow: ActivityEntry = {
  v: 1,
  id: 'catalogue-activity',
  at: permissionTime,
  lane: 'conduit',
  principal: { handle: 'catalogue-review', sessionId: demoActiveSessionId, machineId: null },
  cli: 'codex',
  action: 'open_file',
  target: `${demoHome}/catalogue/harvest.md`,
  summary: 'Open the harvest catalogue',
  decision: 'deny',
  decidedBy: 'Catalogue reviewer',
  outcome: 'denied',
  durationMs: 12,
  requestId: null,
  count: null,
};

export const remoteActivity: ActivityEntry = {
  ...activityRow,
  id: 'orchard-remote-activity',
  principal: { ...activityRow.principal, machineId: workshop.machineId, sessionId: null },
  decision: 'allow',
  outcome: 'ok',
  summary: 'Open the expected harvest on the workshop',
};

export const blankActivity: ActivityPage = { rows: [], next: null, writable: true, error: null };
export const catalogueActivity: ActivityPage = {
  ...blankActivity,
  rows: [activityRow, remoteActivity],
};

export const cataloguePermission: OwnerPermissionView = {
  id: 'catalogue-permission',
  sessionId: demoActiveSessionId,
  requester: 'Catalogue review',
  space: demoProjects[0].name,
  lead: null,
  machine: 'Orchard desk',
  title: 'Open the harvest catalogue',
  tool: 'open_file',
  why: 'The reviewer needs the harvest catalogue to check the quantities.',
  state: 'open',
  createdAt: permissionTime,
  expiresAt: '2026-01-15T10:17:00.000Z',
  endedAt: null,
  withdrawReason: null,
  grantable: true,
  answerable: true,
  choices: [
    { who: 'session', on: 'target', for: 'session-end' },
    { who: 'session', on: 'folder', for: '1h' },
  ],
};

export const catalogueAsk: Extract<HostToWebview, { type: 'mcp:ask' }> = {
  type: 'mcp:ask',
  askId: cataloguePermission.id,
  callerSessionId: demoActiveSessionId,
  callerHandle: 'codex-21',
  tool: 'open_file',
  summary: { tool: 'open_file', path: `${demoHome}/catalogue/harvest.md`, line: 17 },
  args: { path: `${demoHome}/catalogue/harvest.md`, line: 17 },
  source: 'session',
  grantable: true,
};

export function permissionHost(
  policy = cataloguePolicy,
  patch: Partial<McpUiState> = {},
): StoryHostSpec {
  return { messages: [{ type: 'mcp:state', state: { ...workMcpState, policy, ...patch } }] };
}

export const sessionDetailsHost: StoryHostSpec = {
  ...permissionHost(cataloguePolicy, { native: { [demoActiveSessionId]: catalogueNative } }),
  on: {
    'mcp:activity:get': ({ requestId }, emit) => {
      emit({
        type: 'mcp:activity',
        requestId,
        page: { ...catalogueActivity, rows: [activityRow] },
      });
    },
  },
};
