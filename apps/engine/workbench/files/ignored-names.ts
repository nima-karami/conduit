import { stat } from 'node:fs/promises';
import path from 'node:path';
import { gitIgnoredNames } from '@conduit/git/git-listing';
import { IgnoreCache } from '@conduit/git/ignore-cache';
import { isInsideAnyRoot } from '@conduit/workspace/path-guard';
import { findPlace, findPlaces } from '@conduit/workspace/place';

import { repository, withRemoteGit } from '../git/repository';
import { permitted, type WindowScope } from '../git/scope';

export interface IgnoredNames {
  /** The names in a folder that git ignores: the last answer when it is fresh, or when git gives none. See ignore-cache.ts. */
  names(folder: string, names: string[]): Promise<ReadonlySet<string>>;
  /** The same for paths of any depth below a folder, asked in one go and never kept. Null when git gives no answer. */
  below(folder: string, paths: string[]): Promise<ReadonlySet<string> | null>;
}

export function createIgnoredNames(remote?: WindowScope): IgnoredNames {
  if (remote) {
    const below: IgnoredNames['below'] = async (folder, names) => {
      if (names.length === 0) return new Set();
      // Most folders are outside Git. Don't do synchronous repository resolution
      // or start a process on a slow mount just to learn that.
      const roots = await findPlaces(remote.roots());
      let dir = await findPlace(folder);
      if (dir === null) return new Set();
      for (;;) {
        if (!isInsideAnyRoot(dir, roots)) return new Set();
        if (await stat(path.join(dir, '.git')).catch(() => null)) break;
        const parent = path.dirname(dir);
        if (parent === dir) return new Set();
        dir = parent;
      }
      const repo = await repository(remote, folder);
      if (repo.kind !== 'repo') return new Set();
      const valid = () => permitted(remote, folder) && permitted(remote, repo.top);
      return withRemoteGit(remote, repo.env, valid, () => gitIgnoredNames(folder, names));
    };
    return { below, names: async (folder, names) => (await below(folder, names)) ?? new Set() };
  }
  const cache = new IgnoreCache();
  return {
    below: gitIgnoredNames,
    async names(folder, names) {
      if (names.length === 0) return new Set();
      const known = cache.getFresh(folder, names, Date.now());
      if (known) return known;
      const found = await gitIgnoredNames(folder, names);
      if (!found) return cache.getLast(folder) ?? new Set();
      cache.set(folder, names, found, Date.now());
      return found;
    },
  };
}
