export type Hold = { grow(amount: number): boolean; release(): void };

/** One pool with a cap for everyone and a share of it for each caller, so no caller can take it all. */
export function createShares(
  share: number,
  total = Number.POSITIVE_INFINITY,
  clock: () => number = Date.now,
) {
  type Entry = { amount: number; until: number };
  const callers = new Map<string, { used: number; entries: Set<Entry> }>();
  let used = 0;
  function remove(key: string, entry: Entry) {
    const caller = callers.get(key);
    if (!caller?.entries.delete(entry)) return;
    caller.used -= entry.amount;
    used -= entry.amount;
    if (!caller.entries.size) callers.delete(key);
  }
  /** Rows that expire in the database are never released by hand. */
  function expire(key: string, now: number) {
    for (const entry of callers.get(key)?.entries ?? []) if (entry.until <= now) remove(key, entry);
  }
  return (key: string, amount = 1, lifetime = Number.POSITIVE_INFINITY): Hold | null => {
    const now = clock();
    expire(key, now);
    if (used + amount > total) for (const other of callers.keys()) expire(other, now);
    const entry: Entry = { amount: 0, until: now + lifetime };
    function grow(more: number) {
      const caller = callers.get(key) ?? { used: 0, entries: new Set<Entry>() };
      if (caller.used + more > share || used + more > total) return false;
      callers.set(key, caller);
      caller.entries.add(entry);
      caller.used += more;
      entry.amount += more;
      used += more;
      return true;
    }
    if (!grow(amount)) return null;
    let released = false;
    return {
      grow: (more) => !released && grow(more),
      release() {
        released = true;
        remove(key, entry);
      },
    };
  };
}
