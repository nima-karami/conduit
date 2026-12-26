import type { MachineRef } from '../../../packages/client/settings/settings-target';
import type { ConfigResult } from '../../../packages/workspace/contracts/machine-config';
import { DEFAULT_SETTINGS } from '../../../packages/workspace/settings';
import { createStoryStore, machineEntry } from './network-store';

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

export const workshopSnapshot: Extract<ConfigResult, { op: 'settings' }> = {
  op: 'settings',
  rev: 'orchard-settings-1',
  values: { ...DEFAULT_SETTINGS, trackCwd: true, networkSelfName: workshop.name },
};

/** The same machines in the reader's own directory, where Settings finds them. */
export const settingsStore = createStoryStore(
  linkedMachines.map(({ machineId, name, state }) =>
    machineEntry({ id: machineId, name, online: state !== 'down' }),
  ),
);
