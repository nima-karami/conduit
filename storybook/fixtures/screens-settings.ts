import { userEvent, within } from 'storybook/test';
import type { ActivityEntry } from '../../src/conduit-mcp/activity-log';
import { BUILT_IN_PROFILES, WORKER_PROFILE } from '../../src/conduit-mcp/policy-profiles';
import type { Grant } from '../../src/conduit-mcp/policy-types';
import type { McpUiState } from '../../src/conduit-mcp/ui-types';
import type { LibraryUiState } from '../../src/contracts/library';
import type { HostToWebview } from '../../src/protocol';
import type { StoryHostSpec } from '../host/story-host';
import { connected, demoActiveSessionId, stateMessage } from './base';
import { demoNetwork } from './screens-side';
import { workMcpState } from './screens-work';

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
  network = demoNetwork,
  policy = settingsPolicy,
  activity = [],
  messages = [],
  bridge = {},
  on,
}: {
  offline?: boolean;
  noSessions?: boolean;
  network?: typeof demoNetwork;
  policy?: McpUiState['policy'];
  activity?: ActivityEntry[];
  messages?: HostToWebview[];
  bridge?: StoryHostSpec['bridge'];
  on?: StoryHostSpec['on'];
} = {}): StoryHostSpec {
  return {
    messages,
    bridge,
    on: {
      ready(_, emit) {
        const base = stateMessage();
        emit({ ...base, sessions: noSessions ? [] : base.sessions });
        emit(offline ? { type: 'server:state', state: { state: 'reconnecting' } } : connected());
        emit({ type: 'mcp:state', state: { ...workMcpState, policy } });
      },
      'network:get'(_, emit) {
        emit({ type: 'network:state', state: network });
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

export function openSettings(tab: string, mcpTab?: string) {
  return async (page: HTMLElement) => {
    const ui = within(page);
    await userEvent.click(await ui.findByRole('button', { name: /^Settings$/ }));
    const settings = within(await ui.findByRole('region', { name: 'Settings' }));
    await userEvent.click(await settings.findByRole('button', { name: tab }));
    if (mcpTab) await userEvent.click(await settings.findByRole('tab', { name: mcpTab }));
  };
}

export async function chooseSettingsMachine(page: HTMLElement) {
  const ui = within(page);
  await userEvent.click(await ui.findByRole('combobox', { name: 'Settings machine' }));
  await userEvent.click(await ui.findByRole('option', { name: /Build bench/ }));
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

export const skillsBridge: StoryHostSpec['bridge'] = {
  skills: {
    async list() {
      return [
        {
          id: 'catalogue-review',
          name: 'Catalogue review',
          description: 'Check catalogue entries before publishing.',
          version: '1.0.0',
          project: { status: 'not-installed', installedVersion: null },
          global: { status: 'installed', installedVersion: '1.0.0' },
        },
      ];
    },
    async install() {
      throw new Error('Unexpected skill install');
    },
  },
};

export const mcpBridge: StoryHostSpec['bridge'] = {
  mcpInstall: {
    async status() {
      return { clis: [] };
    },
    async act() {
      throw new Error('Unexpected MCP install action');
    },
  },
};

export const remoteSettingsHost = settingsHost({
  on: {
    'remote:config'({ requestId, op }, emit) {
      if (op.op === 'launchers.get') {
        emit({
          type: 'remote:configResult',
          requestId,
          result: {
            ok: true,
            result: {
              op: 'launchers',
              rev: 'bench-launchers',
              launchers: [],
              agents: [{ id: 'claude', label: 'Claude Code' }],
            },
          },
        });
        return;
      }
      if (op.op !== 'settings.get') throw new Error(`Unexpected config request ${op.op}`);
      emit({
        type: 'remote:configResult',
        requestId,
        result: {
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
        },
      });
    },
  },
});

export const selectedSessionName = 'Fix login redirect';
