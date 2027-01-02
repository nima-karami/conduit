import { userEvent, waitFor, within } from 'storybook/test';
import { stagedChanges } from '../../../packages/client/permissions/staged-changes';
import type { ActivityEntry } from '../../../packages/workspace/conduit-mcp/activity-log';
import { activityMatches } from '../../../packages/workspace/conduit-mcp/activity-query';
import {
  BUILT_IN_PROFILES,
  WORKER_PROFILE,
} from '../../../packages/workspace/conduit-mcp/policy-profiles';
import type { Grant } from '../../../packages/workspace/conduit-mcp/policy-types';
import type { McpUiState } from '../../../packages/workspace/conduit-mcp/ui-types';
import type { LibraryUiState } from '../../../packages/workspace/contracts/library';
import type { ConfigOp, ConfigReply } from '../../../packages/workspace/contracts/machine-config';
import type { HostToWebview } from '../../../packages/workspace/protocol';
import type { Session } from '../../../packages/workspace/types';
import type { StoryHostSpec } from '../host/story-host';
import { agentSetupStatus } from './agents';
import { connected, demoActiveSessionId, demoSessions, stateMessage } from './base';
import { DOWNLOADED, workMcpState } from './screens-work';

const at = '2026-01-15T09:58:00Z';
const catalogueRole = {
  ...WORKER_PROFILE,
  id: 'p-catalogue',
  name: 'Reviewer',
  builtIn: false,
} as const;

const paymentId = 'auth-checks';
const buildBenchId = 'bench';
export const selectedSessionName = 'Payment tests';
const permissionSessions = demoSessions.slice(0, 2).map((session, index) => ({
  ...session,
  name: index === 0 ? 'Checkout refactor' : selectedSessionName,
}));

function sampleTime(hour: number, minute: number, yesterday = false) {
  const date = new Date();
  if (yesterday) date.setDate(date.getDate() - 1);
  date.setHours(hour, minute, 0, 0);
  return date.toISOString();
}

export const catalogueGrant: Grant & { expiring: boolean } = {
  id: 'payment-input',
  expiring: false,
  useCount: 3,
  who: { kind: 'session', sessionId: paymentId },
  tool: 'send_input',
  on: { kind: 'session', sessionId: paymentId },
  for: '1h',
  anchorSessionId: null,
  createdAt: at,
  expiresAt: sampleTime(14, 5),
  lastUsedAt: null,
  state: 'active',
  endedAt: null,
  requestId: null,
};
export const permissionGrants: (Grant & { expiring: boolean })[] = [
  catalogueGrant,
  {
    ...catalogueGrant,
    id: 'checkout-close',
    who: { kind: 'session', sessionId: demoActiveSessionId },
    tool: 'close_session',
    on: { kind: 'anywhere' },
    for: 'until-revoked',
    expiresAt: null,
    useCount: 1,
  },
  {
    ...catalogueGrant,
    id: 'payment-file',
    tool: 'open_file',
    state: 'suspended',
    on: { kind: 'folder', path: '~/work/shop/tests' },
    expiresAt: null,
    for: 'session-end',
    useCount: 0,
  },
  {
    ...catalogueGrant,
    id: 'checkout-review',
    who: { kind: 'session', sessionId: demoActiveSessionId },
    tool: 'open_review',
    state: 'expired',
    on: { kind: 'space', projectId: 'compass' },
    expiresAt: sampleTime(11, 20),
    useCount: 2,
  },
];

