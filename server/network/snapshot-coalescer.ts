import type { MonitorSnapshot } from '../../src/contracts/link-protocol';

export interface SnapshotCoalescer<T = MonitorSnapshot> {
  /** A snapshot arrived from a peer: applied now, or once the peer's window has passed. */
  offer(machineId: string, snapshot: T): void;
  stop(flush?: boolean): void;
}

export interface SnapshotCoalescerDeps<T = MonitorSnapshot> {
  now(): number;
  /** Runs fn after ms; returns its cancel. */
  after(fn: () => void, ms: number): () => void;
  apply(machineId: string, snapshot: T): void;
}

export const SNAPSHOT_COALESCE_MS = 250;

interface Slot<T> {
  latest: T;
  last: number;
  cancel: (() => void) | null;
}

/**
 * A peer that pushes snapshots in bursts would otherwise recompute and re-broadcast the whole
 * directory for every frame. Each peer applies at most once per window, and the newest snapshot
 * always lands at the window's end.
 */
export function createSnapshotCoalescer<T = MonitorSnapshot>(
  deps: SnapshotCoalescerDeps<T>,
): SnapshotCoalescer<T> {
  const slots = new Map<string, Slot<T>>();

  const applyNow = (machineId: string, slot: Slot<T>): void => {
    slot.last = deps.now();
    deps.apply(machineId, slot.latest);
  };

  return {
    offer(machineId, snapshot) {
      const slot = slots.get(machineId) ?? {
        latest: snapshot,
        last: Number.NEGATIVE_INFINITY,
        cancel: null,
      };
      slots.set(machineId, slot);
      slot.latest = snapshot;
      if (slot.cancel) return;
      const wait = slot.last + SNAPSHOT_COALESCE_MS - deps.now();
      if (wait <= 0) {
        applyNow(machineId, slot);
        return;
      }
      slot.cancel = deps.after(() => {
        slot.cancel = null;
        applyNow(machineId, slot);
      }, wait);
    },
    stop(flush = false) {
      for (const [machineId, slot] of slots) {
        if (!slot.cancel) continue;
        slot.cancel();
        if (flush) applyNow(machineId, slot);
      }
      slots.clear();
    },
  };
}
