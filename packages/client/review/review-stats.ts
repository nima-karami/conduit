// Pure diffstat roll-up for the Review tab (docs/specs/archive/2026-07-02-review-changes-first-class.md
// §"Data — the diffstat"). A DOM-free fold over the SAME per-file change list the cards read
// (working = ChangeDTO from git status; commit/range = commitChangesFromFiles output), so the
// summary header and the file navigator share one source of truth and it is unit-testable.

import type { ChangeDTO } from '@conduit/workspace/protocol';
import { type ReviewFile, reviewFileKey } from './review-repos';

export interface Diffstat {
  files: number;
  insertions: number;
  deletions: number;
}

/**
 * Fold the review change list into `{ files, insertions, deletions }`. `files` counts every
 * change; a binary/image file contributes to the count with 0/0 lines (its `added`/`removed`
 * are already 0), matching git. Callers pass the DEDUPED file list so a staged+unstaged pair
 * (porcelain `MM`) counts once, consistent with the header's `N files changed`.
 */
export function computeDiffstat(changes: readonly ChangeDTO[]): Diffstat {
  let insertions = 0;
  let deletions = 0;
  for (const c of changes) {
    insertions += c.added;
    deletions += c.removed;
  }
  return { files: changes.length, insertions, deletions };
}

export interface ReviewProgress {
  reviewed: number;
  total: number;
  /** 0..1 — the meter's fill. 0 for an empty changeset (no division by zero). */
  fraction: number;
}

/**
 * Fold the reviewed-path set against the CURRENT file list. Counting the set directly would
 * drift the moment a reviewed file leaves the changeset (it got committed, or the source
 * switched): the meter would read `4 / 3`. Intersecting against the list keeps `reviewed`
 * bounded by `total` without having to prune the set on every rescan.
 */
export function computeReviewProgress(
  files: readonly ReviewFile[],
  reviewed: ReadonlySet<string>,
): ReviewProgress {
  let n = 0;
  for (const f of files) if (reviewed.has(reviewFileKey(f))) n++;
  return { reviewed: n, total: files.length, fraction: files.length ? n / files.length : 0 };
}