const decisions = [
  ['open_file', 13, 2, 'allow', 'Role', '~/work/shop/cart.ts'],
  ['close_session', 12, 58, 'deny', 'You', 'Checkout refactor'],
  ['close_session', 12, 44, 'ask', 'Role', 'Release check'],
  ['send_input', 12, 40, 'deny', 'You', 'Release check'],
  ['send_message', 11, 31, 'allow', 'Role', 'Payment tests'],
  ['open_diff', 11, 20, 'allow', 'Grant', 'shop'],
] as const;
export const permissionActivity: ActivityEntry[] = decisions.map(
  ([action, hour, minute, decision, decidedBy, target], index) => {
    const id = index === 0 || index === 5 ? demoActiveSessionId : paymentId;
    const timestamp = sampleTime(hour, minute, index === 5);
    const result: ActivityEntry = {
      v: 1,
      id: `permissions-activity-${index}`,
      at: timestamp,
      lane: index === 5 ? 'observed' : 'conduit',
      principal: { handle: index === 0 ? 'claude-1' : 'codex-1', sessionId: id, machineId: null },
      cli: id === paymentId ? 'codex' : 'claude',
      action,
      target,
      summary: null,
      decision,
      decidedBy,
      outcome: decision === 'deny' ? 'denied' : 'ok',
      durationMs: index === 1 ? 18_000 : 24,
      requestId: null,
      count: null,
    };
    if (index === 1)
      result.trace = {
        v: 1,
        decidedAt: timestamp,
        facts: {
          v: 1,
          principal: {
            kind: 'session',
            sessionId: paymentId,
            launchedCli: 'codex',
            generation: 1,
            projectId: 'compass',
          },
          tool: 'close_session',
          targets: [
            { sessionId: demoActiveSessionId, path: null, folder: null, projectId: 'compass' },
          ],
          masterOn: true,
          toYou: false,
          forceAsk: false,
        },
        decision: 'deny',
        reason: { by: 'deny', point: { kind: 'session', sessionId: paymentId } },
        rule: { reach: 'window', when: 'viewing', move: null },
        forcedAsk: false,
        assignment: {
          point: { kind: 'session', sessionId: paymentId },
          profileId: 'worker',
          profileName: 'Worker',
        },
        runtime: { outcome: 'not-reached', code: null },
        stages: ['explicit-deny'],
        withoutWinner: {
          decision: 'ask',
          reason: { by: 'profile', point: { kind: 'default' }, profileId: 'worker' },
        },
        winnerDigest: '1'.repeat(64),
      };
    return result;
  },
);

const defaultPoint = { kind: 'default' } as const;
const checkoutPoint = { kind: 'session', sessionId: demoActiveSessionId } as const;
const paymentPoint = { kind: 'session', sessionId: paymentId } as const;
export const settingsPolicy: McpUiState['policy'] = {
  ...workMcpState.policy,
  editToken: 'catalogue-revision',
  batchEdits: true,
  profiles: [...BUILT_IN_PROFILES, catalogueRole],
  sessions: {
    [demoActiveSessionId]: {
      profileId: 'worker',
      sourcePoint: { kind: 'default' },
      inheritedPoint: { kind: 'default' },
      inheritedProfileId: 'worker',
      launchedCli: 'claude',
      profileName: 'Worker',
      exceptions: 0,
      source: 'default',
      label: 'Fix login redirect',
    },
  },
};

export const permissionPolicy: McpUiState['policy'] = {
  ...workMcpState.policy,
  editToken: 'catalogue-revision',
  batchEdits: true,
  profiles: [...BUILT_IN_PROFILES, catalogueRole],
  assignments: [
    {
      point: checkoutPoint,
      assignment: { profileId: 'lead', exceptions: [], onScreenOnly: false },
    },
    {
      point: paymentPoint,
      assignment: {
        profileId: 'worker',
        onScreenOnly: false,
        exceptions: [
          { tool: 'open_session', scope: { kind: 'anywhere' }, rule: { decision: 'deny' } },
          {
            tool: 'open_file',
            scope: { kind: 'folder', path: '~/work/shop' },
            rule: { decision: 'allow' },
          },
        ],
      },
    },
    {
      point: { kind: 'peer', machineId: buildBenchId },
      assignment: { profileId: 'worker', exceptions: [], onScreenOnly: false },
    },
  ],
  sessions: {
    [demoActiveSessionId]: {
      profileId: 'lead',
      sourcePoint: checkoutPoint,
      inheritedPoint: defaultPoint,
      inheritedProfileId: 'worker',
      launchedCli: 'claude',
      profileName: 'Lead',
      exceptions: 0,
      source: 'session',
      label: 'Checkout refactor',
    },
    [paymentId]: {
      profileId: 'worker',
      sourcePoint: paymentPoint,
      inheritedPoint: defaultPoint,
      inheritedProfileId: 'worker',
      launchedCli: 'codex',
      profileName: 'Worker',
      exceptions: 2,
      source: 'session',
      label: selectedSessionName,
    },
  },
  grants: permissionGrants,
};

export const emptyLibrary: LibraryUiState = {
  config: { rev: 1, collections: [], roleCollections: {} },
  sources: {},
};

