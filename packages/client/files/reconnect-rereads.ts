import { split } from '@conduit/workspace/contracts/machine-id';

/**
 * A connection that was replaced watched none of this: a file that changed meanwhile raises no
 * `fileChanged`, and a picture or PDF is not re-read just by being shown. So each file that was
 * open then is read once more when it is on screen and its machine is back (null: this computer).
 */
export function createReconnectRereads(reread: (path: string) => void) {
  const away = new Set<string | null>();
  const stale = new Set<string>();
  let shown: readonly string[] = [];
  function flush() {
    for (const path of shown) {
      if (away.has(split(path).machine) || !stale.delete(path)) continue;
      reread(path);
    }
  }
  return {
    lost(machine: string | null, open: Iterable<string>) {
      away.add(machine);
      for (const path of open) if (split(path).machine === machine) stale.add(path);
    },
    back(machine: string | null) {
      if (away.delete(machine)) flush();
    },
    show(paths: readonly string[]) {
      shown = paths;
      flush();
    },
  };
}
