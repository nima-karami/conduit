import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { confined, isInsideRoot } from '@conduit/workspace/path-guard';
import { checkEntries, entryPlaceOf, placeOf } from '@conduit/workspace/place';
import { isTaken, textOf } from './place-new';
import { type MoveIo, stagedMove } from './staged-move';

/**
 * File-tree mutation layer (L2). The Explorer can ask the host to create / rename /
 * delete files and folders, so — exactly like the write-file IPC — this is a trust
 * boundary: the renderer is untrusted and EVERY path is validated for containment in
 * the open workspace `roots` (the same roots notion `writeFile` uses) before any disk
 * mutation runs.
 *
 * Two halves, both small and testable (mirroring `git-actions.ts`):
 *  - PURE validation (`planMutation`): turns a request into a typed plan or a typed
 *    rejection. No IO — unit-tested without Electron. Containment is enforced here via
 *    `confined` from path-guard (case-insensitive on win32, symlink-resolved), so a `..`/absolute/symlink escape can never reach `fs`.
 *  - Thin executors (`createFile`, `createDir`, `rename`, `remove`, `removePermanent`):
 *    run a validated plan against the real filesystem. `remove` takes an INJECTED
 *    `trash` function (Electron `shell.trashItem` in the app) so this module has no hard
 *    Electron dependency and the recycle-bin path stays testable.
 */

export type MutationResult = { ok: true; path: string } | { ok: false; error: string };

export type FsMutationRequest =
  | { op: 'createFile' | 'createDir' | 'remove' | 'removePermanent'; path: string }
  | { op: 'rename'; from: string; to: string };

/** A validated plan an executor can run without further checks: `path` as it was asked for, and the place to act on. */
export type MutationPlan =
  | { kind: 'createFile' | 'createDir' | 'remove' | 'removePermanent'; path: string; place: string }
  | { kind: 'rename'; path: string; from: string; to: string }
  | { kind: 'reject'; error: string };

/** Resolve + strip a trailing separator, for exact root-equality comparison. */
function resolvedNoSep(p: string): string {
  const r = path.resolve(p);
  return r.endsWith(path.sep) ? r.slice(0, -1) : r;
}

/** Case-fold on win32 (the filesystem is), exact elsewhere — matches path-guard. */
function eqPath(a: string, b: string): boolean {
  const x = resolvedNoSep(a);
  const y = resolvedNoSep(b);
  return process.platform === 'win32' ? x.toLowerCase() === y.toLowerCase() : x === y;
}

// A case-insensitive FS (macOS default, not just win32) names one entry many ways; the inode decides.
function samePathEntry(a: string, b: string): boolean {
  if (eqPath(a, b)) return true;
  const x = resolvedNoSep(a);
  const y = resolvedNoSep(b);
  if (x.toLowerCase() !== y.toLowerCase()) return false;
  try {
    const xStat = fs.lstatSync(x);
    const yStat = fs.lstatSync(y);
    return xStat.dev === yStat.dev && xStat.ino === yStat.ino;
  } catch {
    return false;
  }
}

/** True when `target` resolves to one of the workspace roots itself (never mutate a root). */
function isWorkspaceRoot(target: string, roots: readonly string[]): boolean {
  return roots.some((r) => samePathEntry(target, r));
}

/** Moving, replacing or deleting it would take a workspace root along. A link itself is only a link, so its parent decides. */
export function takesRoot(target: string, roots: readonly string[]): boolean {
  if (isWorkspaceRoot(target, roots)) return true;
  const isLink = fs.lstatSync(target, { throwIfNoEntry: false })?.isSymbolicLink();
  const place = isLink ? entryPlaceOf(target) : placeOf(target);
  if (place === null) return true;
  return roots.some((root) => isInsideRoot(placeOf(root) ?? path.resolve(root), place));
}

/**
 * Validate a mutation request against the workspace `roots` and produce a runnable
 * plan, or a typed rejection. PURE — no filesystem reads except the collision check
 * for create/rename (existence is a fact about disk, so it must be observed; it is the
 * only IO here and is read-only).
 *
 * Rejection cases (all reported, never silently swallowed):
 *  - empty / missing path(s),
 *  - no open workspace roots,
 *  - target escapes every root (lexical or symlink),
 *  - mutating a workspace root itself, or a folder that holds one (rename/remove),
 *  - createFile onto an existing path (no clobber),
 *  - rename onto an existing target (collision),
 *  - rename where the source does not exist.
 */
export function planMutation(req: FsMutationRequest, roots: readonly string[]): MutationPlan {
  if (roots.length === 0) return { kind: 'reject', error: 'No open workspace to act in.' };

  if (req.op === 'rename') {
    const { from, to } = req;
    if (!from || !to) return { kind: 'reject', error: 'Both source and target are required.' };
    const source = confined(from, roots, entryPlaceOf);
    if (!source.ok) return { kind: 'reject', error: source.error };
    const dest = confined(to, roots, entryPlaceOf);
    if (!dest.ok) return { kind: 'reject', error: dest.error };
    if (!isTaken(source.place)) {
      return { kind: 'reject', error: 'Source no longer exists.' };
    }
    if (takesRoot(from, roots)) {
      return { kind: 'reject', error: 'Refusing to rename a workspace root.' };
    }
    // Collision: reject unless `to` is just a case-rename of `from` on a
    // case-insensitive filesystem (renaming `Foo`→`foo` is legitimate there).
    if (isTaken(dest.place) && !samePathEntry(source.place, dest.place)) {
      return { kind: 'reject', error: 'A file or folder with that name already exists.' };
    }
    return { kind: 'rename', path: path.resolve(to), from: source.place, to: dest.place };
  }

  const { op, path: target } = req;
  if (!target) return { kind: 'reject', error: 'No path provided.' };
  // An existing folder is made again as itself, wherever a link leads to it. All else is about the entry.
  const found = confined(target, roots, op === 'createDir' ? placeOf : entryPlaceOf);
  if (!found.ok) return { kind: 'reject', error: found.error };
  const { place } = found;
  const abs = path.resolve(target);

  switch (op) {
    case 'createFile':
      if (isTaken(place)) {
        return { kind: 'reject', error: 'A file or folder with that name already exists.' };
      }
      return { kind: 'createFile', path: abs, place };
    case 'createDir':
      return { kind: 'createDir', path: abs, place };
    case 'remove':
      if (takesRoot(target, roots)) {
        return { kind: 'reject', error: 'Refusing to delete a workspace root.' };
      }
      return { kind: 'remove', path: abs, place };
    case 'removePermanent':
      if (takesRoot(target, roots)) {
        return { kind: 'reject', error: 'Refusing to delete a workspace root.' };
      }
      return { kind: 'removePermanent', path: abs, place };
    default:
      return { kind: 'reject', error: `Unknown op: ${String(op)}` };
  }
}