export const catalogueLibrary: LibraryUiState = {
  config: {
    rev: 2,
    collections: [
      {
        id: 'c-12000000',
        name: 'Catalogue',
        sources: [
          {
            id: 's-12000000',
            name: 'Notes',
            kind: 'folder',
            path: '/demo/catalogue/notes',
            exclude: [],
          },
        ],
      },
    ],
    roleCollections: { worker: ['c-12000000'] },
  },
  sources: { 's-12000000': { state: 'ok', files: 1, capped: false } },
};

export const permissionLibrary: LibraryUiState = {
  config: {
    ...catalogueLibrary.config,
    collections: [
      { ...catalogueLibrary.config.collections[0], name: 'Release notes' },
      { id: 'c-writing', name: 'Writing', sources: [] },
      { id: 'c-shop', name: 'Shop conventions', sources: [] },
    ],
    roleCollections: {
      worker: ['c-12000000', 'c-writing'],
      lead: ['c-12000000', 'c-shop'],
      'p-catalogue': ['c-writing'],
    },
  },
  sources: catalogueLibrary.sources,
};

export function settingsHost({
  offline = false,
  noSessions = false,
  sessions,
  native,
  policy = settingsPolicy,
  activity = [],
  messages = [],
  bridge = {},
  version,
  on,
}: {
  offline?: boolean;
  noSessions?: boolean;
  sessions?: Session[];
  native?: McpUiState['native'];
  policy?: McpUiState['policy'];
  activity?: ActivityEntry[];
  messages?: HostToWebview[];
  bridge?: StoryHostSpec['bridge'];
  /** The installed version, where a state depends on it. */
  version?: string;
  on?: StoryHostSpec['on'];
} = {}): StoryHostSpec {
  return {
    messages,
    bridge,
    on: {
      ready(_, emit) {
        const base = stateMessage();
        emit({
          ...base,
          sessions: noSessions ? [] : (sessions ?? base.sessions),
          about: version ? { ...base.about, version } : base.about,
        });
        emit(offline ? { type: 'server:state', state: { state: 'reconnecting' } } : connected());
        emit({
          type: 'mcp:state',
          state: { ...workMcpState, policy, native: native ?? workMcpState.native },
        });
      },
      'mcp:preview'({ requestId, expectedToken }, emit) {
        if (!native) return;
        emit({
          type: 'mcp:previewResult',
          requestId,
          result: {
            ok: true,
            editToken: expectedToken,
            runtime: 'unevaluated',
            decision: {
              decision: 'ask',
              reason: { by: 'profile', point: defaultPoint, profileId: 'worker' },
              rule: { when: 'viewing', reach: 'opened', move: null },
              grantId: null,
              grantIds: [],
              overrideId: null,
              overrideIds: [],
              deniedTarget: null,
              forcedAsk: false,
            },
          },
        });
      },
      'menu:state'() {
        // The macOS menu consumes this notification without replying.
      },
      'mcp:activity:get'({ requestId, query }, emit) {
        emit({
          type: 'mcp:activity',
          requestId,
          page: {
            rows: activity.filter((row) => activityMatches(row, query)),
            next: null,
            writable: true,
            error: null,
          },
        });
      },
      ...on,
    },
  };
}

/** Settings is in the account menu, which is there signed in or not. */
async function openFromAccount(page: HTMLElement) {
  const account = await waitFor(() => {
    const button = page.querySelector<HTMLButtonElement>('button.account');
    if (!button) throw new Error('The account button has not appeared');
    return button;
  }, DOWNLOADED);
  await userEvent.click(account);
  await userEvent.click(await within(page).findByRole('menuitem', { name: /^Settings/ }));
}

export function openSettings(name: string | RegExp, permissionsTab?: string) {
  return async (page: HTMLElement) => {
    const ui = within(page);
    await openFromAccount(page);
    const settings = within(await ui.findByRole('region', { name: 'Settings' }, DOWNLOADED));
    await userEvent.click(await settings.findByRole('button', { name }, DOWNLOADED));
    if (permissionsTab)
      await userEvent.click(await settings.findByRole('tab', { name: permissionsTab }));
  };
}

export async function chooseSettingsMachine(page: HTMLElement) {
  const ui = within(page);
  const back = ui.queryByRole('button', { name: 'All settings' });
  if (back) await userEvent.click(back);
  await userEvent.click(await ui.findByRole('button', { name: 'Settings machine' }, DOWNLOADED));
  await userEvent.click(await ui.findByRole('menuitem', { name: /Build bench/ }));
}

