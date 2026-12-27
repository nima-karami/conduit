import type { Directory } from '@conduit/protocol/network/directory';
import { CONDUIT_HANDLE, HUMAN_HANDLE } from '@conduit/workspace/conduit-mcp/types';
import { split } from '@conduit/workspace/contracts/machine-id';
import { parseAddress } from '@conduit/workspace/network/addresses';
import { useCallback, useContext, useSyncExternalStore } from 'react';
import { sessionMachine } from '../sessions/session-machine';
import { type NetworkStore, NetworkStoreContext } from '../shell/seams';

type Labels = Pick<Directory, 'machines' | 'sessions'>;
export type DisplayHandle = (handle: string, knownMachine?: string) => string;

export function displayHandle(
  handle: string,
  directory?: Labels | null,
  here?: string | null,
  knownMachine?: string,
): string {
  const at = split(handle);
  const address = parseAddress(at.id);
  const machine = address?.machine ?? at.machine;
  const name = address?.handle ?? at.id;
  if (at.id === CONDUIT_HANDLE || at.id === HUMAN_HANDLE) return at.id;
  if (name.startsWith('machine:')) return 'Unknown agent';
  if (!machine || machine === here) return name;
  const row = directory?.machines.find(({ id }) => id === machine);
  const agent = directory?.sessions.find((s) => s.machine === machine && s.session === name);
  const label = sessionMachine(row, agent).name ?? knownMachine;
  // An agent of another machine can be named by its session id, which nobody can read.
  return `${agent?.title ?? name} · ${label && label !== machine && !label.startsWith('machine:') ? label : 'another machine'}`;
}

let host: NetworkStore | undefined;
export function setHandleDisplayHost(store?: NetworkStore) {
  host = store;
}

export const displayHandleNow: DisplayHandle = (handle, knownMachine) =>
  displayHandle(handle, host?.directory(), host?.thisMachine, knownMachine);

const emptyDirectory = () => null;
const noSubscription = () => () => {};
export function useDisplayHandle(): DisplayHandle {
  const store = useContext(NetworkStoreContext) ?? host;
  const directory = useSyncExternalStore(
    store?.subscribe ?? noSubscription,
    store?.directory ?? emptyDirectory,
    store?.directory ?? emptyDirectory,
  );
  const here = store?.thisMachine;
  return useCallback(
    (handle, knownMachine) => displayHandle(handle, directory, here, knownMachine),
    [directory, here],
  );
}
