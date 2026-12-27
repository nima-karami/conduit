import { setImmediate } from 'node:timers/promises';
import type { GitListing } from '@conduit/git/git-listing';
import { folderKey } from '@conduit/workspace/folder-key';
import { isOnItsWay } from '@conduit/workspace/on-its-way';
import type { IndexedFile } from '@conduit/workspace/path-resolve';
import type { IndexScope, SearchHit } from '@conduit/workspace/protocol';
import { FILE_INDEX_TTL_MS } from '@conduit/workspace/workbench/file-index-ttl';
import { ExpiringCache } from './expiring-cache';
import { LOOSE_FILE_CAP, type RepoFileIndex } from './repo-file-index';

// The project file index behind quick open, find in files, path links and the TS source index.
// See docs/specs/2026-10-16-multi-repo-tracking.md §2 (Search) and the plan's Contracts.

export interface ProjectFileIndexMeta {
  files: IndexedFile[];
  /** The capped walk hit its cap. */
  capped: boolean;
  /** The repos a non-git root's index was built from (repoSetOf), null otherwise, so the TS
   *  index can tell when it is out of date. */
  repoSet: string | null;
  /** Forward-slashed roots this index lists completely: a git root whose `ls-files` answered,
   *  or each repo of a non-git root's build that did (RepoFileIndexBuild.coveredRepos). A walk
   *  never counts. Path links answer "not there" from these alone (plan
   *  2026-10-16-terminal-path-links T3.4). */
  covered: string[];
}

export interface ProjectFileIndexDeps {
  listGit(root: string): Promise<GitListing>;
  walk(root: string, cap: number): Promise<SearchHit[]>;
  repoIndex: Pick<RepoFileIndex, 'build'>;
  reposUnder(rootKey: string): readonly { key: string; root: string }[];
  /** A root's listing outgrew the buffer. Called once per root: it recurs on every build, and
   *  the walk it falls back to ignores .gitignore, so the search results change shape. */
  onTruncated?(root: string): void;
  clock?: () => number;
}

/** The repos a non-git root's index was built from, as a comparable string. */
export const repoSetOf = (repos: readonly { key: string }[]) => repos.map((r) => r.key).join('\n');

export type ProjectFileIndexFn = (
  root: string,
  opts?: {
    fresh?: boolean;
    scope?: IndexScope;
    repos?: ReturnType<ProjectFileIndexDeps['reposUnder']>;
  },
) => Promise<ProjectFileIndexMeta>;

/** Build (or reuse, within the TTL) the project file index for `root`: `git ls-files` for a git
 *  root; for a non-git root, its registered repos' listings plus the loose files outside them
 *  (apps/desktop/main/workbench/repo-file-index.ts); with scope 'everything', or when git did not list a git root, the
 *  capped walk that ignores .gitignore. */
export function createProjectFileIndex(deps: ProjectFileIndexDeps): ProjectFileIndexFn {
  const clock = deps.clock ?? Date.now;
  const cache = new ExpiringCache<string, ProjectFileIndexMeta & { at: number }>({
    ttlMs: FILE_INDEX_TTL_MS,
    maxEntries: 64,
    maxBytes: 32 * 1024 * 1024,
    sizeOf: (entry) =>
      entry.files.reduce((bytes, file) => bytes + (file.rel.length + file.abs.length) * 2 + 96, 0),
    clock,
  });
  const reportedTruncated = new Set<string>();
  // A non-fresh build that started before a fresh one can finish after it; writing then would put
  // the pre-change listing back over the fresh one for a whole TTL (review r3).
  let builds = 0;
  const writtenGen = new Map<string, number>();
  const keep = (key: string, gen: number, meta: ProjectFileIndexMeta): ProjectFileIndexMeta => {
    if ((writtenGen.get(key) ?? 0) > gen) return meta;
    writtenGen.set(key, gen);
    cache.set(key, { ...meta, at: clock() });
    return meta;
  };

  const build = async (
    root: string,
    opts: NonNullable<Parameters<ProjectFileIndexFn>[1]>,
    cacheKey: string,
  ): Promise<ProjectFileIndexMeta> => {
    builds += 1;
    const gen = builds;
    const listing = await deps.listGit(root);
    if (listing.kind === 'listed') {
      const files: IndexedFile[] = [];
      for (const rel of listing.rels) {
        if (files.length && files.length % 2048 === 0) await setImmediate();
        if (!isOnItsWay(rel)) files.push({ rel, abs: `${root}/${rel}` });
      }
      return keep(cacheKey, gen, {
        files,
        capped: false,
        repoSet: null,
        covered: [root.replace(/\\/g, '/')],
      });
    }
    if (listing.kind === 'truncated' && !reportedTruncated.has(root)) {
      reportedTruncated.add(root);
      deps.onTruncated?.(root);
    }
    if (listing.kind !== 'not-repo' || opts.scope === 'everything') {
      // The cap is generous because this walk used to back the TS source index too, and the
      // search-sized default truncated deep source directories out of it. A listing git could
      // not give is cached for the TTL like any other: a repeatable failure (a listing past the
      // buffer, a timeout on a huge tree) would otherwise re-spawn git and re-walk on every ask
      // (search-scope review r2 SF3).
      const files = (await deps.walk(root, LOOSE_FILE_CAP)).map((h) => ({
        rel: h.rel,
        abs: h.abs.replace(/\\/g, '/'),
      }));
      return keep(cacheKey, gen, {
        files,
        capped: files.length >= LOOSE_FILE_CAP,
        repoSet: null,
        covered: [],
      });
    }
    const repos = opts.repos ?? deps.reposUnder(folderKey(root));
    const built = await deps.repoIndex.build(root, repos);
    return keep(cacheKey, gen, {
      files: built.files,
      capped: false,
      repoSet: repoSetOf(repos),
      covered: built.coveredRepos,
    });
  };

  // A burst of asks after the TTL lapsed would otherwise build once per ask, all at once (review
  // r2 stress: a 50-resolve path-link burst).
  const inFlight = new Map<string, Promise<ProjectFileIndexMeta>>();

  return async (root, opts = {}) => {
    const cacheKey = `${root}\0${opts.scope ?? 'tracked'}\0${opts.repos ? repoSetOf(opts.repos) : ''}`;
    const cached = cache.get(cacheKey);
    // An incremental index is triggered BY a filesystem change, so serving it the TTL cache — or
    // a build that started before the change — would hand back exactly the pre-change listing it
    // was called to notice. It still WRITES the cache, so the refresh is shared with whatever
    // asks next.
    if (!opts.fresh) {
      if (cached && clock() - cached.at < FILE_INDEX_TTL_MS) return cached;
      const pending = inFlight.get(cacheKey);
      if (pending) return pending;
    }
    const p = build(root, opts, cacheKey);
    inFlight.set(cacheKey, p);
    const forget = () => {
      if (inFlight.get(cacheKey) === p) inFlight.delete(cacheKey);
    };
    p.then(forget, forget);
    return p;
  };
}
