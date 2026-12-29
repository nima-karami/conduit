import type { RemoteAction, Resource } from '@conduit/protocol/network/access';
import { FILE_PARTS_AT_ONCE } from '@conduit/workspace/contracts/download';
import type { AppSessionView, SessionView } from '@conduit/workspace/contracts/server-protocol';
import { isInsideAnyRoot } from '@conduit/workspace/path-guard';
import type { HostToWebview, WindowsPtyInfo } from '@conduit/workspace/protocol';
import { DEFAULT_SETTINGS } from '@conduit/workspace/settings';
import type { AgentDefinition, Project } from '@conduit/workspace/types';

export type State = Extract<HostToWebview, { type: 'state' }>;
export interface Shown {
  sessions: SessionView[];
  agents: AgentDefinition[];
  projects: Project[];
  windowsPty?: WindowsPtyInfo | null;
}
export interface Viewer {
  machine: string;
  /** The space of a session, as the Cloud knows it. */
  space(session: string): string | null;
  may(action: RemoteAction, on: Resource): 'owner' | 'filtered' | null;
}

/** What another person sees of a session. A field that is added later stays here until someone puts it in this list. */
function forOthers(s: SessionView): SessionView {
  const folders = [s.home, ...s.roots];
  return {
    id: s.id,
    name: s.name,
    agentId: s.agentId,
    home: s.home,
    roots: s.roots,
    missingRoots: s.missingRoots,
    homeMissing: s.homeMissing,
    worktree: s.worktree,
    status: s.status,
    createdAt: s.createdAt,
    lastActiveAt: s.lastActiveAt,
    busy: s.busy,
    needsAttention: s.needsAttention,
    completedRun: s.completedRun,
    attentionReason: s.attentionReason,
    stuckReason: s.stuckReason,
    completions: s.completions,
    appIcon: s.appIcon,
    // A terminal can stand in a folder that nobody shared.
    cwd: s.cwd !== undefined && isInsideAnyRoot(s.cwd, folders) ? s.cwd : undefined,
    exitCode: s.exitCode,
    runtime: {
      generation: s.runtime.generation,
      spawn: s.runtime.spawn,
      reportedStatus: s.runtime.reportedStatus,
      lastSize: s.runtime.lastSize,
      statusText: s.runtime.statusText,
      blockedStatusText: s.runtime.blockedStatusText,
      finishedMessage: s.runtime.finishedMessage,
    },
  };
}

/** The sessions one client on another device may see, and the projects they show it. */
export function shownSessions(all: Shown, viewer: Viewer) {
  const { machine, may, space } = viewer;
  const seen = new Map<string, 'owner' | 'filtered'>();
  for (const { id } of all.sessions) {
    const files = may('view', { kind: 'session', machine, session: id });
    if (files) seen.set(id, files);
  }
  const projects = new Set<string>();
  const sessions = all.sessions.flatMap((view) => {
    const files = seen.get(view.id);
    if (!files) return [];
    const { openedBy, treeParentId, pendingParent, projectId, ...own } = view;
    const shown: SessionView = files === 'owner' ? own : forOthers(view);
    const opener = openedBy?.sessionId;
    const placed = treeParentId === null || (treeParentId && seen.has(treeParentId));
    // Without the parent that replaced it, the opener would read as the parent.
    const mayName = opener && seen.has(opener) && (treeParentId === undefined || placed);
    if (openedBy && (files === 'owner' || mayName)) shown.openedBy = openedBy;
    if (treeParentId !== undefined && (files === 'owner' || placed))
      shown.treeParentId = treeParentId;
    const next = pendingParent?.parentId;
    if (pendingParent && (files === 'owner' || next === null || (next && seen.has(next))))
      shown.pendingParent =
        files === 'owner' ? pendingParent : { ...pendingParent, byOther: undefined };
    // A session can be shared without the space it is in.
    const shared = space(view.id);
    if (
      projectId &&
      (files === 'owner' || (shared && may('view', { kind: 'space', id: shared })))
    ) {
      shown.projectId = projectId;
      projects.add(projectId);
    }
    return [shown];
  });
  return { sessions, projects };
}

/** `state` for one client on another device: the sessions it may see, and only what belongs to those. */
export function shownState(
  all: Shown,
  viewer: Viewer,
  withRepos: (views: SessionView[]) => AppSessionView[],
): State {
  const { sessions: views, projects } = shownSessions(all, viewer);
  const sessions = withRepos(views);
  return {
    type: 'state',
    sessions,
    sessionsLoaded: true,
    terminalSubmit: true,
    readsAhead: true,
    finds: true,
    quiets: true,
    readsAsked: true,
    fileParts: FILE_PARTS_AT_ONCE,
    windowsPty: all.windowsPty,
    windowFocus: true,
    projects: all.projects
      .filter(({ id }) => projects.has(id))
      .sort((a, b) => a.order - b.order)
      // Its place among those shown: the place among all would tell how many there are.
      .map(({ id, name, space: on }, order) => ({ id, name, order, ...(on ? { space: on } : {}) })),
    // Commands and their arguments are this machine's settings, and so are the agents nobody here is shown.
    agents: all.agents
      .filter(({ id }) => sessions.some(({ agentId }) => agentId === id))
      .map(({ id, label, icon, color, cwdStrategy }) => ({
        id,
        label,
        icon,
        color,
        cwdStrategy,
        command: '',
        args: [],
      })),
    // The message has no form without these. A client keeps its own, so these say nothing about this machine.
    settings: DEFAULT_SETTINGS,
    repos: [],
    launchers: [],
    about: {
      version: '',
      author: '',
      repoUrl: '',
      electronVersion: '',
      nodeVersion: '',
      chromeVersion: '',
      isDev: false,
      e2e: false,
    },
    windowId: 0,
  };
}
