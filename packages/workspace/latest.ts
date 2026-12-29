/**
 * Answers can come back in another order than they were asked for. An answer counts only while nothing newer is
 * known for its key, and what was written here is newer than every answer asked for before.
 */
export function createLatest<Key = string>() {
  let turns = 0;
  const newest = new Map<Key, number>();
  const written = new Set<Key>();
  return {
    /** Before asking. */
    ask: () => ++turns,
    /** Whether nothing was asked for or written since, whatever the key. */
    isLast: (turn: number) => turn === turns,
    /** Whether the answer to that turn still counts. */
    accept(key: Key, turn: number): boolean {
      // A turn that was never given out belongs to the page before a reload, whose answers can still arrive.
      if (turn > turns || (newest.get(key) ?? 0) > turn) return false;
      newest.set(key, turn);
      written.delete(key);
      return true;
    },
    /** After a write or a change. */
    wrote(key: Key): void {
      newest.set(key, ++turns);
      written.add(key);
    },
    /** Whether the newest that is known was written here, so an answer that doesn't count has to be asked for again. */
    isWritten: (key: Key) => written.has(key),
  };
}
