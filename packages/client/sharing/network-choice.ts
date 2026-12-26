import type { Directory } from '@conduit/protocol/network/directory';
import { useSyncExternalStore } from 'react';
import { type Choice, useDirectory } from '../shell/seams';

let last: string | null = null;
const listeners = new Set<() => void>();
function pick(network: string) {
  last = network;
  for (const listener of listeners) listener();
}
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** The network People and its settings show: the last one picked, or the reader's own. The choice only comes with several. */
export function useNetworkChoice(): {
  network: Directory['networks'][number] | undefined;
  choice: Choice | undefined;
} {
  const directory = useDirectory();
  const picked = useSyncExternalStore(subscribe, () => last);
  const networks = directory?.networks ?? [];
  const network =
    networks.find(({ id }) => id === picked) ??
    networks.find(({ owner }) => owner === directory?.me) ??
    networks[0];
  return {
    network,
    choice:
      network && networks.length > 1
        ? {
            value: network.id,
            options: networks.map(({ id, name }) => ({ value: id, label: name })),
            pick,
          }
        : undefined,
  };
}
