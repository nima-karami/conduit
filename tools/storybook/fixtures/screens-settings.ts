import { userEvent, waitFor, within } from 'storybook/test';
import type { ActivityEntry } from '../../../packages/workspace/conduit-mcp/activity-log';
import {
  BUILT_IN_PROFILES,
  WORKER_PROFILE,
} from '../../../packages/workspace/conduit-mcp/policy-profiles';
import type { Grant } from '../../../packages/workspace/conduit-mcp/policy-types';
import type { McpUiState } from '../../../packages/workspace/conduit-mcp/ui-types';
import type { LibraryUiState } from '../../../packages/workspace/contracts/library';
import type { ConfigOp, ConfigReply } from '../../../packages/workspace/contracts/machine-config';
import type { HostToWebview } from '../../../packages/workspace/protocol';
import type { StoryHostSpec } from '../host/story-host';
import { agentSetupStatus } from './agents';
import { connected, demoActiveSessionId, stateMessage } from './base';
import { DOWNLOADED, workMcpState } from './screens-work';

const at = '2026-01-15T09:58:00Z';
const catalogueRole = {
  ...WORKER_PROFILE,
  id: 'p-catalogue',
  name: 'Catalogue reviewer',
  builtIn: false,
} as const;

export const catalogueGrant: Grant & { expiring: boolean } = {
  id: 'catalogue-read',
  expiring: false,
  who: { kind: 'session', sessionId: demoActiveSessionId },
  tool: 'list_sessions',
  on: { kind: 'space', projectId: 'compass' },
  for: 'until-revoked',
  anchorSessionId: null,
  createdAt: at,
  expiresAt: null,
  lastUsedAt: null,
  state: 'active',
  endedAt: null,
  requestId: null,
};

export const catalogueActivity: ActivityEntry = {
  v: 1,
  id: 'catalogue-review',
  at,
  lane: 'conduit',
  principal: { handle: 'claude-1', sessionId: demoActiveSessionId, machineId: null },
  cli: 'claude',
  action: 'list_sessions',
  target: 'Compass',
  summary: 'Listed sessions in Compass',
  decision: 'allow',
  decidedBy: 'Worker',
  outcome: 'ok',
  durationMs: 24,
  requestId: null,
  count: 4,
};

export const settingsPolicy: McpUiState['policy'] = {
  ...workMcpState.policy,
  editToken: 'catalogue-revision',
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

export function settingsHost({
  offline = false,
  noSessions = false,
  policy = settingsPolicy,
  activity = [],
  messages = [],
  bridge = {},
  version,
  on,
}: {
  offline?: boolean;
  noSessions?: boolean;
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
          sessions: noSessions ? [] : base.sessions,
          about: version ? { ...base.about, version } : base.about,
        });
        emit(offline ? { type: 'server:state', state: { state: 'reconnecting' } } : connected());
        emit({ type: 'mcp:state', state: { ...workMcpState, policy } });
      },
      'mcp:activity:get'({ requestId }, emit) {
        emit({
          type: 'mcp:activity',
          requestId,
          page: { rows: activity, next: null, writable: true, error: null },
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

export function openSettings(name: string, permissionsTab?: string) {
  return async (page: HTMLElement) => {
    const ui = within(page);
    await openFromAccount(page);
    const settings = within(await ui.findByRole('region', { name: 'Settings' }, DOWNLOADED));
    await userEvent.click(await settings.findByRole('button', { name }));
    if (permissionsTab)
      await userEvent.click(await settings.findByRole('tab', { name: permissionsTab }));
  };
}

export async function chooseSettingsMachine(page: HTMLElement) {
  const ui = within(page);
  await userEvent.click(await ui.findByRole('button', { name: 'Settings machine' }));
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

export const mcpBridge: StoryHostSpec['bridge'] = {
  async config(asked) {
    const { op } = asked;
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
        result: { op: 'sessionRules', rev: 'demo-rules', rows: [], spaces: [], controllers: [] },
      };
    if (op !== 'setup.get') throw new Error(`Unexpected config request ${op}`);
    return { ok: true, result: { op: 'setup', rev: 'demo-setup', status: agentSetupStatus } };
  },
  mcpInstall: {
    async status() {
      return { clis: [] };
    },
    async act() {
      throw new Error('Unexpected MCP install action');
    },
  },
};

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
        autoRelaunchStale: false,
        restoreSessions: true,
        scrollbackPersistence: false,
        trackCwd: true,
        networkSelfName: 'Build bench',
        defaultAgentId: 'claude',
      },
    },
  };
}

export const selectedSessionName = 'Fix login redirect';
