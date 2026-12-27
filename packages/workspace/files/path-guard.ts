import * as fs from 'node:fs';
import * as path from 'node:path';
import { type Place, placeOf, placesOf } from './place';

/**
 * Path-confinement for the write-file IPC (I2). The renderer must NOT be able to
 * write arbitrary paths: every requested write is validated against the set of
 * legitimate workspace roots (open repos + session project folders). A request is
 * only allowed when the resolved target stays INSIDE one of those roots.
 *
 * This module is PURE/host-side and unit-tested in isolation — it is the backbone
 * of the security claim, so the containment rules live here, not inline in the IPC
 * handler. The handler just supplies the roots and the bytes.
 */

export type WriteConflict = 'changed' | 'deleted';
export type WriteResult =
  | { ok: true; path: string; hash?: string }
  | { ok: false; error: string; conflict?: WriteConflict; currentHash?: string | null };
export interface WriteOptions {
  /** Local: previous text. Signed-in: the served file hash, or null to create only if absent. */
  expected?: string | null;
}

/** Normalize a directory root for prefix comparison: resolve + trailing separator. */
function normRoot(root: string): string {
  const resolved = path.resolve(root);
  return resolved.endsWith(path.sep) ? resolved : resolved + path.sep;
}

/**
 * True when `child` is the same as, or nested under, `root`. Compares resolved
 * absolute paths with a trailing-separator guard so `/work` does NOT match a
 * sibling `/work-evil`. Case-insensitive on win32 (the filesystem is), exact
 * elsewhere — matching how the OS itself resolves the two paths.
 */
export function isInsideRoot(child: string, root: string): boolean {
  const r = normRoot(root);
  const c = path.resolve(child);
  // The root dir itself is not a writable file target, but a path equal to the
  // root (sans separator) is contained; callers reject dirs separately.
  const cWithSep = c.endsWith(path.sep) ? c : c + path.sep;
  if (process.platform === 'win32') {
    return cWithSep.toLowerCase().startsWith(r.toLowerCase());
  }
  return cWithSep.startsWith(r);
}

/** True when the resolved target is contained by ANY of the given roots. */
export function isInsideAnyRoot(child: string, roots: readonly string[]): boolean {
  return roots.some((root) => isInsideRoot(child, root));
}

/** Root aliases must be canonicalized too or `/var` and `/private/var` reject a valid child. */
export function isInsideAnyRealRoot(child: string, roots: readonly string[]): boolean {
  const place = placeOf(child);
  return place !== null && isInsideAnyRoot(place, placesOf(roots));
}

export const UNPLACED_FOLDER =
  "Conduit can't tell where this folder really is, so it won't change files here.";

/**
 * The place where a change may happen, or the reason for the person why it may not: by its name, then by its place.
 * `where` is `entryPlaceOf` for a change to the entry itself.
 */
export function confined(
  target: string,
  roots: readonly string[],
  where: (target: string) => Place = placeOf,
  doing = 'act',
): { ok: true; place: string } | { ok: false; error: string } {
  const abs = path.resolve(target);
  const outside = `Refusing to ${doing} outside the workspace`;
  if (!isInsideAnyRoot(abs, roots)) return { ok: false, error: `${outside}: ${target}` };
  const place = where(abs);
  if (place !== null && isInsideAnyRoot(place, placesOf(roots))) return { ok: true, place };
  if (roots.some((root) => isInsideRoot(abs, root) && placeOf(root) === null))
    return { ok: false, error: UNPLACED_FOLDER };
  if (place !== null) return { ok: false, error: `${outside} (symlink): ${target}` };
  return {
    ok: false,
    error: `Conduit can't tell where this really is, so it was not changed: ${target}`,
  };
}

/**
 * Validate a write request against the workspace roots. Returns the canonical
 * absolute path to write on success, or a rejection with a human-readable reason.
 *
 * Rejection cases (all reported, never silently swallowed):
 *  - No workspace roots open at all.
 *  - The lexically-resolved target escapes every root (covers `..` traversal and
 *    absolute paths outside any root).
 *  - The symlink-resolved REAL path escapes every root (covers symlink traversal:
 *    a file or parent dir inside the root that links to somewhere outside it).
 *  - The system does not name the target's real place (see place.ts).
 *  - The resolved target is an existing directory (never overwrite a dir as a file).
 *
 * The two-stage check (lexical first, then real-path) mirrors a defence-in-depth
 * posture: the lexical check rejects the obvious `..`/absolute escapes cheaply, and
 * the real-path check closes the symlink hole even for paths that look contained.
 */
export function validateWrite(target: string, roots: readonly string[]): WriteResult {
  if (!target || typeof target !== 'string') {
    return { ok: false, error: 'No file path provided.' };
  }
  if (roots.length === 0) {
    return { ok: false, error: 'No open workspace to write into.' };
  }
  const found = confined(target, roots, placeOf, 'write');
  if (!found.ok) return found;
  // Never clobber a directory.
  try {
    if (fs.statSync(found.place).isDirectory())
      return { ok: false, error: `Refusing to write over a directory: ${target}` };
  } catch {
    /* missing target — fine; the atomic write creates it within the root */
  }
  return { ok: true, path: found.place };
}
