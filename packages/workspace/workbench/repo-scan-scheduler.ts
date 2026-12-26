export function shouldDeferRepoScanOnHide(hasRepos: boolean, scanPending: boolean): boolean {
  return hasRepos || !scanPending;
}

export function createRepoScanScheduler<T>(deps: {
  scan: (sessionId: string) => Promise<T>;
  apply: (sessionId: string, result: T) => void;
  onError: (sessionId: string, error: unknown) => void;
}) {
  type Scan = {
    version: number;
    running: boolean;
    dirty: boolean;
    timer?: ReturnType<typeof setTimeout>;
    ready: Promise<boolean>;
    settle(ok: boolean): void;
  };
  const scans = new Map<string, Scan>();
  function newScan(): Scan {
    const { promise, resolve } = Promise.withResolvers<boolean>();
    return { version: 0, running: false, dirty: false, ready: promise, settle: resolve };
  }
  const run = async (id: string, entry: Scan) => {
    entry.running = true;
    entry.dirty = false;
    const version = entry.version;
    let ok = true;
    try {
      const result = await deps.scan(id);
      if (scans.get(id) === entry && entry.version === version) deps.apply(id, result);
    } catch (error) {
      ok = false;
      deps.onError(id, error);
    } finally {
      entry.running = false;
      if (scans.get(id) === entry && !entry.timer) {
        if (entry.dirty) void run(id, entry);
        else {
          scans.delete(id);
          entry.settle(ok);
        }
      }
    }
  };
  return {
    hasPending: (id: string) => scans.has(id),
    ready: (id: string) => scans.get(id)?.ready ?? Promise.resolve(true),
    schedule(id: string) {
      const entry = scans.get(id) ?? newScan();
      scans.set(id, entry);
      entry.version++;
      entry.dirty = true;
      if (entry.timer) clearTimeout(entry.timer);
      entry.timer = setTimeout(() => {
        entry.timer = undefined;
        if (!entry.running) void run(id, entry);
      }, 150);
    },
    forget(id: string) {
      const entry = scans.get(id);
      if (entry?.timer) clearTimeout(entry.timer);
      scans.delete(id);
      entry?.settle(true);
    },
  };
}
