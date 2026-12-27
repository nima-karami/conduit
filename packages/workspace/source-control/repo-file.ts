import { entryPlaceOf, placeOf } from '../files/place';
import { repoRelPath } from './repo-rel';

/**
 * `repoRelPath` for a root that came from Git, which names a repo by its real path even when the
 * project was opened through a link. Only the folder is resolved: Git tracks a linked file as itself.
 */
export function repoFilePath(root: string, absPath: string): string | null {
  const rel = repoRelPath(root, absPath);
  if (rel !== null) return rel;
  const top = placeOf(root);
  const entry = entryPlaceOf(absPath);
  return top === null || entry === null ? null : repoRelPath(top, entry);
}
