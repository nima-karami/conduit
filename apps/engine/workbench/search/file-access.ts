import path from 'node:path';
import { setImmediate } from 'node:timers/promises';
import { isInsideAnyRoot } from '@conduit/workspace/path-guard';
import { findPlace, findPlaces } from '@conduit/workspace/place';
import type { WindowScope } from '../git/scope';

/** Keep the real roots for one pass only. Check permission again as each file is used. */
export async function fileAccess(d: WindowScope, id?: string) {
  const visible = d.owner ? [] : await findPlaces(d.roots(id));
  return async (file: string) => {
    if (!path.isAbsolute(file) || file.includes('\0') || !d.allow('files.read', file, id))
      return false;
    if (d.owner) return true;
    const real = await findPlace(file);
    return real !== null && isInsideAnyRoot(real, visible) && d.allow('files.read', real, id);
  };
}

/** Limit pending filesystem operations and yield even for a local owner with no realpath work. */
export async function readableFiles<T>(
  files: readonly T[],
  getPath: (item: T) => string,
  canRead: (file: string) => Promise<boolean>,
  cancelled: () => boolean,
) {
  const result: T[] = [];
  for (let i = 0; i < files.length; i += 64) {
    if (i % 512 === 0) {
      await setImmediate();
      if (cancelled()) return [];
    }
    const batch = files.slice(i, i + 64);
    const ok = await Promise.all(batch.map((item) => canRead(getPath(item))));
    for (const [j, item] of batch.entries()) if (ok[j]) result.push(item);
  }
  return result;
}
