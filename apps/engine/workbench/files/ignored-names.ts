import { stat } from 'node:fs/promises';
import path from 'node:path';
import { gitIgnoredNames } from '@conduit/git/git-listing';
import { IgnoreCache } from '@conduit/git/ignore-cache';
import { isInsideAnyRoot, realLeaf } from '@conduit/workspace/path-guard';

import { repository, withRemoteGit } from '../git/repository';
import { permitted, type WindowScope } from '../git/scope';

/** The names in a folder that git ignores: the last answer when it is fresh, or when git gives none. See ignore-cache.ts. */
export function createIgnoredNames(remote?: WindowScope) {
  const cache = new IgnoreCache();
  return async (folder: string, names: string[]): Promise<ReadonlySet<string>> => {
    if (names.length === 0) return new Set();
    if (remote) {
      // Most folders are outside Git. Don't do synchronous repository resolution
      // or start a process on a slow mount just to learn that.
      const roots = await Promise.all(remote.roots().map(realLeaf));
      let dir = await realLeaf(folder);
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
      return (
        (await withRemoteGit(remote, repo.env, valid, () => gitIgnoredNames(folder, names))) ??
        new Set()
      );
    }
    const known = cache.getFresh(folder, names, Date.now());
    if (known) return known;
    const found = await gitIgnoredNames(folder, names);
    if (!found) return cache.getLast(folder) ?? new Set();
    cache.set(folder, names, found, Date.now());
    return found;
  };
}
