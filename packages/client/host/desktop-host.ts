import type { CloudCaller } from '@conduit/protocol/network/cloud-caller';
import type { NetworkResult } from '@conduit/protocol/network/result';
import type {
  DesktopLocalhostOffer,
  DesktopNetwork,
  DesktopRequest,
  DesktopStatus,
} from '@conduit/workspace/contracts/desktop-network';
import type { NetworkStore } from '../shell/seams';
import { createDesktopPeer } from './desktop-peer';
import { createNetworkStore } from './network-store';
import { createPreferenceCache } from './preference-cache';
import { createTransport, machineReachable } from './transport';

function createDesktopCloud(bridge: DesktopNetwork): CloudCaller {
  async function invoke<T>(input: DesktopRequest, signal?: AbortSignal): Promise<NetworkResult<T>> {
    if (signal?.aborted) return { ok: false, error: 'timeout' };
    // Main's CloudCaller validates the response with the named route's schema.
    const result = await bridge.invoke(input);
    if (signal?.aborted) return { ok: false, error: 'timeout' };
    return result as NetworkResult<T>;
  }
  return {
    call(route, ...[arg]) {
      const { signal, ...request } = arg ?? {};
      return invoke({ op: 'cloud', route, request }, signal);
    },
    library(network, route, ...[arg]) {
      const { signal, ...request } = arg ?? {};
      return invoke({ op: 'library', network, route, request }, signal);
    },
  };
}
export function createDesktopHost(
  bridge: DesktopNetwork,
  events: Pick<
    Parameters<typeof createTransport>[0],
    'closeViews' | 'closeSession' | 'terminal' | 'log' | 'left'
  >,
  install: (transport: ReturnType<typeof createTransport>) => () => void,
) {
  const cloud = createDesktopCloud(bridge);
  const cache = createPreferenceCache();
  const listeners = new Set<() => void>();
  let store = createNetworkStore(cloud, null, cache);
  let status: DesktopStatus | null = null;
  let detach: (() => void) | undefined;
  function notify() {
    for (const cb of listeners) cb();
  }
  function change(next: DesktopStatus) {
    status = next;
    if (next.state !== 'signed-in') {
      detach?.();
      detach = undefined;
      if (next.state === 'signed-out') cache.clear();
    } else if (!detach && (next.connection !== 'offline' || next.machine !== null)) {
      const peer = createDesktopPeer(bridge, next);
      const current = createNetworkStore(cloud, next.machine, cache);
      store = current;
      const transport = createTransport({
        ...events,
        peer,
        here: next.machine,
        askDirectory: () => current.retry(),
        owner(id) {
          const dir = current.directory();
          return dir?.machines.some((m) => m.id === id && m.owner === dir.me) ?? false;
        },
        online: (id) => current.status() === 'online' && machineReachable(current.directory(), id),
      });
      const uninstall = install(transport);
      const off = current.subscribe(() => {
        transport.refresh(current.status() === 'online' ? current.directory() : null);
        notify();
      });
      detach = () => {
        off();
        transport.close();
        uninstall();
        peer.close();
        current.disconnect();
      };
      void current.connect(peer);
    }
    notify();
  }
  const unsubscribe = bridge.subscribe((event) => {
    if (event.t === 'status') change(event.status);
  });
  const ready = bridge.invoke({ op: 'status' }).then((answer) => {
    if (answer.ok && !status) change(answer.value as DesktopStatus);
  });
  const network: NetworkStore = {
    cloud,
    personMail: (request) => bridge.invoke({ op: 'personMail', request }),
    get origin() {
      return status?.origin ?? null;
    },
    get thisMachine() {
      return store.thisMachine;
    },
    status: () => store.status(),
    preferences: () => store.preferences(),
    directory: () => store.directory(),
    libraryApprovals: () => store.libraryApprovals(),
    setPreferences: (change) => store.setPreferences(change),
    retry: () => store.retry(),
    subscribe(cb) {
      listeners.add(cb);
      return () => {
        listeners.delete(cb);
      };
    },
  };
  return {
    ready,
    network,
    status: () => status,
    subscribe: network.subscribe,
    start: () => bridge.invoke({ op: 'start' }),
    localhost: (to: string, session: string) =>
      bridge.invoke({ op: 'localhost', to, session }) as Promise<
        NetworkResult<DesktopLocalhostOffer>
      >,
    code: (code: string) => bridge.invoke({ op: 'code', code }),
    cancel: () => bridge.invoke({ op: 'cancel' }),
    signOut: (removeComputer: boolean) => bridge.invoke({ op: 'signOut', removeComputer }),
    close() {
      unsubscribe();
      detach?.();
      listeners.clear();
    },
  };
}
