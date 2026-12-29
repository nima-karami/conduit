type Status = 'offline' | 'removed';
const listeners = new Set<(machine: string, status: Status) => void>();
export function machineStatus(machine: string, status: Status) {
  for (const cb of listeners) cb(machine, status);
}

export function subscribeMachineStatus(listener: (machine: string, status: Status) => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

const backListeners = new Set<(machine: string) => void>();
/** A machine's workbench answers again, on a connection that knows nothing of the one before. */
export function machineBack(machine: string) {
  for (const cb of backListeners) cb(machine);
}

export function subscribeMachineBack(listener: (machine: string) => void) {
  backListeners.add(listener);
  return () => {
    backListeners.delete(listener);
  };
}

// A reconnect alone cannot make an old snapshot fresh.
/** `ids` names the machine of each value, null for this one. */
export function createMachineStore<T>(
  publish: (values: T[], stale: ReadonlySet<string>, ids: (string | null)[]) => void,
) {
  const snapshots = new Map<string | null, T>();
  const stale = new Set<string>();
  function notify() {
    const ordered = [...snapshots.entries()].sort(([a], [b]) =>
      a === null ? -1 : b === null ? 1 : 0,
    );
    publish(
      ordered.map(([, value]) => value),
      new Set(stale),
      ordered.map(([id]) => id),
    );
  }
  listeners.add((machine, status) => {
    if (!snapshots.has(machine)) return;
    if (status === 'offline') stale.add(machine);
    else {
      snapshots.delete(machine);
      stale.delete(machine);
    }
    notify();
  });
  return {
    clear() {
      snapshots.clear();
      stale.clear();
    },
    get: (id: string | null) => snapshots.get(id),
    set(id: string | null, value: T) {
      snapshots.set(id, value);
      if (id) stale.delete(id);
      notify();
    },
  };
}
