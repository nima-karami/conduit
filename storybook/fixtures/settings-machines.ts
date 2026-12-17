import type { ConfigReply, ConfigResult } from '../../src/contracts/machine-config';
import type { MachineView } from '../../src/contracts/machines';
import type { NetworkState } from '../../src/contracts/network-state';
import { DEFAULT_SETTINGS } from '../../src/settings';
import type { MachineRef } from '../../webview/settings-target';
import type { StoryHostSpec } from '../host/story-host';

export const workshop: MachineRef = {
  machineId: 'orchard-workshop',
  name: 'Orchard workshop',
  state: 'up',
};

export const linkedMachines: MachineRef[] = [
  workshop,
  { machineId: 'orchard-notebook', name: 'Orchard notebook', state: 'down' },
  { machineId: 'orchard-archive', name: 'Orchard archive', state: 'incompatible' },
];

export function machineView(machine: MachineRef): MachineView {
  return {
    machine: machine.name,
    machine_id: machine.machineId,
    target: `operator@${machine.machineId}.example.test`,
    state: machine.state,
    mode: 'full',
    os: 'linux',
    arch: 'x64',
    conduit_version: '0.80.3',
    agents: ['codex'],
    sessions: 1,
    last_seen: '2026-01-15T09:55:00Z',
    survives_logout: true,
  };
}

export const localNetwork: NetworkState = {
  machineId: 'orchard-desk',
  selfName: 'Orchard desk',
  listening: [],
  links: [],
  pairing: null,
  pendingInvite: null,
  machines: [],
};

export const workshopSnapshot: Extract<ConfigResult, { op: 'settings' }> = {
  op: 'settings',
  rev: 'orchard-settings-1',
  values: { ...DEFAULT_SETTINGS, trackCwd: true, networkSelfName: workshop.name },
};

export function settingsMachineHost(machine: MachineRef, reply?: ConfigReply): StoryHostSpec {
  const state = { ...localNetwork, machines: [machineView(machine)] };
  return {
    messages: [{ type: 'network:state', state }],
    on: {
      'network:get': (_, emit) => emit({ type: 'network:state', state }),
      'remote:config': ({ requestId, op }, emit) => {
        if (op.op !== 'settings.get') throw new Error(`Unexpected settings operation: ${op.op}`);
        if (reply) emit({ type: 'remote:configResult', requestId, result: reply });
      },
    },
  };
}
