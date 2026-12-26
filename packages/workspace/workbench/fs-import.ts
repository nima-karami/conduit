import { realpath } from 'node:fs/promises';
import * as path from 'node:path';
import { isInsideAnyRealRoot, isInsideAnyRoot, realPathLeaf } from '@conduit/workspace/path-guard';
import { type ConflictPolicy, isInsideOrEqual, resolveConflict } from './conflict';
import { takesRoot } from './fs-mutations';
import { type MoveIo, stagedMove } from './staged-move';

/**
 * Import (copy) files/folders from OUTSIDE the workspace into a folder inside it —
 * the OS drag-and-drop case (dragging from Explorer/Finder onto the Files tree).
 *
 * Unlike fs-dnd (move/copy WITHIN the workspace, where BOTH ends are guarded), here the
 * sources are arbitrary OS paths the user explicitly dragged in, so only the TARGET dir is
 * path-guard validated. Always a COPY (never moves/deletes the user's original). Name
 * collisions get a non-clobbering "(n)" suffix instead of failing the whole drop.
 */

export type ImportResult =
  | { ok: true; paths: string[] }
  | { ok: false; error: string; code?: 'EEXIST' };

/**
 * Copy each of `sources` (OS paths) into `targetDir`. `targetDir` must be inside a known
 * workspace root (two-stage lexical + symlink-resolved check). Returns the destination
 * paths created, or the first error encountered.
 */
export async function fsImport(
  sources: readonly string[],
  targetDir: string,
  allowed: () => readonly string[],
  io: Pick<MoveIo, 'trash' | 'moves'>,
  opts: { onConflict?: ConflictPolicy } = {},
): Promise<ImportResult> {
  if (sources.length === 0) return { ok: false, error: 'Nothing to import.' };
  if (!allowed().length) return { ok: false, error: 'No open workspace to import into.' };

  const absTarget = path.resolve(targetDir);
  const target = realPathLeaf(absTarget);
  const refusal = `Refusing to import outside the workspace: ${targetDir}`;
  const checkedRoots = () => {
    const roots = allowed();
    if (
      realPathLeaf(absTarget) !== target ||
      !isInsideAnyRoot(absTarget, roots) ||
      !isInsideAnyRealRoot(target, roots)
    )
      throw new Error(refusal);
    return roots;
  };

  // Default 'rename' keeps the original non-clobbering "(n)" behavior (back-compat); the
  // renderer drives one source at a time with an explicit policy when the dialog is in play.
  const policy = opts.onConflict ?? 'rename';

  try {
    checkedRoots();
    const created: string[] = [];
    for (const src of sources) {
      if (!src) continue;
      const absSrc = path.resolve(src);
      // A dropped link would lead nowhere from its new folder, so what it leads to is copied.
      const from = await realpath(absSrc);
      if (isInsideOrEqual(target, from))
        return { ok: false, error: 'Cannot put a folder inside itself.' };
      const to = path.join(target, path.basename(absSrc));
      const conflict = resolveConflict(from, to, policy, checkedRoots().map(realPathLeaf));
      if ('result' in conflict) return conflict.result;
      const { dest, replace, next } = conflict;
      const beforePlace = () => {
        const roots = checkedRoots();
        if (!isInsideAnyRealRoot(dest, roots)) throw new Error(refusal);
        if (replace && takesRoot(dest, roots.map(realPathLeaf)))
          throw new Error('Refusing to replace a workspace root.');
      };
      beforePlace();
      const placed = await stagedMove({
        from,
        to: dest,
        keepSource: true,
        replace,
        next,
        beforePlace,
        ...io,
      });
      created.push(path.join(absTarget, path.basename(placed)));
    }
    if (created.length === 0) return { ok: false, error: 'Nothing to import.' };
    return { ok: true, paths: created };
  } catch (e: unknown) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}
