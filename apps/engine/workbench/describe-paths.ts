import { access, stat } from 'node:fs/promises';
import path from 'node:path';
import { mapWithConcurrency } from '@conduit/git/git-exec';
import type { ServerMethods } from '@conduit/workspace/contracts/server-protocol';
import {
  expandShortNames,
  hasShortComponent,
  hostShortNameDeps,
} from '@conduit/workspace/short-names';

type PathDescription = ServerMethods['workbench.describePaths']['result'][number];

async function nearestRepo(file: string): Promise<string | undefined> {
  let folder = path.dirname(file);
  for (;;) {
    try {
      await access(path.join(folder, '.git'));
      return folder;
    } catch {
      // Not here: look one folder up.
    }
    const parent = path.dirname(folder);
    if (folder === parent) return;
    folder = parent;
  }
}

/** OS arguments can be outside every open workspace and still be valid open targets. */
export function describePaths(input: string[], findRepos = false): Promise<PathDescription[]> {
  return mapWithConcurrency(input, 4, async (original) => {
    if (!path.isAbsolute(original)) return { path: original, kind: 'unknown' };
    const file = hasShortComponent(original)
      ? await expandShortNames(original, hostShortNameDeps)
      : original;
    try {
      const info = await stat(file);
      if (info.isDirectory()) return { path: file, kind: 'dir' };
      if (info.isFile()) {
        const repo = findRepos ? await nearestRepo(file) : undefined;
        return { path: file, kind: 'file', ...(repo && { repo }) };
      }
      return { path: file, kind: 'missing' };
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      return { path: file, kind: code === 'ENOENT' || code === 'ENOTDIR' ? 'missing' : 'unknown' };
    }
  });
}
