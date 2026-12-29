// Which files a language server cares about, for when the watch says only "a change may have gone
// unseen": the protocol has no "read everything again", a client names each file.
import * as fs from 'node:fs';
import * as path from 'node:path';

interface FoundChange {
  rel: string;
  /** LSP FileChangeType: Created 1 | Changed 2 | Deleted 3. */
  type: 1 | 2 | 3;
}
export interface FilesFilter {
  matches(rel: string): boolean;
  /** A folder of which `matches` takes nothing. */
  skips(rel: string): boolean;
}
export type ReadDir = (dir: string) => Promise<fs.Dirent[]>;

/** The system has four threads for all files of the program, and a slow disk holds each one it gets. */
const LANES = 2;
/** File times can lag behind the clock: up to 2 s on FAT. */
const LAG_MS = 2000;

const defaultReadDir: ReadDir = (dir) => fs.promises.readdir(dir, { withFileTypes: true });
const identity = async (dir: string) => {
  const { dev, ino } = await fs.promises.stat(dir);
  return `${dev}:${ino}`;
};
const isUnder = (dirs: readonly string[], rel: string) =>
  dirs.some((dir) => dir === '' || rel.startsWith(dir + path.sep));

interface Found {
  /** Each file, with whether it changed since the last look. */
  files: Map<string, boolean>;
  unread: string[];
}

export function createServerFiles(
  root: string,
  filter: FilesFilter,
  recursive: boolean,
  readDir: ReadDir = defaultReadDir,
) {
  const names = new Set<string>();
  /** What the watch told while a look was under way. It knows better than the look. */
  const told = new Set<string>();
  let since = Date.now() - LAG_MS;
  let place: string | undefined;
  /** What is in here was there before, as far as anyone knows. */
  let unread: string[] = [''];
  let closed = false;

  async function changed(rel: string) {
    try {
      return (await fs.promises.stat(path.join(root, rel))).ctimeMs >= since;
    } catch {
      return false; // Gone or out of reach since the folder was read: its own event tells.
    }
  }

  async function find(times: boolean): Promise<Found> {
    const found: Found = { files: new Map(), unread: [] };
    const dirs = [''];
    async function read(dir: string) {
      let entries: fs.Dirent[];
      try {
        entries = await readDir(path.join(root, dir));
      } catch {
        found.unread.push(dir);
        return;
      }
      for (const entry of entries) {
        const rel = path.join(dir, entry.name);
        // A link counts as a file: the watch tells nothing of what lies behind it either.
        if (entry.isDirectory()) {
          if (recursive && !filter.skips(rel)) dirs.push(rel);
        } else if (filter.matches(rel)) {
          found.files.set(rel, times && (await changed(rel)));
        }
      }
    }
    while (dirs.length && !closed) await Promise.all(dirs.splice(-LANES).map(read));
    return found;
  }

  return {
    /** An event of the watch. */
    note(rel: string, exists: boolean) {
      told.add(rel);
      if (exists) names.add(rel);
      else names.delete(rel);
    },
    /** Remembers what is there. */
    async start() {
      told.clear();
      try {
        place = await identity(root);
      } catch {
        return; // The first look back finds it, or its watch tells that it is gone.
      }
      const found = await find(false);
      if (closed) return;
      unread = found.unread;
      for (const rel of found.files.keys()) if (!told.has(rel)) names.add(rel);
    },
    /**
     * What is different from the last time. `settle` runs just before the two are compared, so that no
     * event is on its way then. Null if the folder is out of reach. Means nothing once closed.
     */
    async lookBack(settle: () => Promise<void>): Promise<FoundChange[] | null> {
      const began = Date.now() - LAG_MS;
      told.clear();
      const found = await find(true);
      await settle();
      // An empty folder in its place, as a disk that went away leaves it, says nothing of the files.
      const now = await identity(root).catch(() => undefined);
      if (!now || (place && now !== place)) return null;
      place = now;
      const changes: FoundChange[] = [];
      for (const [rel, isChanged] of found.files) {
        if (told.has(rel)) continue;
        const isNew = !names.has(rel) && !isUnder(unread, rel);
        if (isNew || isChanged) changes.push({ rel, type: isNew ? 1 : 2 });
        names.add(rel);
      }
      for (const rel of names) {
        if (found.files.has(rel) || told.has(rel) || isUnder(found.unread, rel)) continue;
        changes.push({ rel, type: 3 });
        names.delete(rel);
      }
      // What could not be read is looked at again with the time from before.
      if (!found.unread.length) since = began;
      unread = found.unread.filter((dir) => isUnder(unread, dir + path.sep));
      return changes;
    },
    close() {
      closed = true;
    },
  };
}
