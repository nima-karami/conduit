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
