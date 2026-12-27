import { lstatSync } from 'node:fs';
import path from 'node:path';
import { setImmediate } from 'node:timers/promises';
import { hasDotSegment } from '@conduit/workspace/canonical-path';
import { isEnginePathDenied } from '@conduit/workspace/network/fs-deny';
import { isInsideRoot } from '@conduit/workspace/path-guard';
import { type Place, placeOf } from '@conduit/workspace/place';

// A tracked child is missing too when a file has replaced its parent directory.
function entryAt(file: string) {
  try {
    return lstatSync(file, { throwIfNoEntry: false });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOTDIR') throw error;
    return undefined;
  }
}

// The caller checks access to the repository itself before and after this pass.
// Never carry resolved folders across the attribute check or into another request.
export async function writablePaths(
  root: string,
  files: string[],
  allow: (file: string) => boolean,
) {
  const realRoot = placeOf(root);
  if (realRoot === null) return [];
  const parents = new Map<string, Place>([[root, realRoot]]);
  const accepted: string[] = [];
  let turn = performance.now();
  for (const rel of files) {
    if (performance.now() - turn >= 8) {
      await setImmediate();
      turn = performance.now();
    }
    if (!rel || path.isAbsolute(rel) || hasDotSegment(rel)) continue;
    const file = path.join(root, rel);
    if (isEnginePathDenied(file) || !allow(file)) continue;
    const dir = path.dirname(file);
    let parent = parents.get(dir);
    if (parent === undefined) {
      parent = placeOf(dir);
      parents.set(dir, parent);
    }
    if (parent === null || !isInsideRoot(parent, realRoot)) continue;
    const entry = entryAt(file);
    if (rel.endsWith('/') || (entry?.isDirectory() && entryAt(path.join(file, '.git')))) continue;
    let real = parent === dir ? file : path.join(parent, path.basename(file));
    if (entry?.isSymbolicLink()) {
      // Git keeps a link as itself, so one that leads nowhere is judged by where it is.
      real = placeOf(file) ?? real;
      if (!isInsideRoot(real, realRoot)) continue;
    }
    if (real !== file && (isEnginePathDenied(real) || !allow(real))) continue;
    accepted.push(rel);
  }
  return accepted;
}
