import type { HostToWebview, RepoDTO } from '../../../packages/workspace/protocol';
import type { AgentDefinition, Project, Session } from '../../../packages/workspace/types';
import { storySettings } from '../host/story-host';

export type StateMessage = Extract<HostToWebview, { type: 'state' }>;
const now = Date.parse('2026-01-15T10:00:00Z');

export const demoHome = '/demo/compass';
const releaseHome = '/demo/launch';
const sandboxHome = '/demo/sandbox';
export const demoActiveSessionId = 'login-redirect';

export const demoAgents: AgentDefinition[] = [
  {
    id: 'claude',
    label: 'Claude Code',
    command: 'claude',
    args: [],
    icon: 'terminal',
    color: 'terminal.ansiMagenta',
    cwdStrategy: 'workspaceFolder',
  },
  {
    id: 'codex',
    label: 'Codex',
    command: 'codex',
    args: [],
    icon: 'terminal',
    color: 'terminal.ansiCyan',
    cwdStrategy: 'workspaceFolder',
  },
  {
    id: 'gemini',
    label: 'Gemini CLI',
    command: 'gemini',
    args: [],
    icon: 'terminal',
    color: 'terminal.ansiBlue',
    cwdStrategy: 'workspaceFolder',
  },
];
export const demoProjects: Project[] = [
  { id: 'compass', name: 'Compass', order: 0 },
  { id: 'launch', name: 'Launch', order: 1 },
];

export const demoSessions: Session[] = [
  {
    id: demoActiveSessionId,
    name: 'Fix login redirect',
    agentId: 'claude',
    home: demoHome,
    roots: [],
    projectId: 'compass',
    status: 'running',
    createdAt: now - 5 * 60_000,
    lastActiveAt: now - 12_000,
    busy: true,
    statusText: { text: 'Tracing the redirect after sign-in' },
  },
  {
    id: 'auth-checks',
    name: 'Check auth regressions',
    agentId: 'codex',
    home: demoHome,
    roots: [],
    projectId: 'compass',
    status: 'running',
    createdAt: now - 7 * 60_000,
    lastActiveAt: now - 38_000,
    openedBy: { handle: 'claude-1', sessionId: demoActiveSessionId },
    statusText: { text: 'Ready for the redirect patch' },
  },
  {
    id: 'filter-design',
    name: 'Confirm search filters',
    agentId: 'gemini',
    home: demoHome,
    roots: [],
    projectId: 'compass',
    status: 'running',
    createdAt: now - 12 * 60_000,
    lastActiveAt: now - 2 * 60_000,
    attentionReason: 'blocked',
    blockedStatusText: { text: 'Which filters should remain visible on mobile?' },
  },
  {
    id: 'release-notes',
    name: 'Release notes',
    agentId: 'codex',
    home: releaseHome,
    roots: [],
    projectId: 'launch',
    status: 'running',
    createdAt: now - 30 * 60_000,
    lastActiveAt: now - 4 * 60_000,
    completions: 1,
    finishedMessage: { text: 'Drafted notes for the next release' },
  },
  {
    id: 'sandbox',
    name: 'Try the new search index',
    agentId: 'gemini',
    home: sandboxHome,
    roots: [],
    status: 'running',
    createdAt: now - 20 * 60_000,
    lastActiveAt: now - 9 * 60_000,
  },
  {
    id: 'prune-previews',
    name: 'Prune old previews',
    agentId: 'claude',
    home: releaseHome,
    roots: [],
    projectId: 'launch',
    status: 'exited',
    createdAt: now - 60 * 60_000,
    lastActiveAt: now - 23 * 60_000,
  },
];

export const demoRepos: RepoDTO[] = [
  { path: demoHome, name: 'Compass', lastAgentId: 'claude', lastOpened: now },
  { path: releaseHome, name: 'Launch', lastAgentId: 'codex', lastOpened: now - 4 * 60_000 },
];

export function stateMessage(patch?: Partial<StateMessage>): StateMessage {
  return {
    type: 'state',
    agents: demoAgents,
    sessions: demoSessions,
    sessionsLoaded: true,
    projects: demoProjects,
    repos: demoRepos,
    launchers: [],
    settings: storySettings(),
    about: {
      version: '0.1.0',
      author: 'Alex',
      repoUrl: 'https://example.com/compass',
      electronVersion: '1',
      nodeVersion: '1',
      chromeVersion: '1',
      isDev: false,
      e2e: false,
    },
    windowId: 1,
    ...patch,
  };
}

export function connected(): Extract<HostToWebview, { type: 'server:state' }> {
  return { type: 'server:state', state: { state: 'connected' } };
}

export const LONG_TEXT =
  `${'abcdefghijklmnopqrstuvwxyz'.repeat(2)}abcdefgh The design review covers five changes to navigation and outlines how Alex and Sam can confirm each update before release now.`.slice(
    0,
    180,
  );