/** Create an empty file (never clobbering — guarded by planMutation). */
export async function createFile(
  target: string,
  roots: readonly string[],
): Promise<MutationResult> {
  const plan = planMutation({ op: 'createFile', path: target }, roots);
  if (plan.kind !== 'createFile') return planError(plan, 'create file');
  try {
    await fs.promises.mkdir(path.dirname(plan.place), { recursive: true });
    checkEntries(plan.place);
    // `wx` fails if the file already exists, closing the TOCTOU window between the
    // planMutation existence check and the write.
    const fh = await fs.promises.open(plan.place, 'wx');
    await fh.close();
    return { ok: true, path: plan.path };
  } catch (e: unknown) {
    return fail(e);
  }
}

/** Create a directory (recursive — idempotent). */
export async function createDir(target: string, roots: readonly string[]): Promise<MutationResult> {
  const plan = planMutation({ op: 'createDir', path: target }, roots);
  if (plan.kind !== 'createDir') return planError(plan, 'create folder');
  try {
    await fs.promises.mkdir(plan.place, { recursive: true });
    return { ok: true, path: plan.path };
  } catch (e: unknown) {
    return fail(e);
  }
}

/** Rename / move a file or folder; both ends validated by planMutation. */
export async function rename(
  from: string,
  to: string,
  roots: readonly string[],
  io: Pick<MoveIo, 'inspect' | 'direct'> = {},
): Promise<MutationResult> {
  const plan = planMutation({ op: 'rename', from, to }, roots);
  if (plan.kind !== 'rename') return planError(plan, 'rename');
  try {
    await stagedMove({
      from: plan.from,
      to: plan.to,
      keepSource: false,
      replace: false,
      inspect: io.inspect,
      direct: io.direct,
    });
    return { ok: true, path: plan.path };
  } catch (e: unknown) {
    return fail(e);
  }
}

/**
 * Move a file or folder to the OS recycle bin via the injected `trash` function
 * (Electron `shell.trashItem`). If `trash` rejects, the error is returned — this layer
 * NEVER falls back to a permanent delete. The renderer surfaces the failure and may
 * offer an explicit, separately-confirmed `removePermanent`.
 */
export async function remove(
  target: string,
  roots: readonly string[],
  trash: (p: string) => Promise<void>,
): Promise<MutationResult> {
  const plan = planMutation({ op: 'remove', path: target }, roots);
  if (plan.kind !== 'remove') return planError(plan, 'delete');
  try {
    await trash(plan.place);
    return { ok: true, path: plan.path };
  } catch (e: unknown) {
    return fail(e);
  }
}

/**
 * Permanently delete a file or folder (recursive). Separate from `remove` and only
 * ever reached after the renderer's explicit second confirm; still fully
 * containment-checked + root-protected by planMutation.
 *
 * Deleting takes as long as the item is large, and the project can change meanwhile. So the item goes
 * to `own` first, a folder outside every project.
 */
export async function removePermanent(
  target: string,
  roots: readonly string[],
  own?: string,
): Promise<MutationResult> {
  const plan = planMutation({ op: 'removePermanent', path: target }, roots);
  if (plan.kind !== 'removePermanent') return planError(plan, 'delete');
  try {
    await deleteFrom(plan.place, own);
    return { ok: true, path: plan.path };
  } catch (e: unknown) {
    return fail(e);
  }
}

/** Where items are deleted for good. What a power cut left there goes at the next start. */
export const deletingIn = (userData: string) => path.join(userData, 'deleting');

async function deleteFrom(place: string, own?: string): Promise<void> {
  const waiting = own && path.join(own, randomUUID());
  if (waiting) {
    try {
      await fs.promises.mkdir(own, { recursive: true, mode: 0o700 });
      checkEntries(place);
      await fs.promises.rename(place, waiting);
    } catch {
      // Another drive, or a folder that only its contents can be deleted from.
      return deleteFrom(place);
    }
  } else checkEntries(place);
  try {
    await fs.promises.rm(waiting || place, { recursive: true, force: true });
  } catch (error) {
    if (!waiting) throw error;
    throw new Error(
      `${textOf(error)} What could not be deleted is at ${waiting}, until Conduit tries again at its next start.`,
    );
  }
}

/** Turn a non-matching plan into a typed failure (rejection reason or a guard mismatch). */
function planError(plan: MutationPlan, action: string): MutationResult {
  if (plan.kind === 'reject') return { ok: false, error: plan.error };
  return { ok: false, error: `Could not ${action}.` };
}

function fail(e: unknown): MutationResult {
  return { ok: false, error: e instanceof Error ? e.message : String(e) };
}
