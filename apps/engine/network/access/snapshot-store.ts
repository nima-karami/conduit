import { type AccessSnapshot, SNAPSHOT_LIFETIME_MS } from '@conduit/protocol/network/access';
import type { CloudKeys } from '@conduit/protocol/network/identity';
import type { NetworkResult } from '@conduit/protocol/network/result';
import { verifyAccessSnapshot } from '@conduit/protocol/network/verify';
import { notifyListeners } from '../faults';

export interface SnapshotSource {
  issuer: string;
  engine: string;
  owner: string;
  keys(): Promise<CloudKeys>;
  clock(): number;
  accepted?(snapshot: AccessSnapshot): void;
  fault?(): void;
}

export function createSnapshotStore(source: SnapshotSource) {
  let current: AccessSnapshot | undefined;
  let received = 0;
  let closed = false;
  let minimumRevision = -1;
  let deadline = Infinity;
  let refresh: ReturnType<typeof setTimeout> | undefined;
  let expiry: ReturnType<typeof setTimeout> | undefined;
  const listeners = new Set<() => void>();
  let expired = false;
  const first = Promise.withResolvers<void>();
  const notify = () => notifyListeners(listeners, source.fault);
  function expire() {
    if (expired || closed) return;
    expired = true;
    notify();
  }
  function read() {
    const now = source.clock();
    if (expired || now >= deadline) return undefined;
    const age = now - received;
    return !closed && age >= 0 && age < SNAPSHOT_LIFETIME_MS ? current : undefined;
  }
  async function apply(signed: string): Promise<NetworkResult<void>> {
    const start = source.clock();
    let keys: CloudKeys;
    try {
      keys = await source.keys();
    } catch {
      return { ok: false, error: 'no_access' };
    }
    const result = await verifyAccessSnapshot(signed, keys, source);
    if (!result.ok) return result;
    const next = result.value;
    if (next.revision < minimumRevision) return { ok: false, error: 'stale' };
    if (closed || next.owner !== source.owner) return { ok: false, error: 'no_access' };
    // Concurrent verifications may finish out of order. A replay cannot extend a grant.
    if (
      current &&
      (next.revision < current.revision ||
        (next.revision === current.revision && next.issuedAt <= current.issuedAt))
    )
      return { ok: false, error: 'stale' };
    const age = source.clock() - start;
    if (age < 0 || age >= SNAPSHOT_LIFETIME_MS) return { ok: false, error: 'stale' };
    try {
      source.accepted?.(next);
    } catch {
      source.fault?.();
      return { ok: false, error: 'no_access' };
    }
    clearTimeout(refresh);
    deadline = Infinity;
    expired = false;
    current = next;
    received = start;
    first.resolve();
    clearTimeout(expiry);
    expiry = setTimeout(expire, SNAPSHOT_LIFETIME_MS - age);
    expiry.unref();
    notify();
    return { ok: true, value: undefined };
  }
  return {
    read,
    last: () => current,
    /** Settles with the first snapshot, or when none will come. */
    first: first.promise,
    refresh: notify,
    apply,
    requireRevision(revision: number) {
      if (closed || revision <= minimumRevision || revision <= (current?.revision ?? -1))
        return false;
      minimumRevision = revision;
      // Leave one second to close streams. More notices must never extend this deadline.
      if (deadline === Infinity) {
        deadline = source.clock() + 4000;
        refresh = setTimeout(expire, 4000);
        refresh.unref();
      }
      return true;
    },
    onChanged(listener: () => void) {
      if (!closed) listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    close() {
      if (closed) return;
      closed = true;
      first.resolve();
      clearTimeout(refresh);
      clearTimeout(expiry);
      notify();
      listeners.clear();
    },
  };
}