export const libraryBridge = (library: LibraryUiState): StoryHostSpec['bridge'] => ({
  library: {
    async get() {
      return library;
    },
    async preview(_collectionId, _sourceId, rel) {
      return {
        ok: true,
        value:
          rel === ''
            ? [{ rel: 'Checklists', kind: 'folder' }]
            : [{ rel: 'Checklists/review.md', kind: 'doc' }],
      };
    },
    async save() {
      throw new Error('Unexpected library save');
    },
    async checkSource() {
      throw new Error('Unexpected library source check');
    },
  },
});

const mcpSettingsBridge = (
  policy: McpUiState['policy'],
): NonNullable<StoryHostSpec['bridge']> & {
  config(op: ConfigOp): Promise<ConfigReply>;
} => ({
  async config(asked) {
    const { op } = asked;
    if (op === 'policy.get') {
      return {
        ok: true,
        result: { op: 'policy', rev: 'catalogue-revision', policy },
      };
    }
    if (op === 'policy.batch.review' || op === 'policy.batch.save') {
      const before = policy;
      let staged = stagedChanges.empty();
      for (const edit of asked.edits)
        staged = stagedChanges.stage(staged, null, before, edit).state;
      const after = stagedChanges.preview(staged, null, before);
      if (op === 'policy.batch.save')
        return {
          ok: true,
          result: { op: 'policy', rev: 'applied', policy: { ...after, editToken: 'applied' } },
        };
      return {
        ok: true,
        result: {
          op: 'policyBatchReview',
          requestId: asked.requestId,
          editToken: before.editToken,
          digest: 'story-review',
          consequences: [],
          accessLosses: [],
          nativeChanges: [],
          before,
          after,
          comparison: {
            ok: true,
            since: at,
            editToken: before.editToken,
            changed: 1,
            sampled: 4,
            skipped: { aggregate: 0, legacy: 0, incomplete: 0, remote: 0 },
            truncated: false,
          },
        },
      };
    }
    if (op === 'launchers.get')
      return {
        ok: true,
        result: {
          op: 'launchers',
          rev: 'demo-launchers',
          launchers: [{ id: 'cli:claude', kind: 'cli', uses: 0 }],
          agents: [{ id: 'cli:claude', label: 'Claude Code' }],
        },
      };
    if (op === 'file.get')
      return { ok: true, result: { op: 'file', file: asked.file, rev: 'demo-file', text: '[]' } };
    if (op === 'sessionRules.get')
      return {
        ok: true,
        result: {
          op: 'sessionRules',
          rev: 'demo-rules',
          rows: [],
          spaces: [],
          controllers:
            policy === permissionPolicy ? [{ machineId: buildBenchId, name: 'Build bench' }] : [],
        },
      };
    if (op !== 'setup.get') throw new Error(`Unexpected config request ${op}`);
    return { ok: true, result: { op: 'setup', rev: 'demo-setup', status: agentSetupStatus } };
  },
  mcpInstall: {
    async status() {
      return { clis: [] };
    },
  },
});

export const mcpBridge = mcpSettingsBridge(settingsPolicy);
export const permissionBridge = mcpSettingsBridge(permissionPolicy);

/** What the machine Build bench answers when its settings are read. */
export function benchConfig({ op }: ConfigOp): ConfigReply {
  if (op === 'launchers.get')
    return {
      ok: true,
      result: {
        op: 'launchers',
        rev: 'bench-launchers',
        launchers: [],
        agents: [{ id: 'claude', label: 'Claude Code' }],
      },
    };
  if (op !== 'settings.get') throw new Error(`Unexpected config request ${op}`);
  return {
    ok: true,
    result: {
      op: 'settings',
      rev: 'bench-settings',
      values: {
        conduitMcp: true,
        autoResume: 'ask',
        autoRelaunchStale: true,
        restoreSessions: true,
        scrollbackPersistence: false,
        trackCwd: true,
        defaultAgentId: 'claude',
      },
    },
  };
}

export function permissionSettingsHost(options: Parameters<typeof settingsHost>[0] = {}) {
  return settingsHost({
    sessions: permissionSessions,
    policy: permissionPolicy,
    native: {
      [paymentId]: {
        atLaunch: null,
        next: { status: 'available', intent: { family: 'codex', optedIn: false, requested: null } },
      },
    },
    ...options,
  });
}
