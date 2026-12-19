import { repoForPath } from '../src/active-repo';
import { canonicalPath } from '../src/canonical-path';
import { folderKey } from '../src/folder-key';
import type { ChangeDTO, FileDiffDTO } from '../src/protocol';
import type { RepoInfo } from '../src/repo-scan';
import type { ConfirmState } from './components/confirm-dialog';
import type { OpenDoc } from './docs';
import { joinPath } from './file-tree';
import type { HunkActionHost } from './hunk-actions';
import { diffKey, REVIEW_SCOPES } from './review-scope';

/**
 * Built outside App on purpose: a host made in a render would hold that render, and everything it
 * read, for as long as anything holds the host (Review does).
 *
 * An op keeps the host it started with, so these are that moment's repos and roots, whatever the
 * active session becomes while its confirm is open.
 */
export function createHunkActionHost({
  repos,
  fallbackRoot,
  repoChanges,
  showConfirm,
  refreshChanges,
  setDiffs,
  rereadOpenDiffs,
}: {
  repos: RepoInfo[];
  fallbackRoot: string;
  repoChanges: readonly { root: string; changes: ChangeDTO[] }[];
  showConfirm: (state: ConfirmState) => void;
  refreshChanges: () => void;
  setDiffs: (update: (diffs: Map<string, FileDiffDTO>) => Map<string, FileDiffDTO>) => void;
  rereadOpenDiffs: (match: (doc: OpenDoc) => boolean) => void;
}): HunkActionHost {
  const absKeys = (keep: (c: ChangeDTO) => boolean) =>
    new Set(
      repoChanges.flatMap((r) =>
        r.changes.filter(keep).map((c) => folderKey(joinPath(r.root, c.path).replace(/\\/g, '/'))),
      ),
    );
  return {
    rootFor: (abs) => repoForPath(repos, abs) ?? fallbackRoot,
    stagedPaths: absKeys((c) => c.staged),
    conflictedPaths: absKeys((c) => c.conflicted === true),
    confirmDiscard: (state) =>
      new Promise<boolean>((resolve) => {
        showConfirm({
          ...state,
          onCancel: () => resolve(false),
          onConfirm: () => resolve(true),
        });
      }),
    refreshChanges,
    invalidateDiff: (absPath) => {
      setDiffs((m) => {
        // Lane D keys the cache per scope, so an op has to drop every scope's view of the
        // file — the card that refetches may be showing any one of them.
        const keys = REVIEW_SCOPES.map((s) => diffKey(absPath, s)).filter((k) => m.has(k));
        if (keys.length === 0) return m;
        const next = new Map(m);
        for (const k of keys) next.delete(k);
        return next;
      });
      const target = canonicalPath(absPath);
      rereadOpenDiffs((d) => d.path === target);
    },
  };
}
