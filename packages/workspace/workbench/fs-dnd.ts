import * as path from 'node:path';
import { isInsideAnyRealRoot, isInsideAnyRoot } from '@conduit/workspace/path-guard';
import { type ConflictPolicy, resolveConflict } from './conflict';
import { takesRoot } from './fs-mutations';
import { type MoveIo, stagedMove } from './staged-move';

/**
 * Guarded filesystem move/copy operations for drag-and-drop (D5).
 *
 * Both `from` and `to` must pass the path-guard containment check (same
 * two-stage defence as fs-mutations: lexical first, symlink-resolved second)
 * before any disk mutation runs. Out-of-root attempts are refused.
 *
 * Both go by way of a place beside the destination: see staged-move.ts.
 *
 * Conflict policy (spec 2026-06-29-explorer-dnd-rename-polish §3):
 *  - 'error'   (default, back-compat): destination exists → refuse with a
 *              discriminable `code:'EEXIST'` so the renderer can open the
 *              Replace/Keep both/Cancel dialog instead of toasting.
 *  - 'replace': put the existing destination in the trash once the new item is ready.
 *              A workspace root, or a folder that holds one, is never replaced.
 *  - 'rename':  write to a non-colliding `name (n)` path (Keep both); the
 *              returned `path` is the actual destination created.
 */

export type DndResult = { ok: true; path: string } | { ok: false; error: string; code?: 'EEXIST' };

export interface DndOpts {
  onConflict?: ConflictPolicy;
}

/** Containment check mirroring fs-mutations.contained() */
function contained(target: string, roots: readonly string[]): boolean {
  const abs = path.resolve(target);
  if (!isInsideAnyRoot(abs, roots)) return false;
  return isInsideAnyRealRoot(abs, roots);
}

type DndIo = MoveIo & { denies?: (file: string) => boolean };
function checkedDestination(dest: string, io: DndIo) {
  if (io.denies?.(dest)) throw Error('You do not have access to this file.');
  return dest;
}

/**
 * Move `from` to `to` (both paths validated against `roots`).
 * Across devices that is a recursive copy, then a delete of the source.
 */
export async function fsMove(
  from: string,
  to: string,
  roots: readonly string[],
  io: DndIo,
  opts: DndOpts = {},
): Promise<DndResult> {
  if (!from || !to) return { ok: false, error: 'Both source and destination are required.' };
  if (roots.length === 0) return { ok: false, error: 'No open workspace to act in.' };

  // Stage 1: lexical + real-path containment for both ends.
  if (!contained(from, roots)) {
    return { ok: false, error: `Refusing to act outside the workspace: ${from}` };
  }
  if (!contained(to, roots)) {
    return { ok: false, error: `Refusing to act outside the workspace: ${to}` };
  }

  if (takesRoot(from, roots)) return { ok: false, error: 'Refusing to move a workspace root.' };

  const absFrom = path.resolve(from);
  const conflict = resolveConflict(absFrom, path.resolve(to), opts.onConflict ?? 'error', roots);
  if ('result' in conflict) return conflict.result;

  try {
    const { next } = conflict;
    const made = await stagedMove({
      from: absFrom,
      to: checkedDestination(conflict.dest, io),
      keepSource: false,
      replace: conflict.replace,
      next: next ? () => checkedDestination(next(), io) : undefined,
      ...io,
    });
    return { ok: true, path: made };
  } catch (e: unknown) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

/**
 * Copy `from` to `to` (both paths validated against `roots`).
 * Recursive — works for both files and folders.
 */
export async function fsCopy(
  from: string,
  to: string,
  roots: readonly string[],
  io: DndIo,
  opts: DndOpts = {},
): Promise<DndResult> {
  if (!from || !to) return { ok: false, error: 'Both source and destination are required.' };
  if (roots.length === 0) return { ok: false, error: 'No open workspace to act in.' };

  // Stage 1: lexical + real-path containment for both ends.
  if (!contained(from, roots)) {
    return { ok: false, error: `Refusing to act outside the workspace: ${from}` };
  }
  if (!contained(to, roots)) {
    return { ok: false, error: `Refusing to act outside the workspace: ${to}` };
  }

  const absFrom = path.resolve(from);
  const conflict = resolveConflict(absFrom, path.resolve(to), opts.onConflict ?? 'error', roots);
  if ('result' in conflict) return conflict.result;

  try {
    const { next } = conflict;
    const made = await stagedMove({
      from: absFrom,
      to: checkedDestination(conflict.dest, io),
      keepSource: true,
      replace: conflict.replace,
      next: next ? () => checkedDestination(next(), io) : undefined,
      ...io,
    });
    return { ok: true, path: made };
  } catch (e: unknown) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}
