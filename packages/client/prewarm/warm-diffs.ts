import { canonicalPath } from '@conduit/workspace/canonical-path';
import type { ChangeDTO, FileDiffDTO, RepoSnapshot } from '@conduit/workspace/protocol';
import { LRUCache } from 'lru-cache';
import { joinPath } from '../files/file-tree';
import type { DiffReadTarget } from '../source-control/diff-read-queue';
import { diffScopeForChange, diffTabKey } from '../source-control/diff-tab-scope';

// The diffs read ahead of a click: see docs/specs/2026-12-26-session-prewarm.md §5.

const DIFFS_BYTES = 8 * 1024 * 1024;
export const SIDE_BYTES = 256 * 1024;
const RECENT = 5;
const KEPT_MS = 10 * 60_000;
/** The entry and its map slot, which a diff with no text has as well. */
const ENTRY_BYTES = 500;

type Repos = Readonly<Record<string, RepoSnapshot>>;
export interface WarmTarget extends DiffReadTarget {
  root: string;
  change: Pick<ChangeDTO, 'path' | 'staged' | 'mtime'>;
}
interface Warm {
  doc: FileDiffDTO;
  target: WarmTarget;
  sessions: Set<string>;
}

const isPicture = (path: string) => /\.(png|jpe?g|gif|webp|bmp|ico|avif|svg|pdf)$/i.test(path);

/** The newest changed files with text, one diff for each. Null while a list isn't there or isn't current. */
export function recentDiffs(repos: Repos | undefined): WarmTarget[] | null {
  const all = Object.entries(repos ?? {});
  if (!all.length || all.some(([, repo]) => repo.stale)) return null;
  const newest = all
    .flatMap(([root, repo]) => repo.changes.map((change) => ({ root, change })))
    .filter(({ change }) => change.mtime !== undefined && change.kind !== 'D')
    .filter(({ change }) => !change.conflicted && !isPicture(change.path))
    // Of a file changed on both sides, the one that is still being worked on.
    .sort(
      (a, b) =>
        (b.change.mtime ?? 0) - (a.change.mtime ?? 0) ||
        Number(a.change.staged) - Number(b.change.staged),
    );
  const files = new Map<string, WarmTarget>();
  for (const { root, change } of newest) {
    const path = canonicalPath(joinPath(root, change.path));
    if (!files.has(path))
      files.set(path, { path, diffScope: diffScopeForChange(change), auto: true, root, change });
  }
  return [...files.values()].slice(0, RECENT);
}

/** The file is still changed in the same way, and not written since. */
export const isCurrent = (repo: RepoSnapshot | undefined, { change }: WarmTarget): boolean =>
  repo?.changes.some(
    (c) => c.path === change.path && c.staged === change.staged && c.mtime === change.mtime,
  ) === true;

export function createWarmDiffs(budget = DIFFS_BYTES) {
  const kept = new LRUCache<string, Warm>({
    maxSize: budget,
    sizeCalculation: ({ doc }, key) =>
      2 * (key.length * 2 + doc.head.length + doc.work.length) + ENTRY_BYTES,
  });
  const leaving = new Map<string, ReturnType<typeof setTimeout>>();
  let shown: ReadonlySet<string> = new Set();

  function forget(session: string) {
    clearTimeout(leaving.get(session));
    leaving.delete(session);
    for (const [key, warm] of [...kept.entries()])
      if (warm.sessions.delete(session) && !warm.sessions.size) kept.delete(key);
  }
  return {
    /** False for an answer that is of no use to a click. */
    set(session: string, target: WarmTarget, doc: FileDiffDTO): boolean {
      if (doc.error !== undefined || doc.oversize || doc.unmerged) return false;
      const key = diffTabKey(target);
      const sessions = kept.peek(key)?.sessions ?? new Set();
      kept.set(key, { doc, target, sessions: sessions.add(session) });
      return true;
    },
    /** For a person who opens it. */
    get: (target: DiffReadTarget): FileDiffDTO | undefined => kept.get(diffTabKey(target))?.doc,
    has(session: string, target: WarmTarget): boolean {
      const warm = kept.peek(diffTabKey(target));
      if (!warm || warm.target.change.mtime !== target.change.mtime) return false;
      warm.sessions.add(session);
      return true;
    },
    /** A repository's list was read again: what changed since is not kept. */
    changed(repos: Readonly<Record<string, RepoSnapshot | { removed: true }>>) {
      for (const [key, { target }] of [...kept.entries()]) {
        const repo = repos[target.root];
        if (repo && ('removed' in repo || !isCurrent(repo, target))) kept.delete(key);
      }
    },
    /** The sessions on screen. The others keep theirs for a while. */
    show(sessions: readonly string[]) {
      const now = new Set(sessions);
      for (const id of now) {
        clearTimeout(leaving.get(id));
        leaving.delete(id);
      }
      for (const id of shown) if (!now.has(id)) leaving.set(id, setTimeout(forget, KEPT_MS, id));
      shown = now;
    },
    /** The sessions there are. */
    list(sessions: readonly string[]) {
      const now = new Set(sessions);
      const owners = new Set([...kept.values()].flatMap((warm) => [...warm.sessions]));
      for (const id of [...owners, ...leaving.keys()]) if (!now.has(id)) forget(id);
    },
    forget,
    erase(gone: (path: string) => boolean) {
      for (const [key, { target }] of [...kept.entries()]) if (gone(target.path)) kept.delete(key);
    },
    bytes: () => kept.calculatedSize,
    count: () => kept.size,
  };
}
