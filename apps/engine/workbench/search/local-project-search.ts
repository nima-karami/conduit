import { gitListedFiles } from '@conduit/git/git-listing';
import { walkFilesAsync } from '@conduit/workspace/file-search';
import { folderKey } from '@conduit/workspace/folder-key';
import type { RepoInfo } from '@conduit/workspace/repo-scan';
import type { Session } from '@conduit/workspace/types';
import { createProjectFileIndex } from '@conduit/workspace/workbench/project-file-index';
import { createRepoFileIndex } from '@conduit/workspace/workbench/repo-file-index';

export type LocalProjectSearch = ReturnType<typeof createLocalProjectSearch>;

/** Shared filesystem work. Windows still choose which sessions and roots they can use. */
export function createLocalProjectSearch(listGit = gitListedFiles, walk = walkFilesAsync) {
  type Scan = {
    signature: string;
    startedAt: number;
    running: boolean;
    result: Promise<RepoInfo[]>;
  };
  let event = 0;
  const scans = new Map<string, Scan>();
  type Uses = { sessions: readonly Session[]; roots: readonly string[] };
  const windows = new Map<symbol, Uses>();
  const repoIndex = createRepoFileIndex({
    async listRepo(root) {
      const listing = await listGit(root);
      if (listing.kind === 'listed') return listing.rels;
      return listing.kind === 'not-repo' ? 'not-repo' : null;
    },
    walkLoose: (root, prune, cap) => walk(root, cap, prune),
  });
  const listing = createProjectFileIndex({ listGit, walk, repoIndex, reposUnder: () => [] });

  function prune() {
    const sessions = new Set<string>();
    const roots = new Set<string>();
    const repos = new Set<string>();
    for (const uses of windows.values()) {
      for (const root of uses.roots) roots.add(folderKey(root));
      for (const session of uses.sessions) {
        sessions.add(session.id);
        for (const repo of session.repos ?? []) repos.add(folderKey(repo.root));
      }
    }
    for (const id of scans.keys()) if (!sessions.has(id)) scans.delete(id);
    repoIndex.retain(roots, repos);
  }

  return {
    open() {
      const who = Symbol();
      const needed = new Map<string, number>();
      return {
        listing,
        repoIndex,
        changed(id: string) {
          needed.set(id, ++event);
        },
        async scan(
          id: string,
          sessionOf: () => Session | undefined,
          run: (s: Session) => Promise<RepoInfo[]>,
        ) {
          while (windows.has(who)) {
            const session = sessionOf();
            if (!session) break;
            const signature = JSON.stringify([
              session.home,
              session.homeMissing,
              session.roots,
              session.missingRoots,
            ]);
            const current = scans.get(id);
            if (current?.signature === signature && current.startedAt >= (needed.get(id) ?? 0))
              return current.result;
            // A read that predates this event cannot answer it. Let it finish before another
            // window starts the replacement, which every request already waiting can reuse.
            if (current?.running) {
              // The scan's own callers have the failure.
              await current.result.catch(() => {});
              continue;
            }
            const next = {
              signature,
              startedAt: event,
              running: true,
              result: Promise.resolve().then(() => run(session)),
            };
            scans.set(id, next);
            void next.result.then(
              () => {
                next.running = false;
              },
              () => {
                if (scans.get(id) === next) scans.delete(id);
              },
            );
            return next.result;
          }
          return [];
        },
        retain(sessions: readonly Session[], roots: readonly string[]) {
          windows.set(who, { sessions, roots });
          const ids = new Set(sessions.map((s) => s.id));
          for (const id of needed.keys()) if (!ids.has(id)) needed.delete(id);
          prune();
        },
        close() {
          windows.delete(who);
          prune();
        },
      };
    },
  };
}
