import type { Principal } from '@conduit/protocol/network/access';
import {
  type AppSessionOverlay,
  type AppSessionView,
  mergeAppOverlay,
  type SessionView,
} from '@conduit/workspace/contracts/server-protocol';
import type { HostToWebview } from '@conduit/workspace/protocol';
import { repoForPath } from '@conduit/workspace/workbench/active-repo';
import { AppSessionStore } from '@conduit/workspace/workbench/app-session-store';
import { z } from 'zod';
import { gitArguments } from './files/file-arguments';
import type { Changes } from './git/changes';
import { gitMessages } from './git/messages';
import type { ReviewNotes } from './git/review';
import type { WindowScope } from './git/scope';
import { createWindowProject, type WindowProjectDeps } from './git/window-project';
import type { Pause, ProjectInspection } from './inspection';
import { type ClientPart, parsed, typeOf } from './part';
import type { LocalProjectSearch } from './search/local-project-search';
import { searchMessages } from './search/messages';

export interface LocalProject {
  repos(sessions: Record<string, AppSessionOverlay>): void;
  onFocus?(run: () => void): void;
  inspect?(project: ProjectInspection): void;
  pause?: Pause;
}

export interface LocalPinStore {
  get(id: string): string | undefined;
  set(id: string, root?: string): void;
}

/** Windows can be opened after a pin, or finish their first scan after it was chosen. */
export function createLocalPins(saved?: LocalPinStore) {
  const pins = new Map<string, string>();
  const stores = new Set<AppSessionStore>();
  const get = (id: string) => (saved ? saved.get(id) : pins.get(id));
  function apply(store: AppSessionStore, id: string) {
    const root = get(id);
    if (!root) store.unpinRepo(id);
    else if (store.get(id)?.repos?.some((r) => r.root === root)) store.pinRepo(id, root);
  }
  function set(id: string, root?: string) {
    if (saved) saved.set(id, root);
    else if (root) pins.set(id, root);
    else pins.delete(id);
    for (const store of stores) apply(store, id);
  }
  return { stores, get, set, apply };
}

type Marks = Extract<HostToWebview, { type: 'review:marks' }>['repos'];
export interface ProjectPart extends ClientPart {
  /** These sessions, each with the repositories in it as this client chose them. */
  withRepos(views: SessionView[]): AppSessionView[];
  /** The sessions whose changes are on this client's screen. */
  show(ids: string[]): Promise<void>;
  /** Something about a session changed, which happens several times a second while agents work. */
  changed(): void;
  accessChanged(): void;
  /** Runs when a repository in one of the sessions changed. */
  onChange(listener: () => void): () => void;
  tellMarks(repos: Marks): void;
  tellReviewNotes(message: ReviewNotes): void;
  /** The sessions with their repositories, and how their folders are listed. */
  sources(): ProjectSources;
}

export type ProjectSources = ReturnType<typeof createWindowProject>['find'] & {
  sessions: AppSessionView[];
};

const visible = z.strictObject({ type: z.literal('visible'), ids: z.array(z.string()) });
const TYPES = new Set<unknown>(
  [...gitMessages.options, ...searchMessages.options].map((option) => option.shape.type.value),
);

/**
 * Git, the search and the project's files, for one client. All of it is made at the first message that needs it: it
 * scans and watches the folders of the sessions.
 */
