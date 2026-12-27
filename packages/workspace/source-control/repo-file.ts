import * as path from 'node:path';
import { realPathLeaf } from '../files/path-guard';
import { repoRelPath } from './repo-rel';

/**
 * `repoRelPath` for a root that came from Git, which names a repo by its real path even when the
 * project was opened through a link. Only the folder is resolved: Git tracks a linked file as itself.
 */
export function repoFilePath(root: string, absPath: string): string | null {
  const rel = repoRelPath(root, absPath);
  if (rel !== null) return rel;
  const folder = realPathLeaf(path.dirname(absPath));
  return repoRelPath(realPathLeaf(root), path.join(folder, path.basename(absPath)));
}
