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

/** This computer says `cli:codex`; a machine may report it either way. */
export const programOf = (id: string) => id.replace(/^cli:/u, '');

/** The same program as that machine spells it. Choosing a machine never changes the program. */
export function agentOn(machine: MachineChoice | undefined, agentId: string): string {
  const same = machine?.agents.find((agent) => programOf(agent.cli) === programOf(agentId));
  return same?.cli ?? agentId;
}

/** For when no program was picked yet. */
export function firstAgentOn(machine: MachineChoice | undefined): string {
  const agents = machine?.agents ?? [];
  return (agents.find((agent) => agent.state === 'ready') ?? agents[0])?.cli ?? '';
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

/** What the list of machines leaves out: this computer's own entry, and how busy each one is. */
export function useMachineActivity() {
  const store = useContext(NetworkStoreContext);
  const directory = useSyncExternalStore(store?.subscribe ?? never, store?.directory ?? nothing);
  const here = store?.thisMachine ?? null;
  return useMemo(() => {
    const running = new Map<string, number>();
    for (const session of directory?.sessions ?? []) {
      if (session.state !== 'ended')
        running.set(session.machine, (running.get(session.machine) ?? 0) + 1);
    }
    const own = directory?.machines.find((machine) => machine.id === here);
    return { here, agents: own && own.access !== 'locked' ? own.agents : [], running };
  }, [directory, here]);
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
