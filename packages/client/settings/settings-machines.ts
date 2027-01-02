import { useMemo, useState } from 'react';
import { useDirectory, useNetworkStore } from '../shell/seams';
import type { MachineRef } from './settings-target';

/** The person's other machines. Nobody else may change a machine's settings, whatever access they have. */
export function useSettingsMachines(): MachineRef[] {
  const directory = useDirectory();
  const { thisMachine } = useNetworkStore();
  return useMemo(
    () =>
      (directory?.machines ?? []).flatMap((machine) =>
        machine.access !== 'locked' && machine.owner === directory?.me && machine.id !== thisMachine
          ? [
              {
                machineId: machine.id,
                name: machine.name,
                remoteAccess: machine.remoteAccess,
                version: machine.version,
                state: machine.online && machine.remoteAccess ? ('up' as const) : ('down' as const),
              },
            ]
          : [],
      ),
    [directory, thisMachine],
  );
}

/**
 * The machine Settings is open on. One that is gone or changed hands stays, as `revoked`: falling back to
 * this computer would turn the next press into a change here.
 */
export function useSettingsMachine(machineId: string | null): MachineRef | null {
  const live = useSettingsMachines().find((machine) => machine.machineId === machineId);
  const [seen, setSeen] = useState(live);
  if (live && live !== seen) setSeen(live);
  if (machineId === null) return null;
  const name = seen?.machineId === machineId ? seen.name : 'This machine';
  return live ?? { machineId, name, state: 'revoked' };
}
