import { withLocalGitRequest, withRemoteGitRequest } from '@conduit/git/git-exec';
import type { Principal } from '@conduit/protocol/network/access';
import type { WebviewToHost } from '@conduit/workspace/protocol';
import { createWindowSearch, type WindowSearchDeps } from '../search/window-search';
import type { Changes } from './changes';
import { gitMessages } from './messages';
import { contained, resolvedOnce } from './scope';
import { createWindowGit, type WindowGitDeps } from './window-git';

export interface WindowProjectDeps
  extends Omit<WindowGitDeps, 'owner'>,
    Pick<WindowSearchDeps, 'suspect' | 'warn' | 'note' | 'pause' | 'localSearch' | 'linkLog'> {
  /** Whose client this is. */
  person?: string;
  who: Principal | 'local';
  changes: Changes;
  setRepos: WindowSearchDeps['setRepos'];
}
export function createWindowProject(deps: WindowProjectDeps) {
  const d = { ...deps, owner: deps.who === 'local' };
  const request = d.owner ? withLocalGitRequest : withRemoteGitRequest;
  let closed = false;
  const changes = deps.changes.open(d, (key) => search.invalidate(key));
  const git = createWindowGit(d, changes);
  const pendingNotes = new Map<string, Extract<WebviewToHost, { type: 'review:loadNotes' }>>();
  const search = createWindowSearch({
    ...d,
    locate: deps.changes.locate,
    onReposChanged: changes.sync,
    onFirstRepoScan() {
      for (const [root, message] of pendingNotes) {
        if (unscanned(root).length) continue;
        pendingNotes.delete(root);
        void request(() => git.post(message));
      }
    },
    onWatchedPath: changes.watched,
    lostFolders: changes.lost,
    rootReady: changes.ready,
    setLiveRoots: changes.setLive,
  });
  function unscanned(root: string) {
    const resolve = resolvedOnce();
    return d
      .sessions()
      .flatMap(({ id, repos }) =>
        repos === undefined &&
        d
          .roots(id)
          .some(
            (folder) => contained(root, [folder], resolve) || contained(folder, [root], resolve),
          )
          ? [id]
          : [],
      );
  }
  function post(raw: unknown): Promise<void> | null {
    const parsed = gitMessages.safeParse(raw);
    if (!parsed.success) return search.post(raw);
    const message = parsed.data;
    const run = () => git.post(message);
    switch (message.type) {
      case 'review:loadNotes': {
        pendingNotes.delete(message.root);
        const scan = search.waitForFirstRepos(unscanned(message.root), false);
        if (!scan) return run();
        return scan.then((outcome) => {
          if (closed) return;
          if (outcome === 'ready') return run();
          // The client only replays this watch on reconnect. Give it the first successful scan.
          pendingNotes.set(message.root, message);
        });
      }
      case 'review:setNotes':
      case 'review:setMark': {
        const scan = search.waitForFirstRepos(
          unscanned(message.root),
          message.requestId !== undefined,
        );
        return scan
          ? scan.then((outcome) => {
              if (closed) return;
              if (outcome === 'ready') return run();
              if (outcome === 'failed' && message.requestId !== undefined)
                git.reviewScanFailed(message.requestId);
            })
          : run();
      }
      case 'repo:pin':
      case 'repo:unpin':
      case 'repo:context':
      case 'git:switch': {
        const scan = search.waitForFirstRepos([message.sessionId]);
        return scan
          ? scan.then(() => {
              if (!closed) return run();
            })
          : run();
      }
      default:
        return run();
    }
  }
  return {
    calls: {
      gitAction: (arg: Parameters<typeof git.calls.gitAction>[0]) =>
        request(() => git.calls.gitAction(arg)),
    },
    post: (message: unknown) => request(() => post(message)),
    /** What a search over all sessions needs of the folders: their listings, after their repos are known. */
    find: {
      ready: (ids: string[]) => request(() => search.waitForFirstRepos(ids)),
      listing: (root: string) => request(() => search.listing(root)),
    },
    show(ids: string[]) {
      request(() => {
        changes.show(ids);
        search.show(ids);
      });
    },
    sync() {
      request(() => {
        changes.sync();
        search.sync();
      });
    },
    inspection: {
      roots: search.indexRoots,
      refresh: (id: string, root: string) => ({
        ...search.status(id),
        scheduler: changes.background(root),
      }),
    },
    focused: () => request(() => changes.focused()),
    turnEnded: (id: string) => request(() => changes.turnEnded(id)),
    marks: git.marks,
    filterReviewMarks: git.filterReviewMarks,
    filterReviewNotes: git.filterReviewNotes,
    tellReviewNotes: git.tellReviewNotes,
    ownMarks: (...of: Parameters<typeof git.ownMarks>) => request(() => git.ownMarks(...of)),
    close() {
      closed = true;
      pendingNotes.clear();
      search.close();
      git.close();
    },
  };
}
