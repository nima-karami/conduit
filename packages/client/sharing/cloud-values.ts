import type { Role } from '@conduit/protocol/network/access';
import type { Directory } from '@conduit/protocol/network/directory';
import type { NetworkErrorCode, NetworkResult } from '@conduit/protocol/network/result';
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { accessRequestRevision, subscribeAccessRequests } from '../host/access-request-events';
import { useDirectory, useNetworkStore } from '../shell/seams';

/**
 * Grants, roles and invites aren't in the directory, and no event says that they moved. A change made in one
 * dialog has to reach every list that is open.
 */
let edition = 0;
const listeners = new Set<() => void>();
export function edited() {
  edition++;
  for (const listener of listeners) listener();
}
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** What of the directory can come with a change of access. Heartbeats move the rest all the time. */
function accessOf(directory: Directory | null) {
  if (!directory) return '';
  const { networks, people, spaces, machines, sessions } = directory;
  return JSON.stringify([
    networks,
    people.map(({ id, roles }) => [id, roles]),
    spaces,
    machines.map(({ id, access }) => [id, access]),
    sessions.flatMap(({ machine, session, access }) =>
      access === 'owner' ? [] : [[machine, session, access]],
    ),
  ]);
}

export interface CloudValue<T> {
  /** The last one read, also while a newer one is on its way. */
  readonly value: T | null;
  readonly error: NetworkErrorCode | null;
  retry(): void;
}
/** `load` has to be stable. Null reads nothing. */
export function useCloudValue<T>(
  load: ((signal: AbortSignal) => Promise<NetworkResult<T>>) | null,
  revision: string | number = 0,
): CloudValue<T> {
  const directory = useDirectory();
  const access = useMemo(() => accessOf(directory), [directory]);
  const changes = useSyncExternalStore(subscribe, () => edition);
  const [attempt, setAttempt] = useState(0);
  const [read, setRead] = useState<{
    load: typeof load;
    value: T | null;
    error: NetworkErrorCode | null;
  } | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: each of these is a reason to read it again.
  useEffect(() => {
    if (!load) return;
    const abort = new AbortController();
    void load(abort.signal).then((answer) => {
      if (abort.signal.aborted) return;
      setRead((before) => ({
        load,
        value: answer.ok ? answer.value : before?.load === load ? before.value : null,
        error: answer.ok ? null : answer.error,
      }));
    });
    return () => abort.abort();
  }, [load, access, changes, attempt, revision]);
  const retry = useCallback(() => setAttempt((n) => n + 1), []);
  const current = read?.load === load ? read : null;
  return { value: current?.value ?? null, error: current?.error ?? null, retry };
}

export type Roles = ReadonlyMap<string, readonly Role[]>;
/** Of every network the reader is in. */
export function useRoles(wanted = true): CloudValue<Roles> {
  const { cloud } = useNetworkStore();
  const ids = useDirectory()
    ?.networks.map(({ id }) => id)
    .join(' ');
  const load = useMemo(
    () =>
      ids
        ? async (signal: AbortSignal): Promise<NetworkResult<Roles>> => {
            const found = new Map<string, readonly Role[]>();
            const answers = await Promise.all(
              ids.split(' ').map(async (id) => {
                const answer = await cloud.call('GET networks/:id/roles', {
                  params: { id },
                  signal,
                });
                if (answer.ok) found.set(id, answer.value);
                return answer;
              }),
            );
            const refused = answers.find((answer) => !answer.ok);
            return refused && !refused.ok ? refused : { ok: true, value: found };
          }
        : null,
    [cloud, ids],
  );
  return useCloudValue(wanted ? load : null);
}
export function useGrants() {
  const { cloud } = useNetworkStore();
  return useCloudValue(
    useCallback((signal: AbortSignal) => cloud.call('GET grants', { signal }), [cloud]),
  );
}
/** Null while `wanted` is false. */
export function useAccessRequests(wanted = true) {
  const network = useNetworkStore();
  const { cloud } = network;
  const status = useSyncExternalStore(network.subscribe, network.status);
  const revision = useSyncExternalStore(subscribeAccessRequests, accessRequestRevision);
  const load = useCallback(
    (signal: AbortSignal) => cloud.call('GET access-requests', { signal }),
    [cloud],
  );
  return useCloudValue(wanted && status !== 'signed-out' ? load : null, `${status}:${revision}`);
}
