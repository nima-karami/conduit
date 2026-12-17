import type { SetupStatus } from '../../src/conduit-mcp/setup-types';
import type { MachineView } from '../../src/contracts/machines';
import type { NewSessionMachineOption } from '../../webview/remote-sessions';
import { offlineRemoteSession } from './shell';

export const previewMachine = {
  id: offlineRemoteSession.key.machineId,
  name: offlineRemoteSession.machineName,
  agents: [{ id: 'codex', label: 'Codex' }],
} satisfies NewSessionMachineOption;
export const linkedMachines: NewSessionMachineOption[] = [
  previewMachine,
  { id: 'orchard-workshop', name: 'Orchard workshop', unavailable: 'Offline', agents: [] },
  { id: 'orchard-archive', name: 'Orchard archive', unavailable: 'Update Conduit', agents: [] },
];

export const orchardPath = offlineRemoteSession.session.home ?? '/demo/orchard-preview';

export const linkedMachine: MachineView = {
  machine: previewMachine.name,
  machine_id: previewMachine.id,
  target: 'preview.example.com',
  state: 'up',
  mode: 'full',
  os: 'linux',
  arch: 'x64',
  conduit_version: '0.80.3',
  agents: ['codex'],
  sessions: 1,
  last_seen: '2026-01-15T09:55:00Z',
  survives_logout: true,
};

export const agentSetupStatus: SetupStatus = {
  home: { path: '/demo/compass', prefix: '~' },
  clis: [
    {
      cli: 'codex',
      found: true,
      user: { state: 'installed', path: '/demo/compass/.codex/config.toml' },
      project: null,
      items: {
        mcp: { state: 'current', path: '/demo/compass/.codex/config.toml' },
        skill: { state: 'current', path: '/demo/compass/.codex/skills/conduit/SKILL.md' },
        hook: { state: 'missing', path: '/demo/compass/.codex/hooks.json' },
      },
    },
  ],
  attention: [{ cli: 'codex', item: 'hook', state: 'missing' }],
};
