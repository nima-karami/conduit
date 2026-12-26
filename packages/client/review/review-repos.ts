import type { GitFailure } from '@conduit/protocol/git';
import { plural } from '@conduit/ui/count';
import { folderKey } from '@conduit/workspace/folder-key';
import type { ChangeDTO, RepoChanges } from '@conduit/workspace/protocol';
import type { RepoInfo, RepoTag } from '@conduit/workspace/repo-scan';
import type { GitInfo } from '@conduit/workspace/types';
import type { ReviewSource } from '../editor/docs';
import { joinPath } from '../files/file-tree';
import { bulkPaths } from '../source-control/changes-actions';
import type { BulkTarget } from '../source-control/git-intent';
import { repoBaseName, repoLabel } from '../source-control/repo-display';
import { inScope, type ReviewScope } from './review-scope';

/**
 * Review's own notes artifact, hidden from Review's own change list (spec §2 Lane F). `.conduit/`
 * is gitignored in Conduit itself but not necessarily in the repo being reviewed, so without this
 * a note makes review-notes.json appear as a change inside the very review that produced it — and
 * grow with every note. The Changes panel still lists it: it is a real file the user may want to
 * commit or gitignore, and that decision belongs there, not here.
 */
const NOTES_ARTIFACT_PATH = '.conduit/review-notes.json';
export type ReviewFile = ChangeDTO & { repoRoot: string };

export function reviewFileKey(f: Pick<ReviewFile, 'repoRoot' | 'path'>): string {
  return joinPath(f.repoRoot, f.path);
}

export function cardDomKey(root: string, path: string): string {
  return `${folderKey(root)}\0${path}`;
}

export function findRepo<T extends { root: string }>(
  repos: readonly T[],
  root: string,
): T | undefined {
  const key = folderKey(root);
  return repos.find((r) => folderKey(r.root) === key);
}

/** Spec 2026-09-23-mf-review §2.1: a commit/range root is honoured even outside reviewRepos. */
export function resolveReviewRepo(
  source: ReviewSource | undefined,
  reviewRepos: readonly { root: string }[],
  fallbackRoot: string | undefined,
): string | null {
  if (source?.kind === 'patch') return '';
  if (source && source.kind !== 'working') return source.repoRoot ?? fallbackRoot ?? null;
  const matched =
    source?.repoRoot === undefined ? undefined : findRepo(reviewRepos, source.repoRoot);
  if (matched) return matched.root;
  return reviewRepos.length >= 2 ? null : (reviewRepos[0]?.root ?? fallbackRoot ?? null);
}

/** The spec §4 "repo leaves" trigger. */
export function isStaleWorkingRoot(
  source: ReviewSource | undefined,
  reviewRepos: readonly { root: string }[],
): boolean {
  return (
    source?.kind === 'working' &&
    source.repoRoot !== undefined &&
    !findRepo(reviewRepos, source.repoRoot)
  );
}

export function reviewViewKey(sourceKey: string, resolvedRoot: string | null): string {
  return `${sourceKey}\0${resolvedRoot ?? '*'}`;
}

function dedupeReviewPaths<T extends { path: string }>(files: readonly T[]): T[] {
  const seen = new Set<string>();
  const out: T[] = [];
  for (const f of files) {
    if (f.path === NOTES_ARTIFACT_PATH || seen.has(f.path)) continue;
    seen.add(f.path);
    out.push(f);
  }
  return out;
}

/** The repos a resolved review root covers: all of them for All repos (`null`). */
export function pickRepos<T extends { root: string }>(
  repos: readonly T[],
  root: string | null,
): T[] {
  return root === null ? [...repos] : [findRepo(repos, root)].filter((r) => r !== undefined);
}

export function workingReviewFiles(
  repos: readonly RepoChanges[],
  root: string | null,
): ReviewFile[] {
  return pickRepos(repos, root).flatMap((r) => tagReviewFiles(r.changes, r.root));
}

export function tagReviewFiles<T extends { path: string }>(
  files: readonly T[],
  root: string,
): (T & { repoRoot: string })[] {
  return dedupeReviewPaths(files).map((f) => ({ ...f, repoRoot: root }));
}

export interface ReviewGroup {
  root: string;
  name: string;
  tag: RepoTag;
  sub?: string;
  branch?: string;
  files: ReviewFile[];
  reviewed: number;
}

/** `repoGit` is the session's live per-repo git state: a changes reply is a snapshot that can
 *  predate it, and nothing re-sends one when only HEAD moves. */
