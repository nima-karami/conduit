import path from 'node:path';
import type { RemoteAction } from '@conduit/protocol/network/access';
import { isInsideRoot, realPathLeaf } from '@conduit/workspace/path-guard';
import type { HostToWebview } from '@conduit/workspace/protocol';

export interface WindowScope {
  owner: boolean;
  /** Only folders from sessions visible to this connection. Unknown sessions have no roots. */
  roots(sessionId?: string): readonly string[];
  allow(action: RemoteAction, path: string, sessionId?: string): boolean;
  emit(message: HostToWebview): void;
}

export type RealPath = (file: string) => string;
/** For one look at many folders: each is compared with all the others, and finding a real path asks the disk. */
export function resolvedOnce(): RealPath {
  const found = new Map<string, string>();
  return (file) => {
    const real = found.get(file) ?? realPathLeaf(file);
    found.set(file, real);
    return real;
  };
}

export function contained(
  file: string,
  roots: readonly string[],
  realPath: RealPath = realPathLeaf,
) {
  return (
    typeof file === 'string' &&
    path.isAbsolute(file) &&
    !file.includes('\0') &&
    isInside(realPath(file), roots, realPath)
  );
}
const isInside = (real: string, roots: readonly string[], realPath: RealPath) =>
  roots.some((root) => isInsideRoot(real, realPath(root)));

export function permitted(
  d: WindowScope,
  file: string,
  id?: string,
  action: RemoteAction = 'files.read',
  realPath: RealPath = realPathLeaf,
) {
  if (!file || !path.isAbsolute(file) || file.includes('\0') || !d.allow(action, file, id))
    return false;
  if (d.owner) return true;
  const real = realPath(file);
  return contained(real, d.roots(id), realPath) && (real === file || d.allow(action, real, id));
}
