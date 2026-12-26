import type { PersonEntry } from '@conduit/protocol/network/directory';
import type { Project } from '@conduit/workspace/types';
import { useCallback, useContext, useMemo, useSyncExternalStore } from 'react';
import { type NetworkStore, NetworkStoreContext } from '../shell/seams';

const never = () => () => {};
const nothing = () => null;

export interface CloudSpaces {
  /** Only what the machine's owner is in too: their engine refuses any other. */
  on(machineId: string | null): readonly Project[];
  /** This computer's space as the Cloud knows it. Null before the engine has taken it there. */
  copyOf(local: Project | undefined): string | null;
  /** Everyone but the person themself who sees what is in it. */
  viewers(space: string | null): readonly PersonEntry[];
  /** Null when it couldn't be made. */
  create(name: string): Promise<string | null>;
}

/** Null when signed out: the dialog then uses this computer's own spaces. */
export function useCloudSpaces(): CloudSpaces | null {
  const store: NetworkStore | null = useContext(NetworkStoreContext);
  const directory = useSyncExternalStore(store?.subscribe ?? never, store?.directory ?? nothing);
  const create = useCallback(
    async (name: string) => {
      const now = store?.directory();
      const network = now?.networks.find((entry) => entry.owner === now.me);
      if (!store || !network) return null;
      const made = await store.cloud.call('POST spaces', { body: { name, network: network.id } });
      return made.ok ? made.value.id : null;
    },
    [store],
  );
  const signedOut = useCallback(() => store?.status() === 'signed-out', [store]);
  const out = useSyncExternalStore(store?.subscribe ?? never, signedOut);
  return useMemo(() => {
    if (!directory || out) return null;
    return {
      on(machineId) {
        const owner =
          directory.machines.find((machine) => machine.id === machineId)?.owner ?? directory.me;
        return directory.spaces
          .filter((space) => space.owner === owner || space.people.includes(owner))
          .map(({ id, name }, order) => ({ id, name, order }));
      },
      copyOf: (local) => directory.spaces.find(({ id }) => id === local?.space)?.id ?? null,
      viewers(id) {
        const space = directory.spaces.find((entry) => entry.id === id);
        if (!space) return [];
        const there = new Set([space.owner, ...space.people]);
        return directory.people.filter(
          (person) => person.id !== directory.me && there.has(person.id),
        );
      },
      create,
    };
  }, [directory, out, create]);
}