export function groupReviewFiles(
  files: readonly ReviewFile[],
  repos: readonly RepoChanges[],
  reviewed: ReadonlySet<string>,
  repoGit: Readonly<Record<string, GitInfo>> | undefined,
): ReviewGroup[] {
  const groups: ReviewGroup[] = [];
  for (const r of repos) {
    const key = folderKey(r.root);
    const own = files.filter((f) => folderKey(f.repoRoot) === key);
    if (own.length === 0) continue;
    const git = repoGit?.[r.root];
    groups.push({
      root: r.root,
      name: r.name,
      tag: r.tag,
      ...(r.sub === undefined ? {} : { sub: r.sub }),
      ...(git?.kind === 'branch' && git.branch !== undefined ? { branch: git.branch } : {}),
      files: own,
      reviewed: own.filter((f) => reviewed.has(reviewFileKey(f))).length,
    });
  }
  return groups;
}

/** The raw git sides Review's bulk actions act on: every change it lists, before scope and file
 *  filter narrow the list. An MM path keeps both sides. */
export function reviewBulkChanges(changes: readonly ChangeDTO[]): ChangeDTO[] {
  return changes.filter((c) => c.path !== NOTES_ARTIFACT_PATH);
}

/** Every repo with a listed change on that git side (either side when `staged` is omitted), with
 *  exactly those paths — never the listed groups, which scope and file filter narrow. Review's
 *  bar and the navigator's kebab share it. */
export function reviewBulkTargets(
  repoChanges: readonly RepoChanges[],
  staged?: boolean,
): Required<BulkTarget>[] {
  return repoChanges.flatMap((r) => {
    const paths = bulkPaths(
      reviewBulkChanges(r.changes).filter((c) => staged === undefined || c.staged === staged),
    );
    return paths.length === 0 ? [] : [{ root: r.root, paths }];
  });
}

/** undefined = repo changes have not arrived yet, distinct from [] (nothing to review). */
export function reviewRepoChangesFor(
  repos: readonly RepoInfo[] | undefined,
  repoChanges: readonly RepoChanges[] | undefined,
): RepoChanges[] | undefined {
  if (repos === undefined) return undefined;
  if (repos.length === 0) return [];
  return repoChanges && [...repoChanges];
}

export interface RepoChipRow {
  root: string | null;
  label: string;
  checked: boolean;
  hint?: string;
}

// Scope-filter BEFORE deduping: git status emits a `MM` path's staged entry first, so deduping
// first would hide the path from the Unstaged count.
function chipHint(changes: readonly ChangeDTO[] | undefined, scope: ReviewScope): string {
  if (changes === undefined) return '…';
  const n = dedupeReviewPaths(changes.filter((c) => inScope(c, scope))).length;
  return n > 0 ? plural(n, 'file') : 'clean';
}

export function repoChipRows(
  reviewRepos: readonly RepoInfo[],
  repoChanges: readonly RepoChanges[] | undefined,
  resolved: string | null,
  scope: ReviewScope,
): RepoChipRow[] {
  const resolvedKey = resolved === null ? null : folderKey(resolved);
  return [
    { root: null, label: 'All repos', checked: resolved === null },
    ...reviewRepos.map((repo) => ({
      root: repo.root,
      label: repoLabel(repo, reviewRepos),
      checked: folderKey(repo.root) === resolvedKey,
      hint: chipHint(
        repoChanges === undefined ? undefined : (findRepo(repoChanges, repo.root)?.changes ?? []),
        scope,
      ),
    })),
  ];
}

export function repoChipLabel(reviewRepos: readonly RepoInfo[], resolved: string | null): string {
  if (resolved === null) return 'All repos';
  const repo = findRepo(reviewRepos, resolved);
  return repo ? repoLabel(repo, reviewRepos) : repoBaseName(resolved);
}

export function repoDisplayPath(r: Pick<RepoChanges, 'root' | 'sub'>): string {
  return r.sub ?? r.root;
}

/** The root a git request from Review names: one the source carries, else the resolved review
 *  repo — for an unstamped commit/range that is `fallbackRoot`. With no detected repo nothing is
 *  sent: the host reads an unrooted request against the session's git root, and it would reject a
 *  cwd that is not a repo top-level. */
export function reviewRequestRoot(
  source: ReviewSource | undefined,
  reviewRepos: readonly { root: string }[],
  fallbackRoot: string | undefined,
): string | undefined {
  if (source?.kind === 'patch') return undefined;
  if (source && source.kind !== 'working' && source.repoRoot !== undefined) return source.repoRoot;
  if (reviewRepos.length === 0) return undefined;
  return resolveReviewRepo(source, reviewRepos, fallbackRoot) ?? undefined;
}

/** Why a working tree with no files to show has none. "Clean" is only true of a read that
 *  happened. */
export function emptyTreeRead(
  repos: readonly RepoChanges[] | undefined,
):
  | { state: 'loading' }
  | { state: 'clean' }
  | { state: 'failed'; failure: GitFailure; roots: string[] } {
  const failed = (repos ?? []).filter((r) => r.error);
  const [first] = failed;
  if (first?.error)
    return { state: 'failed', failure: first.error, roots: failed.map((r) => r.root) };
  if (repos === undefined || repos.some((r) => r.refreshedAt === 0)) return { state: 'loading' };
  return { state: 'clean' };
}
