import type { CloudCaller } from '@conduit/protocol/network/cloud-caller';
import type { Directory } from '@conduit/protocol/network/directory';
import { finality } from '@conduit/protocol/network/result';

export type PendingLibraryChange = {
  id: string;
  title: string;
  network: string;
  networkName?: string;
};
type List = { rows: readonly PendingLibraryChange[]; more: boolean };
type Page = { rows: readonly { id: string; title: string }[]; more: boolean };
type Network = Directory['networks'][number];
type Source = {
  directory():
    | (Pick<Directory, 'me' | 'revision' | 'networks'> & {
        people?: readonly Pick<Directory['people'][number], 'id' | 'roles'>[];
      })
    | null;
  status(): 'online' | 'offline' | 'loading' | 'signed-out';
  subscribe(listener: () => void): () => void;
  cloud: CloudCaller;
};

const empty: List = { rows: [], more: false };
const revisionInterval = 30_000;

/** Signed-in approver's current rows. Call `notice` when that device hears a Library event. */
export function pendingLibraryChanges(source: Source) {
  const pages = new Map<string, Page>();
  const requests = new Map<string, AbortController>();
  const listeners = new Set<() => void>();
  let networks: readonly Network[] = [];
  let current = empty;
  let person: string | undefined;
  let revision: number | undefined;
  let scope = '';
  let lastFullRead = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let online = false;
  /** After a read that got no answer. */
  let again: ReturnType<typeof setTimeout> | undefined;
  function publish() {
    const rows = networks.flatMap(({ id, name }) =>
      (pages.get(id)?.rows ?? []).map((row) => ({
        ...row,
        network: id,
        ...(networks.length > 1 ? { networkName: name } : {}),
      })),
    );
    const more = [...pages.values()].some((page) => page.more);
    if (JSON.stringify(current) === JSON.stringify({ rows, more })) return;
    current = { rows, more };
    for (const listener of listeners) listener();
  }
  function cancelRequests() {
    for (const request of requests.values()) request.abort();
    requests.clear();
  }
  async function refresh(network: string) {
    requests.get(network)?.abort();
    const request = new AbortController();
    requests.set(network, request);
    const { signal } = request;
    const result = await source.cloud
      .library(network, 'GET pending-approvals', { signal })
      // Without an answer the last page stays.
      .catch(() => undefined);
    if (signal.aborted) return;
    requests.delete(network);
    if (result?.ok) pages.set(network, result.value);
    else if (result && finality(result.error, 'call') === 'claim') pages.delete(network);
    else {
      again ??= setTimeout(() => {
        again = undefined;
        readAll();
      }, revisionInterval);
      return;
    }
    publish();
  }
  function readAll() {
    clearTimeout(timer);
    timer = undefined;
    clearTimeout(again);
    again = undefined;
    lastFullRead = Date.now();
    for (const { id } of networks) void refresh(id);
  }
  function update() {
    const status = source.status();
    const dir = status === 'signed-out' ? null : source.directory();
    const connected = status === 'online';
    const samePerson = person === dir?.me;
    const nextNetworks = dir?.networks ?? [];
    const roles = dir?.people?.find(({ id }) => id === dir.me)?.roles;
    const nextScope = JSON.stringify([dir?.me, nextNetworks.map(({ id }) => id), roles]);
    const changed = scope !== nextScope;
    const reconnected = !online && connected;
    const revisionChanged = revision !== dir?.revision;
    if (!samePerson) {
      cancelRequests();
      pages.clear();
    } else if (!connected) cancelRequests();
    person = dir?.me;
    revision = dir?.revision;
    online = connected;
    if (changed || networks !== nextNetworks) {
      scope = nextScope;
      networks = nextNetworks;
      const known = new Set(networks.map(({ id }) => id));
      for (const id of pages.keys()) if (!known.has(id)) pages.delete(id);
      for (const [id, request] of requests) {
        if (known.has(id)) continue;
        request.abort();
        requests.delete(id);
      }
      publish();
    }
    if (!connected) {
      clearTimeout(timer);
      timer = undefined;
      clearTimeout(again);
      again = undefined;
    } else if (changed || reconnected) readAll();
    else if (revisionChanged && networks.length)
      timer ??= setTimeout(readAll, Math.max(0, lastFullRead + revisionInterval - Date.now()));
  }
  const unsubscribe = source.subscribe(update);
  update();
  return {
    current: () => current,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    notice(network: string) {
      if (online && networks.some(({ id }) => id === network)) void refresh(network);
    },
    close() {
      unsubscribe();
      clearTimeout(timer);
      clearTimeout(again);
      cancelRequests();
      listeners.clear();
    },
  };
}
