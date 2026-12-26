import { readFileSync } from 'node:fs';
import { atomicWriteFileSync } from '@conduit/workspace/atomic-write';
import { folderKey } from '@conduit/workspace/folder-key';
import { z } from 'zod';

const KEPT = 10;
const saved = z.record(z.string(), z.array(z.string()));

export interface RecentFolders {
  /** Call it when an agent starts in a folder or a folder is added to one. */
  used(person: string, path: string): void;
  of(person: string): string[];
}

/**
 * Kept by this engine for each person, because the Cloud must not hold paths. A convenience, so it never throws: a
 * start that already happened must not look failed. `failed` gets the error's code, because a message holds the path.
 */
export function createRecentFolders(file: string, failed: (code: string) => void): RecentFolders {
  const attempt = (work: () => void) => {
    try {
      work();
    } catch (error) {
      const code = error instanceof Error && 'code' in error ? String(error.code) : 'damaged';
      if (code !== 'ENOENT') failed(code);
    }
  };
  let people = new Map<string, string[]>();
  attempt(() => {
    people = new Map(Object.entries(saved.parse(JSON.parse(readFileSync(file, 'utf8')))));
  });
  return {
    used(person, path) {
      const others = (people.get(person) ?? []).filter((p) => folderKey(p) !== folderKey(path));
      people.set(person, [path, ...others].slice(0, KEPT));
      const text = JSON.stringify(Object.fromEntries(people));
      attempt(() => atomicWriteFileSync(file, text, undefined, { mode: 0o600 }));
    },
    of: (person) => [...(people.get(person) ?? [])],
  };
}
