import type { HostToWebview, RepoDTO } from '../../src/protocol';
import type { AgentDefinition, Project, Session } from '../../src/types';
import { storySettings } from '../host/story-host';

export type StateMessage = Extract<HostToWebview, { type: 'state' }>;
const createdAt = 1768471200000;
const home = '/demo/compass';

export const demoAgents: AgentDefinition[] = [
  {
    id: 'demo-agent',
    label: 'Demo agent',
    command: 'demo',
    args: [],
    icon: 'terminal',
    color: 'charts.blue',
    cwdStrategy: 'workspaceFolder',
  },
];
export const demoProjects: Project[] = [{ id: 'compass', name: 'Compass', order: 0 }];

export const demoSessions: Session[] = [
  {
    id: 'alex',
    name: 'Alex',
    agentId: 'demo-agent',
    home,
    roots: [],
    projectId: 'compass',
    status: 'running',
    createdAt,
    lastActiveAt: createdAt,
  },
  {
    id: 'sam',
    name: 'Sam',
    agentId: 'demo-agent',
    home,
    roots: [],
    projectId: 'compass',
    status: 'exited',
    createdAt,
    lastActiveAt: createdAt,
  },
];

export const demoRepos: RepoDTO[] = [
  { path: home, name: 'Compass', lastAgentId: 'demo-agent', lastOpened: createdAt },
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
