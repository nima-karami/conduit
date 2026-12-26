import * as path from 'node:path';
import { takesRoot } from './fs-mutations';
import { isTaken } from './place-new';

export type ConflictPolicy = 'error' | 'replace' | 'rename';
type Refused = { ok: false; error: string; code?: 'EEXIST' };

/**
 * Resolve a non-colliding destination path for `name` inside `dir`. If it's free, returns
 * it as-is; otherwise appends " (1)", " (2)", … before the extension (mirroring how OS file
 * managers de-dupe). `exists` is injected so the chooser is pure and unit-testable.
 */
export function uniqueDestPath(
  dir: string,
  name: string,
  exists: (candidate: string) => boolean,
): string {
  const first = path.join(dir, name);
  if (!exists(first)) return first;
  // Split extension off the END only (a leading-dot dotfile like ".env" has no extension).
  const dot = name.lastIndexOf('.');
  const base = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : '';
  for (let i = 1; ; i++) {
    const candidate = path.join(dir, `${base} (${i})${ext}`);
    if (!exists(candidate)) return candidate;
  }
}

/** True when `child` is inside (or equal to) `ancestor` — guards a replace that would eat the source. */
export function isInsideOrEqual(child: string, ancestor: string): boolean {
  const rel = path.relative(ancestor, child);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

/**
 * Resolve the effective destination given the conflict policy, or a typed outcome the caller
 * returns as-is. On 'replace' the existing dest goes to the trash later, once the new item is ready:
 * see staged-move.ts. Returns `{ dest }` to proceed, or `{ result }` to short-circuit.
 */
export function resolveConflict(
  absFrom: string,
  absTo: string,
  policy: ConflictPolicy,
  roots: readonly string[],
): { dest: string; replace: boolean; next?(): string } | { result: Refused } {
  const taken = isTaken(absTo);
  if (policy === 'rename') {
    const next = () => uniqueDestPath(path.dirname(absTo), path.basename(absTo), isTaken);
    // Also for a free name: somebody else can take it before the item is ready.
    return { dest: taken ? next() : absTo, replace: false, next };
  }
  if (!taken) return { dest: absTo, replace: false };
  if (policy === 'replace') {
    if (takesRoot(absTo, roots))
      return { result: { ok: false, error: 'Refusing to replace a workspace root.' } };
    if (isInsideOrEqual(absTo, absFrom) && absTo !== absFrom)
      return { result: { ok: false, error: 'Cannot put a folder inside itself.' } };
    if (isInsideOrEqual(absFrom, absTo)) {
      return {
        result: { ok: false, error: `Cannot replace a folder that contains the item: ${absTo}` },
      };
    }
    return { dest: absTo, replace: true };
  }
  return { result: { ok: false, code: 'EEXIST', error: `Destination already exists: ${absTo}` } };
}
