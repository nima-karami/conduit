import path from 'node:path';
import type { RemoteAction } from '@conduit/protocol/network/access';
import { isInsideRoot } from '@conduit/workspace/path-guard';
import { entryPlaceOf, type Place, placeOf } from '@conduit/workspace/place';
import type { HostToWebview } from '@conduit/workspace/protocol';

export interface WindowScope {
  owner: boolean;
  /** Only folders from sessions visible to this connection. Unknown sessions have no roots. */
  roots(sessionId?: string): readonly string[];
  allow(action: RemoteAction, path: string, sessionId?: string): boolean;
  emit(message: HostToWebview): void;
}

export type RealPath = (file: string) => Place;
/** Git keeps a link as itself. One without a place leads nobody anywhere, so it is judged by where it is. */
export const gitPlace: RealPath = (file) => placeOf(file) ?? entryPlaceOf(file);
/** For one look at many folders: each is compared with all the others, and finding a real path asks the disk. */
export function resolvedOnce(): RealPath {
  const found = new Map<string, Place>();
  return (file) => {
    const known = found.get(file);
    if (known !== undefined) return known;
    const place = placeOf(file);
    found.set(file, place);
    return place;
  };
}

export function contained(file: string, roots: readonly string[], realPath: RealPath = placeOf) {
  return (
    typeof file === 'string' &&
    path.isAbsolute(file) &&
    !file.includes('\0') &&
    isInside(realPath(file), roots, realPath)
  );
}
const isInside = (place: Place, roots: readonly string[], realPath: RealPath) =>
  place !== null &&
  roots.some((folder) => {
    const root = realPath(folder);
    return root !== null && isInsideRoot(place, root);
  });

export function permitted(
  d: WindowScope,
  file: string,
  id?: string,
  action: RemoteAction = 'files.read',
  realPath: RealPath = placeOf,
) {
  if (!file || !path.isAbsolute(file) || file.includes('\0') || !d.allow(action, file, id))
    return false;
  if (d.owner) return true;
  const real = realPath(file);
  if (real === null) return false;
  return contained(real, d.roots(id), realPath) && (real === file || d.allow(action, real, id));
}
