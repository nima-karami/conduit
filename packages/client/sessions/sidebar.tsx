import { resolveAgentIcon } from '@conduit/workspace/agent-icon';
import type { AgentNode } from '@conduit/workspace/agent-node';
import {
  type AgentTreeGroup,
  type AgentTreeModel,
  buildAgentTree,
  buildSpaceRows,
  revealActive,
  type SpaceRowModel,
  sessionTreeParent,
} from '@conduit/workspace/agent-tree';
import type { McpNotConnected, McpSessionBadge } from '@conduit/workspace/conduit-mcp/ui-types';
import { split } from '@conduit/workspace/contracts/machine-id';
import { normalizeProjectName, renamedProjectName } from '@conduit/workspace/project-name';
import {
  type AgentGroupKey,
  type AgentState,
  agentRowStatusText,
  type SidebarUiState,
  type SpaceSelection,
} from '@conduit/workspace/sidebar-state';
import {
  agentKindOf,
  effectiveAgentsView,
  hasAgentFilters,
  machineGroupKey,
  viewSpaceRows,
} from '@conduit/workspace/sidebar-view';
import { wouldCreateTreeCycle } from '@conduit/workspace/tree-cycle';
import type { AgentDefinition, Project, Session } from '@conduit/workspace/types';
import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { post } from '../bridge';
import type { ConfirmState } from '../components/confirm-dialog';
import { ContextMenu, type MenuItem, type MenuState } from '../components/context-menu';
import { EmptyState } from '../components/empty-state';
import { useRemovable } from '../components/row-removal';
import { requestHost } from '../host-request';
import { IconClose, IconPencil, IconPlus, IconSearch, IconTrash } from '../icons';
import { MACHINES_STR } from '../machines/machines-strings';
import { MCP_STR } from '../messages/conduit-mcp-strings';
import { useDisplayHandle } from '../messages/display-handle';
import { cardMcpStatus } from '../messages/mcp-card-status';
import { useMovingRows } from '../motion/moving-rows';
import { useSlidingFill } from '../motion/sliding-fill';
import { pushToast } from '../overlays/toast-store';
import { type MoveSession, moveToProject, projectAnnouncer } from '../project-announcer';
import type { RefusalChipData } from '../requests/refusal-chip';
import { computeWindow } from '../review/review-window';
import { focusOpened, isMouseClick } from '../shell/dashboard-pointer-focus';
import { type MoveGrip, panelMoveDragProps } from '../shell/panel-move-grip';
import { ViewMenu } from '../shell/view-menu';
import { buildAgentsPaneMenu } from '../sort-filter-menu';
import { type Rect, triggerMenu } from '../workbench/menu-position';
import { sessionAgentLabel } from './agent-label';
import { agentRowTooltip } from './agent-row-tooltip';
import { type DirectoryAgent, withParentElsewhere } from './directory-agents';
import { moveAgents } from './move-agents';
import { MOVE_STR } from './move-strings';
import {
  AgentGroupHeader,
  type MenuAt,
  type SpaceDropHandlers,
  SpaceRow,
} from './project-group-header';
import {
  closableSessionIds,
  controlReason,
  type RemoteOf,
  sessionRestrictions,
  unavailable,
} from './session-access';
import { AgentRow, RenameInput } from './session-card';
import { deleteProjectDialog, sessionMatchesFilter } from './session-groups';
import {
  applyRowClick,
  descendantIds,
  NO_SELECTION,
  pruneSelection,
  type RowMenuScope,
  type RowSelection,
  selectPlain,
} from './sidebar-selection';
import { SIDEBAR_STR } from './sidebar-strings';
import { useSidebarTreeState } from './sidebar-tree-state';
import { agentViewCounts, buildAgentsViewMenu, buildSpacesViewMenu } from './sidebar-view-menu';
import { staleSessionIds } from './stale-sessions';
import { useStillWhilePressed } from './use-still-while-pressed';
import type { Withheld } from './withheld';

const GROUP_NAV = 'group:';
const groupNavId = (g: AgentGroupKey) => `${GROUP_NAV}${g}`;
const isGroupNavId = (id: string) => id.startsWith(GROUP_NAV);
const spaceIdOf = ({ dataset }: HTMLElement) => dataset.spaceId ?? null;
const navIdOf = ({ dataset }: HTMLElement) =>
  dataset.sessionid ?? (dataset.agentGroup ? GROUP_NAV + dataset.agentGroup : null);

/** One rendered local row of the flattened, unfolded forest: the pointer and keyboard order. */
interface FlatRow {
  id: string;
}

type TreeItem =
  | { kind: 'group'; key: AgentGroupKey; navId: string; group: AgentTreeGroup }
  | { kind: 'row'; key: string; navId: string; row: FlatRow; group: AgentGroupKey };

const WINDOW_THRESHOLD = 100;
/** The CSS gap between rows of the tree; the window's height estimate adds it. */
const ROW_GAP = 2;
const EMPTY_MEASUREMENTS = new Map<number, number>();

/** Depth-first over each unfolded group, iteratively: ancestry comes from persisted, possibly
 *  malformed records. */
function flattenGroup(model: AgentTreeModel, rootIds: readonly string[]): FlatRow[] {
  const out: FlatRow[] = [];
  const stack: FlatRow[] = rootIds.map((id) => ({ id })).reverse();
  while (stack.length > 0) {
    const curr = stack.pop();
    if (!curr) break;
    const row = model.rows[curr.id];
    if (!row) continue;
    out.push(curr);
    if (row.folded) continue;
    for (let i = row.childIds.length - 1; i >= 0; i--) stack.push({ id: row.childIds[i] });
  }
  return out;
}

/**
 * One shared clock for every age label (spec §4): it wakes at the next minute boundary of any
 * visible age, never per row, and never remounts a terminal.
 */
function useAgeClock(sinces: readonly number[]): number {
  const [now, setNow] = useState(() => Date.now());
  const key = sinces.join(',');
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const schedule = () => {
      const t = Date.now();
      let wait = 60_000;
      for (const since of key ? key.split(',').map(Number) : []) {
        const into = (t - since) % 60_000;
        if (into >= 0) wait = Math.min(wait, 60_000 - into);
      }
      timer = setTimeout(
        () => {
          setNow(Date.now());
          schedule();
        },
        Math.max(1_000, wait),
      );
    };
    setNow(Date.now());
    schedule();
    return () => clearTimeout(timer);
  }, [key]);
  return now;
}

/** Keeps a repeated announcement distinct, so a live region speaks it again. */
const ZWSP = String.fromCharCode(0x200b);
const SPACE_KEY_ALL = 'all';
const SPACE_KEY_NONE = 'no-space';

function selectionKey(sel: SpaceSelection): string {
  return sel.kind === 'all' ? SPACE_KEY_ALL : sel.kind === 'none' ? SPACE_KEY_NONE : sel.projectId;
}

function selectionOf(row: SpaceRowModel): SpaceSelection {
  if (row.key === SPACE_KEY_ALL) return { kind: 'all' };
  if (row.projectId === null) return { kind: 'none' };
  return { kind: 'space', projectId: row.projectId };
}

