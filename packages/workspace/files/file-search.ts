import * as fs from 'node:fs';
import * as path from 'node:path';
import type { SearchHit } from '../protocol';
import { IGNORED } from './content-search';
import { isOnItsWay } from './on-its-way';
import type { IndexedFile } from './path-resolve';

/**
 * Directory names never descended into during file search. Re-exported from
 * packages/workspace/files/content-search (the single source of truth) so the name-search walk and the
 * content-search walk share ONE ignore set rather than drifting copies.
 */
export const SEARCH_IGNORE = IGNORED;

const DEFAULT_CAP = 4000;

/**
 * Recursively list files under `root` (breadth-first), skipping `ignore`d directories (default
 * {@link SEARCH_IGNORE}), capped at `cap` entries. Returns hits with forward-slash rel paths.
 * Pure walk — filtering/ranking by query happens in the renderer (fuzzy).
 *
 * `ignore` is a parameter because the default set is tuned for searching a PROJECT, where
 * `dist`/`build`/`out` are generated noise. Walking a published PACKAGE is the opposite case —
 * that is exactly where its declarations ship. See `apps/desktop/main/workbench/module-resolver-fs.ts`.
 */
export function walkFiles(
  root: string,
  cap = DEFAULT_CAP,
  readdir: (p: string) => fs.Dirent[] = (p) => fs.readdirSync(p, { withFileTypes: true }),
  ignore: ReadonlySet<string> = SEARCH_IGNORE,
): SearchHit[] {
  const walk = fileWalk(root, cap, ignore);
  let step = walk.next();
  while (!step.done) {
    let entries: fs.Dirent[];
    try {
      entries = readdir(step.value);
    } catch {
      entries = [];
    }
    step = walk.next(entries);
  }
  return step.value;
}

interface AsyncWalkOptions {
  signal?: AbortSignal;
  ignore?: ReadonlySet<string>;
  filter?: (dir: string, entries: fs.Dirent[]) => Promise<fs.Dirent[]>;
  onDirectory?: (dir: string) => void;
}

/** `prune(absDir)` true skips that directory (abs as built by path.join, so OS separators). */
export async function walkFilesAsync(
  root: string,
  cap = DEFAULT_CAP,
  prune?: (absDir: string) => boolean,
  options: AsyncWalkOptions = {},
): Promise<SearchHit[]> {
  const walk = fileWalk(root, cap, options.ignore ?? SEARCH_IGNORE, prune);
  let step = walk.next();
  while (!step.done) {
    options.signal?.throwIfAborted();
    let entries: fs.Dirent[];
    try {
      entries = await fs.promises.readdir(step.value, { withFileTypes: true });
      options.onDirectory?.(step.value);
    } catch {
      entries = [];
    }
    options.signal?.throwIfAborted();
    const filtered = options.filter ? await options.filter(step.value, entries) : entries;
    options.signal?.throwIfAborted();
    step = walk.next(filtered);
  }
  return step.value;
}

function* fileWalk(
  root: string,
  cap: number,
  ignore: ReadonlySet<string>,
  prune?: (absDir: string) => boolean,
): Generator<string, SearchHit[], fs.Dirent[]> {
  const hits: SearchHit[] = [];
  const queue: string[] = [root];
  for (let next = 0; next < queue.length && hits.length < cap; next++) {
    const dir = queue[next];
    if (dir === undefined) break;
    const entries = yield dir;
    for (const e of entries) {
      if (isOnItsWay(e.name)) continue;
      const abs = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (!ignore.has(e.name) && !e.name.startsWith('.git') && !prune?.(abs)) queue.push(abs);
      } else if (e.isFile()) {
        const rel = path.relative(root, abs).split(path.sep).join('/');
        hits.push({ rel, abs });
        if (hits.length >= cap) break;
      }
    }
  }
  return hits;
}

/**
 * Adapt project-index entries (gitignore-respecting, uncapped) to search hits. The index
 * stores `abs` with forward slashes; reveal-in-tree string-matches against native tree
 * paths, so `abs` is rebuilt with OS-native separators (matching {@link walkFiles}) while
 * `rel` stays forward-slash.
 */
export function indexToSearchHits(files: readonly IndexedFile[], root: string): SearchHit[] {
  return files.map((f) => ({ rel: f.rel, abs: path.join(root, f.rel) }));
}