export function createProjectPart(
  d: Pick<WindowScope, 'roots' | 'allow' | 'emit'> & {
    who: Principal | 'local';
    userData: string;
    changes: Changes;
    pins?: ReturnType<typeof createLocalPins>;
    localSearch?: LocalProjectSearch;
    desktop?: LocalProject;
    /** The sessions this client may see, as they are now. */
    views(): SessionView[];
    /** For what is made for this client alone, so nobody has to check it. */
    later(
      make: () => HostToWebview | null,
      type: HostToWebview['type'],
      about?: HostToWebview,
    ): void;
    /** Tells every client about these marks. */
    marked(repos: Marks): void;
    reviewOwner(): boolean;
    savedNotes(message: ReviewNotes): void;
    suspect(session: string, folder: string): void;
    warn(message: string): void;
    note?: WindowProjectDeps['note'];
    linkLog?: WindowProjectDeps['linkLog'];
  },
): ProjectPart {
  const store = new AppSessionStore();
  const { pins, desktop } = d;
  if (desktop) store.onChange(() => desktop.repos(store.repoSnapshot()));
  let project: ReturnType<typeof createWindowProject> | undefined;
  let hadSessions = false;

  function theirs(repos: Marks): Marks {
    return repos.flatMap(({ root, marks }) => {
      const shown = project?.filterReviewMarks(root, marks);
      return shown ? [{ root, marks: shown }] : [];
    });
  }
  // Each replaces what was told of its repository before, so they leave in order.
  let telling = Promise.resolve();
  function tell(marks: () => Marks) {
    const from = project;
    if (!from) return;
    telling = telling
      .then(async () => {
        const known = await Promise.all(
          theirs(marks()).map(async ({ root, marks }) => ({
            root,
            marks: await from.ownMarks(root, marks),
          })),
        );
        d.later(() => {
          if (d.who !== 'local' && !d.views().length) return null;
          const mine = theirs(known.map(({ root, marks }) => ({ root, marks: [...marks()] })));
          return { type: 'review:marks', repos: mine, writeResults: true };
        }, 'review:marks');
      })
      .catch(() => d.warn('review marks not sent'));
  }
  const tellMarks = (repos: Marks) => tell(() => repos);

  function emit(message: HostToWebview) {
    if (message.type === 'review:marks') d.marked(message.repos);
    else if (message.type === 'review:notes')
      d.later(() => project?.filterReviewNotes(message) ?? null, message.type);
    else if (message.type === 'review:writeResult') {
      telling = telling.then(() => d.emit(message));
    }
    // It names no session or folder, so a check couldn't tell whose it is.
    else if (message.type === 'fileIndexChanged') d.later(() => message, message.type, message);
    else d.emit(message);
  }

  function apply(views: SessionView[]) {
    const first = !hadSessions && views.length > 0;
    hadSessions = views.length > 0;
    const diffs = store.applyServer(views);
    if (!project) return;
    for (const diff of diffs) {
      if (diff.kind === 'turnEnded') {
        project.turnEnded(diff.sessionId);
        continue;
      }
      if (diff.kind === 'removed') pins?.set(diff.sessionId);
      const session = store.get(diff.sessionId);
      if (diff.cwdChanged && session?.cwd)
        store.setAutoRepo(session.id, repoForPath(session.repos ?? [], session.cwd));
    }
    if (diffs.some(({ kind }) => kind !== 'turnEnded')) project.sync();
    if (first && d.who !== 'local') tell(project.marks);
  }

  function open() {
    if (project) return project;
    apply(d.views());
    pins?.stores.add(store);
    project = createWindowProject({
      pause: desktop?.pause,
      ...d,
      // Remote devices share a person's quota. Local windows share the machine's pool.
      person: d.who === 'local' ? undefined : d.who.person,
      emit,
      sessions: () => store.list(),
      setRepos(id, repos) {
        const previous = pins?.get(id);
        const changed = store.setRepos(id, repos);
        if (previous && !repos.some((repo) => repo.root === previous)) pins?.set(id);
        else pins?.apply(store, id);
        if (changed && project && d.who !== 'local' && d.reviewOwner()) tell(project.marks);
        return changed;
      },
      mergeRepoGit: (rows) => store.mergeRepoGit(rows),
      setAutoRepo: (id, root) => store.setAutoRepo(id, root),
      pinRepo: (id, root) => (pins ? pins.set(id, root) : store.pinRepo(id, root)),
      unpinRepo: (id) => (pins ? pins.set(id) : store.unpinRepo(id)),
    });
    desktop?.onFocus?.(project.focused);
    desktop?.inspect?.(project.inspection);
    project.sync();
    // Read in there: a file that can't be read must not keep the project closed.
    tell(project.marks);
    return project;
  }

  function show(ids: string[]) {
    const existing = project;
    const active = open();
    active.show(ids);
    if (existing && desktop) {
      desktop.repos(store.repoSnapshot());
      tell(active.marks);
    }
    return telling;
  }

  return {
    post(message) {
      const type = typeOf(message);
      if (type === 'visible') return show(parsed(visible, message).ids);
      if (!TYPES.has(type)) return null;
      const done = open().post(message);
      return (type === 'review:setMark' || type === 'review:setNotes') && done
        ? done.then(() => telling)
        : done;
    },
    call(name, args) {
      if (name !== 'gitAction') return null;
      const [request] = parsed(gitArguments, args);
      return open().calls.gitAction(request);
    },
    withRepos(views) {
      if (!project) return views.map((view) => mergeAppOverlay(view, undefined));
      apply(views);
      return store.list();
    },
    show,
    sources() {
      const { find } = open();
      apply(d.views());
      return { ...find, sessions: store.list() };
    },
    changed() {
      if (project) apply(d.views());
    },
    accessChanged() {
      if (!project) return;
      apply(d.views());
      // Also when the sessions are the same: what may be read of them can have changed.
      project.sync();
    },
    onChange: (listener) => store.onChange(listener),
    tellMarks,
    tellReviewNotes: (message) => project?.tellReviewNotes(message),
    close() {
      pins?.stores.delete(store);
      project?.close();
    },
  };
}
