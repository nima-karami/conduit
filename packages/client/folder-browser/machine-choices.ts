import type { Directory, MachineEntry, Preferences } from '@conduit/protocol/network/directory';
import { useCallback, useContext, useMemo, useState, useSyncExternalStore } from 'react';
import { NetworkStoreContext } from '../shell/seams';

type OpenMachine = Extract<MachineEntry, { online: boolean }>;
export type MachineAgent = OpenMachine['agents'][number];
export interface MachineChoice {
  id: string;
  name: string;
  form: OpenMachine['form'];
  mine: boolean;
  online: boolean;
  /** Why nothing can start there now. */
  unavailable?: string;
  agents: readonly MachineAgent[];
}

/** Browsing folders and starting agents need the same right (Network core §3), so one list serves both. */
function machineChoices(directory: Directory | null, thisMachine: string | null): MachineChoice[] {
  return (directory?.machines ?? []).flatMap((machine) => {
    if (machine.id === thisMachine) return [];
    if (machine.access !== 'owner' && machine.access !== 'control-start') return [];
    const unavailable = !machine.online
      ? 'Offline'
      : machine.remoteAccess
        ? undefined
        : 'Remote access is off';
    return [
      {
        id: machine.id,
        name: machine.name,
        form: machine.form,
        mine: machine.access === 'owner',
        online: machine.online,
        agents: machine.agents,
        ...(unavailable && { unavailable }),
      },
    ];
  });
}

/** The CLI already picked, when that machine has it ready; else the first one that is. */
export function agentOn(machine: MachineChoice | undefined, agentId: string): string {
  // This computer says `cli:codex`; a machine may report it either way.
  const program = (id: string) => id.replace(/^cli:/u, '');
  const ready = machine?.agents.filter((agent) => agent.state === 'ready') ?? [];
  return (
    (
      ready.find((agent) => program(agent.cli) === program(agentId)) ??
      ready[0] ??
      machine?.agents[0]
    )?.cli ?? ''
  );
}

const never = () => () => {};
const nothing = () => null;

/** Empty when signed out, and also until lane S renders the store. */
export function useMachineChoices(): MachineChoice[] {
  const store = useContext(NetworkStoreContext);
  const signedOut = useCallback(() => store?.status() === 'signed-out', [store]);
  const directory = useSyncExternalStore(store?.subscribe ?? never, store?.directory ?? nothing);
  const out = useSyncExternalStore(store?.subscribe ?? never, signedOut);
  const here = store?.thisMachine ?? null;
  return useMemo(() => machineChoices(out ? null : directory, here), [out, directory, here]);
}

export function useHiddenFolders(): [boolean, (hidden: boolean) => void] {
  const store = useContext(NetworkStoreContext);
  const [here, setHere] = useState(false);
  const preferences: Preferences | null = useSyncExternalStore(
    store?.subscribe ?? never,
    store?.preferences ?? nothing,
  );
  if (store && preferences)
    return [
      preferences.showHiddenFolders,
      (showHiddenFolders) => store.setPreferences({ showHiddenFolders }),
    ];
  return [here, setHere];
}