const cssId = (id: string) =>
  typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(id) : id.replace(/["\\]/g, '\\$&');

export function Sidebar({
  sessions,
  projects,
  agents,
  activeId,
  onSelect,
  onNew,
  onKill,
  remoteOf,
  onCloseAll,
  onCloseAllStale,
  onRename,
  onRelaunch,
  onContextMenu,
  onRowMenu,
  mcpBadges,
  refusalsBySession,
  onRefusalClick,
  mcpNotConnected,
  mcpEnabled,
  renamingId,
  onSetRenaming,
  onSessionDragEnd,
  moveGrip,
  windowCount,
  onNewInProject,
  onConfirm,
  sessionsLoaded = true,
  startInCenter = false,
  directoryAgents,
  thisMachine = null,
  onSelectDirectory,
  onMoveSession,
  onWithheld,
  externalTreeParentIds,
  expandTreeParent,
}: {
  /** This window's sessions; the tree orders them, so the incoming order is not used. */
  sessions: Session[];
  expandTreeParent?: (id: string) => void;
  externalTreeParentIds?: readonly string[];
  projects: Project[];
  /** Open windows; the delete copy can only count this window's sessions (spec D13). */
  windowCount: number;
  onNewInProject: (projectId: string | null) => void;
  onConfirm: (c: ConfirmState) => void;
  /** False until the first authoritative snapshot: the list shows a placeholder, never a
   *  first-run flash (spec §9 Hydrating). */
  sessionsLoaded?: boolean;
  /** The centre already holds the way to start the first agent. */
  startInCenter?: boolean;
  agents: AgentDefinition[];
  activeId: string | undefined;
  onSelect: (id: string) => void;
  onNew: () => void;
  onKill: (id: string) => void;
  remoteOf?: RemoteOf;
  onCloseAll: () => void;
  onCloseAllStale: () => void;
  onRename: (id: string, name: string) => void;
  onRelaunch: (id: string) => void;
  /** `scope` carries the multi-selection and the row's subagents, so the menu can act on them. */
  onContextMenu?: (e: React.MouseEvent, session: Session, scope: RowMenuScope) => void;
  /** Shift+F10 / the Menu key on a row: the same menu, anchored to the row. */
  onRowMenu?: (session: Session, at: { anchor: Rect; keyboard: true }, scope: RowMenuScope) => void;
  /** Messaging state by session id, for the row tooltip (conduit-mcp spec §8). */
  mcpBadges: Readonly<Record<string, McpSessionBadge>>;
  refusalsBySession?: Readonly<Record<string, RefusalChipData>>;
  onRefusalClick?: (sessionId: string, latest: RefusalChipData['latest']) => void;
  /** Sessions whose agent CLI never reached the host, by session id (mcp-install spec §2.5). */
  mcpNotConnected: Readonly<Record<string, McpNotConnected>>;
  mcpEnabled: boolean;
  renamingId?: string;
  onSetRenaming: (id: string | null) => void;
  // Cross-window drag (multi-window Slice C): a row's dragend with the drop's global SCREEN
  // coords. The host hit-tests them — another window → move, empty desktop → tear out, this
  // window → no-op. A drop on a Space row is handled here as well.
  onSessionDragEnd?: (sessionId: string, screenX: number, screenY: number) => void;
  // The panel is rendered barless, so the Spaces header doubles as the panel-move drag surface.
  moveGrip?: MoveGrip;
  directoryAgents?: readonly DirectoryAgent[];
  thisMachine?: string | null;
  onSelectDirectory?: (id: string) => void;
  onMoveSession: MoveSession;
  /** The person asks about an agent that its space's people don't see yet. */
  onWithheld?: (session: string) => void;
}) {
  const tree = useSidebarTreeState();
  const { ui, runtime, askSessionIds, bindings, updateUi, reportVisibleIds } = tree;
  const { agentsView, spacesView, setAgentsView, setSpacesView } = tree;
  const baseId = useId();
  const filterId = `${baseId}-filter`;
  const treeRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLButtonElement>(null);
  const filterRef = useRef<HTMLInputElement>(null);
  const newAgentRef = useRef<HTMLButtonElement>(null);
  const spacesRef = useRef<HTMLDivElement>(null);
  useSlidingFill(spacesRef, '.space--on');

  const [filter, setFilter] = useState('');
  const [filterOpen, setFilterOpen] = useState(false);
  const [menu, setMenu] = useState<MenuState | null>(null);
  // Renderer-only multi-selection (CON-167); never persisted.
  const [selection, setSelection] = useState<RowSelection>(NO_SELECTION);
  const previousActiveRow = useRef<string | undefined>(undefined);
  useEffect(() => {
    const previous = previousActiveRow.current;
    previousActiveRow.current = activeId;
    if (previous === undefined || previous === activeId) return;
    // An isolated active-row pick follows navigation. A range still belongs to the user.
    setSelection((current) =>
      current.ids.length === 1 && current.ids[0] === previous ? NO_SELECTION : current,
    );
  }, [activeId]);
  useEffect(() => {
    const open = menu;
    return () => open?.onClosed?.();
  }, [menu]);

  // ---- Spaces -------------------------------------------------------------------------------
  const [renamingProjectId, setRenamingProjectId] = useState<string | null>(null);
  const [creatingSpace, setCreatingSpace] = useState(false);
  const [createHint, setCreateHint] = useState<string | null>(null);
  // A project deleted elsewhere closes its rename without posting (mf-sidebar spec §4).
  useEffect(() => {
    if (renamingProjectId !== null && !projects.some((p) => p.id === renamingProjectId))
      setRenamingProjectId(null);
  }, [projects, renamingProjectId]);
  const announcement = useSyncExternalStore(
    projectAnnouncer.subscribe,
    projectAnnouncer.getSnapshot,
    projectAnnouncer.getSnapshot,
  );

  const projectName = useCallback(
    (id: string | undefined) =>
      id === undefined ? undefined : projects.find((p) => p.id === id)?.name,
    [projects],
  );
  const labelFor = useCallback((s: Session) => sessionAgentLabel(agents, s), [agents]);

  const directoryById = useMemo(
    () => new Map(directoryAgents?.map((agent) => [agent.id, agent])),
    [directoryAgents],
  );
  const nodes = useMemo<AgentNode[]>(() => {
    const attached = new Set(sessions.map(({ id }) => id));
    return [
      ...sessions.map((session) => {
        const node = withParentElsewhere<AgentNode>(session, thisMachine);
        const listed = directoryById.get(session.id);
        if (!listed) {
          // The directory lists a new agent a little later, and drops one that ended.
          const { machine: machineId } = split(session.id);
          const at = machineId === null ? undefined : remoteOf?.(session.id);
          if (machineId === null || !at) return node;
          const { machine: machineName, offline = false } = at;
          return { ...node, remote: { machineId, machineName, offline } };
        }
        // Someone else's machine doesn't say which agent of yours is the parent. The Cloud does.
        const { remote, treeParentId } = listed;
        return { ...node, remote, ...(node.treeParentId === undefined && { treeParentId }) };
      }),
      ...(directoryAgents?.filter(({ id }) => !attached.has(id)) ?? []),
    ];
  }, [sessions, directoryAgents, directoryById, thisMachine, remoteOf]);
  const nodesById = useMemo(() => new Map(nodes.map((node) => [node.id, node])), [nodes]);
  const treeParentOf = (id: string) => {
    const node = nodesById.get(id);
    return node ? sessionTreeParent(node) : null;
  };
  const linkedMachines = useMemo(() => {
    const byId = new Map<string, { id: string; name: string; offline: boolean }>();
    for (const agent of directoryAgents ?? []) {
      const remote = agent.remote;
      if (remote && !byId.has(remote.machineId))
        byId.set(remote.machineId, {
          id: remote.machineId,
          name: remote.machineName,
          offline: remote.offline,
        });
    }
    return [...byId.values()].sort((a, b) => a.name.localeCompare(b.name));
  }, [directoryAgents]);
  const machineGroup = new Map<string, { name: string; offline: boolean }>(
    linkedMachines.map((m) => [machineGroupKey(m.id), m]),
  );
  for (const node of nodes) {
    if (node.remote) {
      const key = machineGroupKey(node.remote.machineId);
      if (!machineGroup.has(key))
        machineGroup.set(key, { name: node.remote.machineName, offline: node.remote.offline });
    }
  }
  const currentView = effectiveAgentsView(agentsView, new Set(linkedMachines.map((m) => m.id)));

  const spaceRows = useMemo(
    () =>
      buildSpaceRows({
        projects,
        sessions: nodes,
        runtime,
        askSessionIds,
      }),
    [projects, nodes, runtime, askSessionIds],
  );
  const visibleSpaceRows = useMemo(
    () =>
      viewSpaceRows(spaceRows, spacesView, { sessions, selectedKey: selectionKey(ui.selection) }),
    [spaceRows, spacesView, sessions, ui.selection],
  );
  const removingSpace = useMovingRows(
    spacesRef,
    visibleSpaceRows.map((row) => row.key),
    spaceIdOf,
    false,
    ':scope > [data-space-id]:not([aria-hidden])',
  );
  const spaceName = (row: SpaceRowModel) =>
    row.key === SPACE_KEY_ALL
      ? SIDEBAR_STR.all
      : row.key === SPACE_KEY_NONE
        ? SIDEBAR_STR.noSpace
        : row.name;

  const heldBy = (id: string | null) => {
    const held = projects.find((project) => project.id === id)?.held;
    if (held)
      return (
        linkedMachines.find((machine) => machine.id === held.by)?.name ?? SIDEBAR_STR.anotherMachine
      );
  };

  const setUi = (patch: Partial<SidebarUiState>) => updateUi({ ...ui, ...patch });

  const confirmDelete = async (project: Project) => {
    const preview = await requestHost(
      (requestId) => ({ type: 'project:deletePreview', id: project.id, requestId }),
      ['project:deletePreviewResult'],
      5000,
    );
    if (!preview || preview.unavailable) {
      pushToast({ message: 'Space rules are unavailable.', variant: 'error' });
      return;
    }
    const members = nodes.filter((node) => node.projectId === project.id);
    const machines = new Map<string, { machineName: string; offline: boolean }>();
    for (const { remote } of members) {
      if (remote) machines.set(remote.machineId, remote);
    }
    const dialog = deleteProjectDialog(project.name, members.length, windowCount);
    const lines = [
      machines.size > 0
        ? SIDEBAR_STR.deleteSharedSpace(
            members.length,
            members.some((node) => !node.remote),
            [...machines.values()],
          )
        : dialog.message,
      ...preview.rules.map((rule) => SIDEBAR_STR.deleteSpaceRule(rule.tool)),
      ...(project.shared ? [SIDEBAR_STR.deleteSharedLoses] : []),
    ];
    onConfirm({
      ...dialog,
      message: lines.join('\n'),
      confirmLabel: SIDEBAR_STR.deleteSpaceConfirm,
      danger: true,
      focusCancel: true,
      onConfirm: () => {
        removingSpace(project.id);
        void projectAnnouncer.deleteSpace(project.id, project.name);
      },
    });
  };

  const openMenu = (items: MenuItem[], at: MenuAt, returnFocus: HTMLElement | null) => {
    // Focus goes back to the trigger only on a dismiss: after a pick it belongs to what the
    // pick opened (the rename input, the delete dialog, New agent).
    let picked = false;
    const tracked = items.map((it) => ({
      ...it,
      onClick: (a?: Parameters<MenuItem['onClick']>[0]) => {
        picked = true;
        it.onClick(a);
      },
    }));
    const onClosed = returnFocus
      ? () => {
          if (!picked && returnFocus.isConnected) returnFocus.focus();
        }
      : undefined;
    setMenu(
      'anchor' in at
        ? { ...triggerMenu(at.anchor), keyboard: true, items: tracked, onClosed }
        : { x: at.x, y: at.y, items: tracked, onClosed },
    );
  };

  const openSpaceMenu = (row: SpaceRowModel, at: MenuAt, returnFocus: HTMLElement | null) => {
    const project = row.projectId === null ? null : projects.find((p) => p.id === row.projectId);
    let items: MenuItem[];
    if (project) {
      items = [
        {
          label: SIDEBAR_STR.newAgentInSpace,
          icon: <IconPlus size={13} />,
          onClick: () => onNewInProject(project.id),
        },
        {
          label: SIDEBAR_STR.renameSpace,
          icon: <IconPencil size={13} />,
          onClick: () => setRenamingProjectId(project.id),
        },
        {
          label: SIDEBAR_STR.deleteSpace,
          icon: <IconTrash size={13} />,
          danger: true,
          separatorBefore: true,
          onClick: () => confirmDelete(project),
        },
      ];
    } else if (row.key === SPACE_KEY_NONE) {
      items = [
        {
          label: SIDEBAR_STR.newAgentNoSpace,
          icon: <IconPlus size={13} />,
          onClick: () => onNewInProject(null),
        },
      ];
    } else {
      items = [{ label: SIDEBAR_STR.newAgent, icon: <IconPlus size={13} />, onClick: onNew }];
    }
    openMenu(items, at, returnFocus);
  };

  const createSpace = async (raw: string | null) => {
    if (raw === null || raw.trim() === '') {
      setCreatingSpace(false);
      setCreateHint(null);
      return;
    }
    const name = normalizeProjectName(raw);
    if (name === null) {
      setCreateHint(SIDEBAR_STR.spaceNameHint);
      return;
    }
    setCreatingSpace(false);
    setCreateHint(null);
    const reply = await requestHost(
      (requestId) => ({ type: 'project:create', name, requestId }),
      ['project:created', 'project:opResult'],
      5000,
    );
    if (reply?.type === 'project:opResult') setCreateHint(SIDEBAR_STR.createSpaceFailed);
  };

  // ---- Drag a row onto a Space (spec §6): only that session moves; All is never a target. ----
  const dragIdRef = useRef<string | null>(null);
  const [dragIds, setDragIds] = useState<ReadonlySet<string> | null>(null);
  const [treeDrop, setTreeDrop] = useState<{ parentId: string | null } | null>(null);
  const [dropKey, setDropKey] = useState<string | null>(null);
  const sessionsById = useMemo(() => new Map(sessions.map((s) => [s.id, s])), [sessions]);

  const spaceDrop = (row: SpaceRowModel): SpaceDropHandlers | undefined => {
    if (row.key === SPACE_KEY_ALL) return undefined;
    const target = row.projectId ?? undefined;
    const accepts = () => {
      const s = dragIdRef.current ? sessionsById.get(dragIdRef.current) : undefined;
      return s !== undefined && s.projectId !== target ? s : undefined;
    };
    return {
      onDragOver: (e) => {
        if (!accepts()) return;
        e.preventDefault();
        setDropKey(row.key);
      },
      onDragLeave: (e) => {
        if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
        setDropKey((k) => (k === row.key ? null : k));
      },
      onDrop: (e) => {
        e.preventDefault();
        const s = accepts();
        if (s)
          moveToProject(onMoveSession, s.id, row.projectId, projects, {
            session: s.name,
            target: spaceName(row),
          });
        dragIdRef.current = null;
        setDragIds(null);
        setTreeDrop(null);
        setDropKey(null);
      },
    };
  };

  // ---- Agents tree --------------------------------------------------------------------------
  const matchingIds = useMemo(
    () =>
      new Set(
        nodes
          .filter((node) => {
            const local = sessionsById.get(node.id);
            return sessionMatchesFilter(node, filter, {
              projectName: projectName(node.projectId),
              agentLabel: local ? labelFor(local) : (directoryById.get(node.id)?.harness ?? ''),
              machineName: node.remote?.machineName,
            });
          })
          .map((node) => node.id),
      ),
    [nodes, filter, projectName, labelFor, sessionsById, directoryById],
  );
  const kindOf = useCallback(
    (node: AgentNode) => {
      const s = sessionsById.get(node.id);
      if (!s) {
        const preview = directoryById.get(node.id);
        return preview ? agentKindOf(preview.icon) : 'other';
      }
      return agentKindOf(
        resolveAgentIcon({
          session: s,
          agents,
          boundCli: bindings[s.id]?.cli,
          handle: bindings[s.id]?.handle,
        }),
      );
    },
    [agents, bindings, sessionsById, directoryById],
  );
  // The By space groups follow the order the Spaces panel shows.
  const groupSpaces = useMemo(
    () => visibleSpaceRows.flatMap((r) => (r.projectId === null ? [] : [{ id: r.projectId }])),
    [visibleSpaceRows],
  );
  const knownSessionIds = useMemo(
    () => new Set([...nodes.map((node) => node.id), ...(externalTreeParentIds ?? [])]),
    [nodes, externalTreeParentIds],
  );
  const latestModel = useMemo(
    () =>
      buildAgentTree({
        sessions: nodes,
        knownSessionIds,
        runtime,
        ui,
        matchingIds,
        askSessionIds,
        view: agentsView,
        kindOf,
        spaces: groupSpaces,
        machines: linkedMachines,
      }),
    [
      nodes,
      knownSessionIds,
      runtime,
      ui,
      matchingIds,
      askSessionIds,
      agentsView,
      kindOf,
      groupSpaces,
      linkedMachines,
    ],
  );
  const { shown: model, onPointerDown: holdStill, pressed } = useStillWhilePressed(latestModel);
  const activeTreeId = activeId;
  // Reveal once per change of the active agent, as soon as its session exists and the saved fold
  // state has landed; a fold the user makes afterwards stays folded.
  const revealedRef = useRef<string | null>(null);
  useEffect(() => {
    if (!tree.hydrated || activeTreeId === undefined || revealedRef.current === activeTreeId)
      return;
    if (!knownSessionIds.has(activeTreeId)) return;
    // A Space or search that hides the active row consumes the reveal; switching Space later must
    // not unfold what the user folded.
    revealedRef.current = activeTreeId;
    const next = revealActive(ui, model, activeTreeId);
    if (next !== ui) updateUi(next);
  }, [tree.hydrated, activeTreeId, knownSessionIds, model, ui, updateUi]);
  // One flat list of direct children of the tree — group headers and rows alike — so a row whose
  // state moves it to another group keeps its DOM node, its focus and an open rename.
  const items = useMemo(() => {
    const out: TreeItem[] = [];
    for (const g of model.groups) {
      // Group: None has no header; its rows are the list.
      if (g.key !== 'flat')
        out.push({ kind: 'group', key: g.key, navId: groupNavId(g.key), group: g });
      if (g.folded) continue;
      for (const row of flattenGroup(model, g.rootIds))
        out.push({ kind: 'row', key: row.id, navId: row.id, row, group: g.key });
    }
    return out;
  }, [model]);
  const navIds = useMemo(() => items.map((it) => it.navId), [items]);
  const groupOfRow = useMemo(
    () =>
      new Map(items.flatMap((it) => (it.kind === 'group' ? [] : [[it.key, it.group] as const]))),
    [items],
  );
  const visibleIds = model.visibleIds;
  // Visible session rows in order: the axis a Shift+click range is cut from.
  const visibleRowIds = useMemo(
    () => items.flatMap((it) => (it.kind === 'row' && sessionsById.has(it.key) ? [it.key] : [])),
    [items, sessionsById],
  );
  const visibleRowSet = useMemo(() => new Set(visibleRowIds), [visibleRowIds]);
  useEffect(() => {
    setSelection((cur) => pruneSelection(cur, visibleRowSet));
  }, [visibleRowSet]);
  // A plain click opens the row as it always did; Ctrl/Cmd and Shift only change the selection.
  const onRowClick = (id: string, e: React.MouseEvent) => {
    if (!e.ctrlKey && !e.metaKey && !e.shiftKey) {
      setSelection(selectPlain(id));
      onSelect(id);
      return;
    }
    setSelection(
      applyRowClick(
        selection,
        id,
        { ctrl: e.ctrlKey || e.metaKey, shift: e.shiftKey },
        visibleRowIds,
      ),
    );
  };
  const selectedRows = (id: string) =>
    selection.ids.includes(id) ? selection.ids.filter((x) => visibleRowSet.has(x)) : [id];
  const scopeFor = (id: string): RowMenuScope => {
    const ids = selectedRows(id);
    const selected = new Set(ids);
    const pending = sessionsById.get(id)?.pendingParent;
    return {
      selectedIds: selection.ids.includes(id) ? ids : [],
      subAgentIds: descendantIds((x) => model.rows[x]?.childIds ?? [], id).filter((x) =>
        sessionsById.has(x),
      ),
      move: {
        targets: nodes
          .filter((node) => !directoryById.get(node.id)?.viewOnly)
          .filter((node) => !wouldCreateTreeCycle(treeParentOf, selected, node.id))
          .map(({ id, name, remote }) => ({
            id,
            name: remote ? `${name} · ${remote.machineName}` : name,
          })),
        run: (parentId) => void reparent(ids, parentId),
        ...(pending && {
          pending: {
            ended: pending.ended === true,
            now: () => void reparent([id], pending.parentId, 'now'),
            cancel: () => void cancelMove(id),
          },
        }),
      },
    };
  };
  // Reported only when the order changes, not on every rebuild of the model.
  const reportedRef = useRef<readonly string[] | null>(null);
  useEffect(() => {
    const prev = reportedRef.current;
    if (prev && prev.length === visibleIds.length && prev.every((id, i) => id === visibleIds[i]))
      return;
    reportedRef.current = visibleIds;
    reportVisibleIds(visibleIds);
  }, [visibleIds, reportVisibleIds]);

  const sinces = useMemo(
    () => visibleIds.map((id) => model.rows[id].stateSince),
    [visibleIds, model],
  );
  const now = useAgeClock(sinces);

  // Roving focus: one tab stop in the tree — the focused item, else the selected row, else the
  // first item.
  const [focusId, setFocusId] = useState<string | null>(null);
  const tabId =
    focusId !== null && navIds.includes(focusId)
      ? focusId
      : activeTreeId !== undefined && navIds.includes(activeTreeId)
        ? activeTreeId
        : (navIds[0] ?? null);
  const windowed = items.length > WINDOW_THRESHOLD;
  const [scroll, setScroll] = useState({ top: 0, height: 600, row: 32 });
  const readScroll = useCallback(() => {
    const el = scrollRef.current;
    if (!el || !windowed) return;
    const css = getComputedStyle(el);
    setScroll({
      top: el.scrollTop,
      height: el.clientHeight || 600,
      row: Number.parseFloat(css.getPropertyValue('--density-agent-row-h')) || 32,
    });
  }, [windowed]);
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el || !windowed) return;
    readScroll();
    const observer = new ResizeObserver(readScroll);
    observer.observe(el);
    return () => observer.disconnect();
  }, [readScroll, windowed]);
  const rowHeight = () => scroll.row + ROW_GAP;
  const slice = windowed
    ? computeWindow({
        count: items.length,
        scrollTop: scroll.top,
        viewportHeight: scroll.height,
        overscanPx: scroll.height / 2,
        estimate: rowHeight,
        measured: EMPTY_MEASUREMENTS,
      })
    : { startIndex: 0, endIndex: items.length - 1, padTop: 0, padBottom: 0 };
  const renderedTreeItems: (TreeItem | { kind: 'gap'; key: string; height: number })[] = [];
  let gap = 0;
  for (const [index, item] of items.entries()) {
    const kept =
      (index >= slice.startIndex && index <= slice.endIndex) ||
      item.navId === tabId ||
      item.key === renamingId ||
      dragIds?.has(item.key);
    if (!kept) {
      gap += rowHeight();
      continue;
    }
    if (gap > 0)
      renderedTreeItems.push({ kind: 'gap', key: `gap:${item.navId}`, height: gap - ROW_GAP });
    gap = 0;
    renderedTreeItems.push(item);
  }
  if (gap > 0) renderedTreeItems.push({ kind: 'gap', key: 'gap:end', height: gap - ROW_GAP });
  // In this order: the fill measures where the selected row ends up, before rows start to move.
  useSlidingFill(treeRef, '.session--active');
  useRemovable(useMovingRows(treeRef, navIds, navIdOf, pressed));
  const itemElement = useCallback((navId: string) => {
    const selector = isGroupNavId(navId)
      ? `[data-agent-group="${cssId(navId.slice(GROUP_NAV.length))}"]`
      : `[data-sessionid="${cssId(navId)}"]`;
    return treeRef.current?.querySelector<HTMLElement>(selector);
  }, []);
  const pendingFocus = useRef<string | null>(null);
  useLayoutEffect(() => {
    const id = pendingFocus.current;
    if (id === null) return;
    const element = itemElement(id);
    if (element) {
      pendingFocus.current = null;
      element.focus();
    }
  });
  const ensureWindow = (id: string) => {
    const index = navIds.indexOf(id);
    const el = scrollRef.current;
    if (!el || index < 0 || !windowed || itemElement(id)) return;
    el.scrollTop = index * rowHeight();
    readScroll();
  };
  const activeWindowRef = useRef<string | undefined>(undefined);
  useLayoutEffect(() => {
    if (
      activeTreeId === undefined ||
      !navIds.includes(activeTreeId) ||
      activeWindowRef.current === activeTreeId
    )
      return;
    activeWindowRef.current = activeTreeId;
    if (itemElement(activeTreeId)) itemElement(activeTreeId)?.scrollIntoView({ block: 'nearest' });
    else ensureWindow(activeTreeId);
  });
  const focusItem = (navId: string) => {
    setFocusId(navId);
    const element = itemElement(navId);
    if (element) element.focus();
    else {
      pendingFocus.current = navId;
      ensureWindow(navId);
    }
  };

  const [focusAfterMove, setFocusAfterMove] = useState<readonly string[] | null>(null);
  useEffect(() => {
    if (!focusAfterMove) return;
    const id = focusAfterMove.find((candidate) => visibleRowSet.has(candidate));
    if (id !== undefined) focusItem(id);
    setFocusAfterMove(null);
  });

  const nameOfNode = (id: string) => {
    const at = split(id);
    return nodesById.get(at.machine === thisMachine ? at.id : id)?.name;
  };
  async function reparent(ids: readonly string[], parentId: string | null, when?: 'now') {
    const { moved, waiting, failure } = await moveAgents(
      ids,
      parentId,
      {
        thisMachine,
        confirm: onConfirm,
        describe(id) {
          const node = nodesById.get(id);
          const parent = treeParentOf(id);
          return {
            name: nameOfNode(id),
            parent: parent ? nameOfNode(parent) : undefined,
            machine: node?.remote?.machineName,
            offline: node?.remote?.offline,
          };
        },
      },
      when,
    );
    if (failure) pushToast({ message: failure, variant: 'error' });
    const said = [
      failure,
      moved.length > 0 &&
        SIDEBAR_STR.movedAgents(moved.length, parentId === null ? undefined : nameOfNode(parentId)),
      waiting.length > 0 && MOVE_STR.willMove(waiting.length),
    ].filter(Boolean);
    if (said.length > 0) setTreeAnnouncement(said.join(' '));
    if (moved.length === 0) return;
    if (parentId !== null) expandTreeParent?.(parentId);
    setFocusAfterMove(moved);
  }
  async function cancelMove(id: string) {
    const reply = await requestHost(
      (requestId) => ({ type: 'session:cancelMove', sessionIds: [id], requestId }),
      ['session:opResult'],
      10_000,
    );
    if (!reply?.ok) pushToast({ message: MOVE_STR.failed.unknown, variant: 'error' });
  }

  const endDrag = () => {
    dragIdRef.current = null;
    setDragIds(null);
    setTreeDrop(null);
    setDropKey(null);
  };
  /** Null is the top level; undefined takes nothing. */
  const treeDropHandlers = (parentId: string | null | undefined) => ({
    onDragOver: (e: React.DragEvent) => {
      if (
        parentId === undefined ||
        !dragIds ||
        wouldCreateTreeCycle(treeParentOf, dragIds, parentId)
      )
        return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      if (!treeDrop || treeDrop.parentId !== parentId) setTreeDrop({ parentId });
    },
    onDragLeave: (e: React.DragEvent) => {
      if (e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget)) return;
      setTreeDrop((cur) => (cur?.parentId === parentId ? null : cur));
    },
    onDrop: (e: React.DragEvent) => {
      if (parentId === undefined || !dragIds) return;
      e.preventDefault();
      e.stopPropagation();
      endDrag();
      void reparent([...dragIds], parentId);
    },
  });

  // A focused item that vanished (closed, folded away, filtered) hands focus to its nearest
  // visible ancestor, else the nearest item, else New agent — only if focus was in the tree when
  // it went, or the item's own menu removed it (spec §9).
  const prevNavRef = useRef<readonly string[]>(navIds);
  const prevGroupOfRowRef = useRef(groupOfRow);
  const treeHadFocusRef = useRef(false);
  /** The row focus was put on because its own went. Nobody chose it, and after a click it shows no ring. */
  const landedRef = useRef<string | null>(null);
  useEffect(() => {
    const prev = prevNavRef.current;
    const prevGroups = prevGroupOfRowRef.current;
    prevNavRef.current = navIds;
    prevGroupOfRowRef.current = groupOfRow;
    if (focusId === null || navIds.includes(focusId) || !treeHadFocusRef.current) return;
    const active = document.activeElement;
    if (active && active !== document.body) {
      // Focus in the tree was put there after the row went. `focusId` may only catch up at the next render.
      if (treeRef.current?.contains(active)) setFocusId((now) => (now === focusId ? null : now));
      return;
    }
    let next: string | undefined;
    let p = model.rows[focusId]?.parentId ?? null;
    while (p !== null && next === undefined) {
      if (navIds.includes(p)) next = p;
      else p = model.rows[p]?.parentId ?? null;
    }
    const formerGroup = prevGroups.get(focusId);
    if (next === undefined && formerGroup !== undefined) {
      const g = groupNavId(formerGroup);
      // Folding a group away: its header is the parent.
      if (navIds.includes(g) && model.groups.find((x) => x.key === formerGroup)?.folded) next = g;
    }
    if (next === undefined) {
      const at = prev.indexOf(focusId);
      for (let i = at; i >= 0 && next === undefined; i--)
        if (navIds.includes(prev[i]) && !isGroupNavId(prev[i])) next = prev[i];
      next ??= prev.slice(at + 1).find((id) => navIds.includes(id) && !isGroupNavId(id));
    }
    if (next !== undefined) {
      landedRef.current = next;
      focusItem(next);
    } else {
      setFocusId(null);
      treeHadFocusRef.current = false;
      newAgentRef.current?.focus();
    }
  });

  const toggleFold = (id: string) => {
    const folded = ui.foldedSessions.includes(id);
    setUi({
      foldedSessions: folded
        ? ui.foldedSessions.filter((x) => x !== id)
        : [...ui.foldedSessions, id],
    });
  };
  const togglePin = (id: string) => {
    const pinned = ui.pinnedIds.includes(id);
    setUi({ pinnedIds: pinned ? ui.pinnedIds.filter((x) => x !== id) : [...ui.pinnedIds, id] });
  };
  const toggleGroup = (g: AgentGroupKey) => {
    const folded = ui.foldedGroups.includes(g);
    setUi({
      foldedGroups: folded ? ui.foldedGroups.filter((x) => x !== g) : [...ui.foldedGroups, g],
    });
  };
  // A menu picked from a row may remove it (Close): remember the row so focus can be repaired.
  const noteMenuRow = (id: string) => {
    setFocusId(id);
    treeHadFocusRef.current = true;
  };

  const onTreeKey = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const landed = landedRef.current;
    landedRef.current = null;
    if (e.key === 'Escape' && selection.ids.length > 0) {
      e.preventDefault();
      setSelection(NO_SELECTION);
      return;
    }
    const el = e.target as HTMLElement;
    if (el.getAttribute('role') !== 'treeitem') return;
    const groupKey = el.dataset.agentGroup as AgentGroupKey | undefined;
    const navId = groupKey !== undefined ? groupNavId(groupKey) : el.dataset.sessionid;
    if (navId === undefined) return;
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a') {
      e.preventDefault();
      setSelection({
        ids: visibleRowIds,
        anchor: el.dataset.sessionid ?? visibleRowIds[0] ?? null,
      });
      return;
    }
    const localId = el.dataset.sessionid;
    if (localId !== undefined && e.shiftKey && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
      e.preventDefault();
      const target =
        visibleRowIds[visibleRowIds.indexOf(localId) + (e.key === 'ArrowDown' ? 1 : -1)];
      if (target !== undefined) {
        setSelection((cur) =>
          applyRowClick(
            cur.anchor === null ? selectPlain(localId) : cur,
            target,
            { shift: true, ctrl: false },
            visibleRowIds,
          ),
        );
        focusItem(target);
      }
      return;
    }
    const at = navIds.indexOf(navId);
    const go = (target: string | undefined) => {
      e.preventDefault();
      if (target !== undefined) focusItem(target);
    };
    switch (e.key) {
      case 'ArrowDown':
        return go(navIds[at + 1]);
      case 'ArrowUp':
        return go(at > 0 ? navIds[at - 1] : undefined);
      case 'Home':
        return go(navIds[0]);
      case 'End':
        return go(navIds[navIds.length - 1]);
    }
    if (groupKey !== undefined) {
      const group = model.groups.find((g) => g.key === groupKey);
      if (!group) return;
      if (e.key === 'ArrowRight') {
        e.preventDefault();
        if (group.folded) toggleGroup(groupKey);
        else if (group.rootIds[0] !== undefined) focusItem(group.rootIds[0]);
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        if (!group.folded) toggleGroup(groupKey);
      }
      // Enter and Space are the header button's own click.
      return;
    }
    const id = navId;
    const row = model.rows[id];
    if (!row) return;
    const hasKids = row.childIds.length > 0;
    const unopened = directoryById.has(id) && !sessionsById.has(id);
    switch (e.key) {
      case 'ArrowRight': {
        if (!hasKids) return;
        e.preventDefault();
        if (row.folded) {
          toggleFold(id);
          return;
        }
        const first = row.childIds[0];
        if (first !== undefined) focusItem(first);
        return;
      }
      case 'ArrowLeft': {
        e.preventDefault();
        if (hasKids && !row.folded) return toggleFold(id);
        if (row.parentId !== null && navIds.includes(row.parentId)) return focusItem(row.parentId);
        const g = groupOfRow.get(id);
        if (row.depth === 0 && g !== undefined && navIds.includes(groupNavId(g)))
          focusItem(groupNavId(g));
        return;
      }
      case 'Enter':
        e.preventDefault();
        if (unopened) onSelectDirectory?.(id);
        else {
          setSelection(selectPlain(id));
          onSelect(id);
        }
        return;
      case ' ':
        e.preventDefault();
        if (unopened) return;
        setSelection((cur) => applyRowClick(cur, id, { ctrl: true, shift: false }, visibleRowIds));
        return;
      case 'F2':
        if (unopened) return;
        e.preventDefault();
        // The key press itself shows the ring; a second one renames the row it is on.
        if (landed === id) return;
        if (!sessionRestrictions(remoteOf?.(id)).control) onSetRenaming(id);
        return;
      case 'ContextMenu':
      case 'F10': {
        if (unopened || (e.key === 'F10' && !e.shiftKey)) return;
        const s = sessionsById.get(id);
        if (!onRowMenu || !s) return;
        // Claimed here, so the browser's own contextmenu event never opens a second menu.
        e.preventDefault();
        const r = el.getBoundingClientRect();
        noteMenuRow(id);
        if (!selection.ids.includes(id)) setSelection(selectPlain(id));
        onRowMenu(
          s,
          {
            anchor: { left: r.left, right: r.right, top: r.top, bottom: r.bottom },
            keyboard: true,
          },
          scopeFor(id),
        );
        return;
      }
    }
  };

  // Status changes into Needs you or Done are announced once; ages never are (spec §9).
  const [treeAnnouncement, setTreeAnnouncement] = useState('');
  const lastStatesRef = useRef<Map<string, AgentState> | null>(null);
  const lastMachineStates = useRef(new Map<string, { offline: boolean; hasConnected: boolean }>());
  useEffect(() => {
    const next = new Map(Object.values(model.rows).map((r) => [r.sessionId, r.state]));
    const prev = lastStatesRef.current;
    lastStatesRef.current = next;
    const said: string[] = [];
    const previousMachines = lastMachineStates.current;
    lastMachineStates.current = new Map();
    for (const [id, machine] of machineGroup) {
      const previous = previousMachines.get(id);
      lastMachineStates.current.set(id, {
        offline: machine.offline,
        hasConnected: !machine.offline || previous?.hasConnected === true,
      });
      if (previous?.hasConnected && previous.offline !== machine.offline) {
        said.push(
          machine.offline
            ? MACHINES_STR.paneOffline(machine.name)
            : MACHINES_STR.machineReconnected(machine.name),
        );
      }
    }
    for (const [id, st] of next) {
      if (prev?.get(id) === undefined || prev.get(id) === st) continue;
      if (st !== 'blocked' && st !== 'done') continue;
      const s = nodes.find((node) => node.id === id);
      if (s) {
        const statusText = agentRowStatusText(s, st, askSessionIds.has(id));
        const name = s.remote ? `${s.name} on ${s.remote.machineName}` : s.name;
        const state = `${name}: ${SIDEBAR_STR.state(st)}`;
        said.push(statusText ? `${state}. ${SIDEBAR_STR.agentSays(statusText)}` : state);
      }
    }
    // A live region speaks only on a change, so a repeat differs by a zero-width space.
    const text = said.join('. ');
    if (said.length > 0) setTreeAnnouncement((cur) => (cur === text ? `${text}${ZWSP}` : text));
  });

  // ---- Search ---------------------------------------------------------------------------------
  // Bumped on every reveal, so a reveal of an already open filter still moves focus to it.
  const [revealTick, setRevealTick] = useState(0);
  const revealedByMouse = useRef(false);
  const revealFilter = useCallback((byMouse = false) => {
    revealedByMouse.current = byMouse;
    setFilterOpen(true);
    setRevealTick((n) => n + 1);
  }, []);
  useEffect(() => {
    if (revealTick > 0) focusOpened(filterRef.current, revealedByMouse.current);
  }, [revealTick]);
  const filterRequestRef = useRef(tree.filterRequest);
  useEffect(() => {
    if (tree.filterRequest === filterRequestRef.current) return;
    filterRequestRef.current = tree.filterRequest;
    revealFilter();
  }, [tree.filterRequest, revealFilter]);
  const showFilter = filterOpen || filter !== '';

  // ---- Pane menu ------------------------------------------------------------------------------
  const onPaneContextMenu = (e: React.MouseEvent) => {
    // A row's or Space's own menu wins; preventDefault here stops the panel's show/hide menu.
    if (e.defaultPrevented) return;
    e.preventDefault();
    const ids = sessions.map((s) => s.id);
    const stale = staleSessionIds(sessions);
    const sessionCount = closableSessionIds(ids, remoteOf).length;
    const staleCount = closableSessionIds(stale, remoteOf).length;
    const reasons = {
      new: undefined,
      closeAll: sessionCount ? undefined : controlReason(ids, remoteOf),
      closeAllStale: staleCount ? undefined : controlReason(stale, remoteOf),
    };
    const run = { new: onNew, closeAll: onCloseAll, closeAllStale: onCloseAllStale };
    setMenu({
      x: e.clientX,
      y: e.clientY,
      items: buildAgentsPaneMenu({
        sessionCount,
        staleCount,
      }).map((it) => ({
        label: it.label,
        icon: it.action === 'new' ? <IconPlus size={13} /> : <IconTrash size={13} />,
        danger: it.danger,
        disabled: it.disabled,
        ...unavailable(reasons[it.action]),
        separatorBefore: it.separatorBefore,
        onClick: run[it.action],
      })),
    });
  };

  // ---- Rows -----------------------------------------------------------------------------------
  const showAll = ui.selection.kind === 'all';
  const nameOf = useDisplayHandle();
  const tooltipExtra = (s: Session): (string | undefined)[] => {
    const badge = mcpBadges[s.id];
    const link = cardMcpStatus(badge, mcpNotConnected[s.id], mcpEnabled);
    return [
      badge?.unavailable
        ? MCP_STR.unavailable[badge.unavailable]
        : badge?.gate && badge.gate !== 'open'
          ? MCP_STR.gate[badge.gate]
          : undefined,
      s.openedBy && MCP_STR.openedBy(nameOf(s.openedBy.handle)),
      !link
        ? undefined
        : link.kind === 'connected'
          ? MCP_STR.install.connectedTip(nameOf(link.handle))
          : link.install === 'installed'
            ? MCP_STR.install.notConnectedInstalledTip(link.cli)
            : MCP_STR.install.notConnectedTip(link.cli),
    ];
  };

  const waitingOf = ({ id, withheld, withheldRules }: Withheld) => {
    if (!onWithheld || !(withheld?.length || withheldRules?.length)) return undefined;
    const label = withheld?.length ? SIDEBAR_STR.notShared : SIDEBAR_STR.rulesWait;
    return { label, onAsk: () => onWithheld(id) };
  };
  const renderRow = (f: FlatRow) => {
    const s = sessionsById.get(f.id);
    const row = model.rows[f.id];
    if (!row) return null;
    const preview = directoryById.get(f.id);
    const at = nodesById.get(f.id)?.remote;
    const machineMark = at && { name: at.machineName, form: preview?.form };
    const person = preview?.person;
    if (!s) {
      if (!preview) return null;
      const space = showAll ? projectName(preview.projectId) : undefined;
      return (
        <AgentRow
          key={preview.id}
          session={preview}
          machine={machineMark}
          remoteOffline={at?.offline}
          person={person}
          row={row}
          icon={preview.icon}
          label={SIDEBAR_STR.rowLabel({
            name: preview.name,
            state: row.state,
            space,
            descendantNeedsYou: row.state !== 'blocked' && row.effectiveState === 'blocked',
          })}
          tooltip={preview.name}
          now={now}
          selected={false}
          tabbable={preview.id === tabId}
          onSelect={() => onSelectDirectory?.(preview.id)}
          onFold={() => toggleFold(preview.id)}
          drag={{
            ...treeDropHandlers(preview.viewOnly ? undefined : preview.id),
            dropCue: treeDrop?.parentId === preview.id,
            movable: !preview.viewOnly && !preview.remote?.offline,
            onDragStart: (e) => {
              setDragIds(new Set([preview.id]));
              e.dataTransfer.effectAllowed = 'move';
            },
            onDragEnd: endDrag,
          }}
          onFocus={() => {
            setFocusId(preview.id);
            treeHadFocusRef.current = true;
          }}
        />
      );
    }
    const space = showAll ? projectName(s.projectId) : undefined;
    const descendantNeedsYou = row.state !== 'blocked' && row.effectiveState === 'blocked';
    const binding = bindings[s.id];
    const parentNote = row.parentUnavailable ? SIDEBAR_STR.parentUnavailable : undefined;
    const next = s.pendingParent;
    const nextName = next?.parentId ? (nameOfNode(next.parentId) ?? MOVE_STR.anotherAgent) : null;
    const move =
      next && (next.ended && nextName ? MOVE_STR.ended(nextName) : MOVE_STR.waits(nextName));
    return (
      <AgentRow
        key={s.id}
        session={s}
        machine={machineMark}
        person={person}
        remote={remoteOf?.(s.id)}
        remoteOffline={at?.offline}
        refusal={refusalsBySession?.[s.id]}
        onRefusal={onRefusalClick ? (latest) => onRefusalClick(s.id, latest) : undefined}
        row={row}
        parentNote={parentNote}
        move={move}
        waiting={waitingOf(s)}
        statusText={agentRowStatusText(s, row.state, askSessionIds.has(s.id))}
        icon={resolveAgentIcon({
          session: s,
          agents,
          boundCli: binding?.cli,
          handle: binding?.handle,
        })}
        label={SIDEBAR_STR.rowLabel({ name: s.name, state: row.state, space, descendantNeedsYou })}
        tooltip={agentRowTooltip({
          session: s,
          agentLabel: labelFor(s),
          state: SIDEBAR_STR.markTip(row.state),
          space,
          extra: tooltipExtra(s),
        })}
        now={now}
        selected={s.id === activeId}
        multiSelected={selection.ids.includes(s.id)}
        selectionExplicit={selection.ids.length > 0}
        tabbable={s.id === tabId}
        pinned={ui.pinnedIds.includes(s.id)}
        editing={renamingId === s.id}
        onEditStart={() => onSetRenaming(s.id)}
        onEditEnd={() => onSetRenaming(null)}
        onRename={(name) => onRename(s.id, name)}
        onSelect={(e) => onRowClick(s.id, e)}
        onPin={() => togglePin(s.id)}
        onClose={() => onKill(s.id)}
        onRelaunch={() => onRelaunch(s.id)}
        onFold={() => toggleFold(s.id)}
        onContextMenu={
          onContextMenu
            ? (e) => {
                noteMenuRow(s.id);
                // Right-clicking outside the selection moves it to that row, as a file manager does.
                if (!selection.ids.includes(s.id)) setSelection(selectPlain(s.id));
                onContextMenu(e, s, scopeFor(s.id));
              }
            : undefined
        }
        onFocus={() => {
          setFocusId(s.id);
          treeHadFocusRef.current = true;
        }}
        drag={{
          ...treeDropHandlers(s.id),
          dropCue: treeDrop?.parentId === s.id,
          onDragStart: (e) => {
            dragIdRef.current = s.id;
            setDragIds(new Set(selectedRows(s.id)));
            e.dataTransfer.effectAllowed = 'move';
          },
          onDragEnd: (e) => {
            if (dragIdRef.current !== null) onSessionDragEnd?.(s.id, e.screenX, e.screenY);
            endDrag();
          },
        }}
      />
    );
  };

  const agentsMenu = buildAgentsViewMenu(
    agentsView,
    agentViewCounts(nodes, runtime, askSessionIds, { selection: ui.selection, matchingIds }),
    linkedMachines,
    setAgentsView,
  );
  const selected = selectionKey(ui.selection);
  const shown = model.groups.length > 0;

  let empty: React.ReactNode = null;
  if (!sessionsLoaded)
    empty = (
      <div className="agents__bones" role="status">
        <span className="sr-only">{SIDEBAR_STR.loading}</span>
        <span className="agents__bone" aria-hidden />
        <span className="agents__bone" aria-hidden />
        <span className="agents__bone" aria-hidden />
      </div>
    );
  else if (nodes.length === 0)
    empty = (
      <EmptyState
        variant="panel"
        title={SIDEBAR_STR.firstRunTitle}
        action={
          startInCenter ? undefined : (
            <button type="button" className="btn btn--primary" onClick={onNew}>
              {SIDEBAR_STR.startAgent}
            </button>
          )
        }
      />
    );
  else if (!shown && (filter.trim() !== '' || hasAgentFilters(currentView)))
    empty = (
      <p className="agents__nomatch" role="status">
        {SIDEBAR_STR.viewMenu.noAgentsMatch}
        <button
          type="button"
          className="btn btn--sm"
          onClick={() => {
            setFilter('');
            setAgentsView({
              ...agentsView,
              kinds: [],
              machines: [],
              runningOnly: false,
              needsYou: false,
            });
          }}
        >
          {SIDEBAR_STR.viewMenu.clearFilters}
        </button>
      </p>
    );
  else if (!shown) empty = <EmptyState title={SIDEBAR_STR.emptySpace} />;

  return (
    <aside className="sidebar">
      <div className="panel-head" {...panelMoveDragProps(moveGrip)}>
        <span className="panel-title">{SIDEBAR_STR.spaces}</span>
        <div className="sidebar__actions">
          <span className="sidebar__more">
            <ViewMenu
              label={SIDEBAR_STR.viewMenu.spacesLabel}
              model={buildSpacesViewMenu(spacesView, setSpacesView)}
            />
          </span>
          <button
            type="button"
            className="iconbtn iconbtn--sm"
            title={SIDEBAR_STR.addSpace}
            aria-label={SIDEBAR_STR.addSpace}
            onClick={() => {
              setCreateHint(null);
              setCreatingSpace(true);
            }}
          >
            <IconPlus size={15} />
          </button>
        </div>
      </div>
      <div ref={spacesRef} className="spaces">
        {visibleSpaceRows.map((row) => (
          <SpaceRow
            key={row.key}
            row={row}
            name={spaceName(row)}
            heldBy={heldBy(row.projectId)}
            selected={selected === row.key}
            renaming={row.projectId !== null && renamingProjectId === row.projectId}
            dropCue={dropKey === row.key}
            drop={spaceDrop(row)}
            onPick={() => setUi({ selection: selectionOf(row) })}
            onMenu={(at, returnFocus) => openSpaceMenu(row, at, returnFocus)}
            onStartRename={() => setRenamingProjectId(row.projectId)}
            onRenameEnd={(draft) => {
              setRenamingProjectId(null);
              const project = projects.find((p) => p.id === row.projectId);
              const next =
                project && draft !== null ? renamedProjectName(draft, project.name) : null;
              if (project && next !== null)
                post({ type: 'project:rename', id: project.id, name: next });
            }}
          />
        ))}
        {creatingSpace && (
          <div className="space">
            <RenameInput
              name=""
              label={SIDEBAR_STR.newSpaceName}
              onEnd={(d) => void createSpace(d)}
            />
          </div>
        )}
        {createHint && (
          <p className="spaces__hint" role="status">
            {createHint}
          </p>
        )}
      </div>

      <div className="sidebar__divider" />
      <div className="panel-head">
        <span className="panel-title">{SIDEBAR_STR.agents}</span>
        {dragIds && (
          <span
            className={`sidebar__root-drop${treeDrop?.parentId === null ? ' agent-tree-drop--active' : ''}`}
            data-agent-root-drop=""
            {...treeDropHandlers(null)}
          >
            {SIDEBAR_STR.menu.topLevel}
          </span>
        )}
        <div className="sidebar__actions">
          <span className="sidebar__more">
            <ViewMenu label={SIDEBAR_STR.viewMenu.agentsLabel} model={agentsMenu} />
          </span>
          <button
            ref={searchRef}
            type="button"
            className="iconbtn iconbtn--sm"
            title={SIDEBAR_STR.searchAgents}
            aria-label={SIDEBAR_STR.searchAgents}
            aria-expanded={showFilter}
            aria-controls={showFilter ? filterId : undefined}
            // Keeps the filter's blur from hiding it before this click decides.
            onMouseDown={(e) => e.preventDefault()}
            onClick={(e) =>
              showFilter && filter === '' ? setFilterOpen(false) : revealFilter(isMouseClick(e))
            }
          >
            <IconSearch size={14} />
          </button>
          <button
            ref={newAgentRef}
            type="button"
            className="iconbtn iconbtn--sm"
            title={SIDEBAR_STR.newAgent}
            aria-label={SIDEBAR_STR.newAgent}
            onClick={onNew}
          >
            <IconPlus size={15} />
          </button>
        </div>
      </div>

      {showFilter && (
        <div className="sessbar" id={filterId}>
          <div className="searchbox">
            <IconSearch size={14} />
            <input
              ref={filterRef}
              className="sessbar__filter"
              placeholder={SIDEBAR_STR.filterPlaceholder}
              aria-label={SIDEBAR_STR.filterLabel}
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              onBlur={() => setFilterOpen(false)}
              onKeyDown={(e) => {
                if (e.key !== 'Escape') return;
                e.preventDefault();
                e.stopPropagation();
                setFilter('');
                setFilterOpen(false);
                searchRef.current?.focus();
              }}
            />
            {filter && (
              <button
                type="button"
                className="sessbar__clear"
                title={SIDEBAR_STR.clearFilter}
                aria-label={SIDEBAR_STR.clearFilter}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  setFilter('');
                  filterRef.current?.focus();
                }}
              >
                <IconClose size={12} />
              </button>
            )}
          </div>
        </div>
      )}

      <div
        ref={scrollRef}
        onScroll={readScroll}
        className={`sidebar__scroll${nodes.length === 0 ? ' sidebar__scroll--empty' : ''}`}
        onContextMenu={onPaneContextMenu}
      >
        {empty}
        {shown && (
          <div
            ref={treeRef}
            className={windowed ? 'agents agents--windowed' : 'agents'}
            data-agent-tree=""
            role="tree"
            aria-label={SIDEBAR_STR.agents}
            aria-multiselectable="true"
            onKeyDown={onTreeKey}
            onPointerDown={() => {
              landedRef.current = null;
              holdStill();
            }}
            onBlur={(e) => {
              // Only a move to a real element outside counts: a removed row blurs to nothing.
              const to = e.relatedTarget;
              if (to instanceof Element && !e.currentTarget.contains(to))
                treeHadFocusRef.current = false;
            }}
          >
            {renderedTreeItems.map((it) => {
              if (it.kind === 'gap')
                return (
                  <div key={it.key} aria-hidden style={{ height: it.height, flexShrink: 0 }} />
                );
              if (it.kind === 'group')
                return (
                  <AgentGroupHeader
                    key={`group:${it.key}`}
                    group={it.group.key}
                    spaceName={
                      it.group.key.startsWith('space:')
                        ? projectName(it.group.key.slice('space:'.length))
                        : undefined
                    }
                    machine={
                      it.group.key.startsWith('machine:')
                        ? machineGroup.get(it.group.key)
                        : undefined
                    }
                    roots={it.group.rootIds.length}
                    folded={it.group.folded}
                    tabbable={it.navId === tabId}
                    onToggle={() => toggleGroup(it.group.key)}
                    onFocus={() => {
                      setFocusId(it.navId);
                      treeHadFocusRef.current = true;
                    }}
                  />
                );
              return renderRow(it.row);
            })}
          </div>
        )}
      </div>

      {menu && <ContextMenu menu={menu} onClose={() => setMenu(null)} />}
      <div className="sr-only" aria-live="polite">
        {announcement}
      </div>
      <div className="sr-only" aria-live="polite">
        {treeAnnouncement}
      </div>
    </aside>
  );
}
