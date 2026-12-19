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
import { resolveAgentIcon } from '../../src/agent-icon';
import { sessionAgentLabel } from '../../src/agent-label';
import type { AgentNode } from '../../src/agent-node';
import {
  type AgentTreeGroup,
  type AgentTreeModel,
  buildAgentTree,
  buildSpaceRows,
  revealActive,
  type SpaceRowModel,
  wouldCreateTreeCycle,
} from '../../src/agent-tree';
import type { McpNotConnected, McpSessionBadge } from '../../src/conduit-mcp/ui-types';
import { AGENT_MANAGE_MIN_MINOR } from '../../src/contracts/link-protocol';
import { type Rect, triggerMenu } from '../../src/menu-position';
import { normalizeProjectName, renamedProjectName } from '../../src/project-name';
import { normalizeSessionLabel } from '../../src/session-agent-identity';
import {
  deleteProjectDialog,
  openBoardTarget,
  sessionMatchesFilter,
} from '../../src/session-groups';
import {
  type AgentGroupKey,
  type AgentState,
  agentRowStatusText,
  type SidebarUiState,
  type SpaceSelection,
} from '../../src/sidebar-state';
import {
  agentKindOf,
  effectiveAgentsView,
  hasAgentFilters,
  machineGroupKey,
  viewSpaceRows,
} from '../../src/sidebar-view';
import { staleSessionIds } from '../../src/stale-sessions';
import type { AgentDefinition, Project, Session } from '../../src/types';
import { post } from '../bridge';
import { agentRowTooltip } from '../card-fields';
import { MCP_STR } from '../conduit-mcp-strings';
import { requestHost } from '../host-request';
import { IconBoard, IconPencil, IconPlus, IconSearch, IconSettings, IconTrash } from '../icons';
import { MACHINES_STR } from '../machines-strings';
import { cardMcpStatus } from '../mcp-card-status';
import { type MoveGrip, panelMoveDragProps } from '../panel-move-grip';
import { type MoveSession, projectAnnouncer } from '../project-announcer';
import type { RemoteManage } from '../remote-manage';
import { type RemoteKey, type RemoteSessionRow as RemoteRow, remoteNode } from '../remote-sessions';
import { computeWindow } from '../review-window';
import {
  applyRowClick,
  descendantIds,
  NO_SELECTION,
  pruneSelection,
  type RowMenuScope,
  type RowSelection,
  selectPlain,
} from '../sidebar-selection';
import { SIDEBAR_STR } from '../sidebar-strings';
import { useSidebarTreeState } from '../sidebar-tree-state';
import { agentViewCounts, buildAgentsViewMenu, buildSpacesViewMenu } from '../sidebar-view-menu';
import { buildAgentsPaneMenu } from '../sort-filter-menu';
import { pushToast } from '../toast-store';
import type { ConfirmState } from './confirm-dialog';
import { ContextMenu, type MenuItem, type MenuState } from './context-menu';
import { EmptyState } from './empty-state';
import {
  AgentGroupHeader,
  type MenuAt,
  type SpaceDropHandlers,
  SpaceRow,
} from './project-group-header';
import type { RefusalChipData } from './refusal-chip';
import { RemoteSessionRow, remoteSessionIcon } from './remote-session-row';
import { AgentRow, RenameInput, type RowGuides } from './session-card';
import { ViewMenu } from './view-menu';

const GROUP_NAV = 'group:';
const groupNavId = (g: AgentGroupKey) => `${GROUP_NAV}${g}`;
const isGroupNavId = (id: string) => id.startsWith(GROUP_NAV);

/** One rendered local row of the flattened, unfolded forest: the pointer and keyboard order. */
interface FlatRow {
  id: string;
  guides: RowGuides;
  lastChild: boolean;
}

type TreeItem =
  | { kind: 'group'; key: AgentGroupKey; navId: string; group: AgentTreeGroup }
  | { kind: 'row'; key: string; navId: string; row: FlatRow; group: AgentGroupKey };

const WINDOW_THRESHOLD = 100;
const EMPTY_MEASUREMENTS = new Map<number, number>();

/**
 * Depth-first over each unfolded group, iteratively (ancestry comes from persisted, possibly
 * malformed records). Guides say, per ancestor level, whether that ancestor has a later sibling,
 * so its vertical connector carries on past this row.
 */
function flattenGroup(model: AgentTreeModel, rootIds: readonly string[]): FlatRow[] {
  const out: FlatRow[] = [];
  const stack: FlatRow[] = rootIds.map((id) => ({ id, guides: [], lastChild: true })).reverse();
  while (stack.length > 0) {
    const curr = stack.pop();
    if (!curr) break;
    const row = model.rows[curr.id];
    if (!row) continue;
    out.push(curr);
    if (row.folded) continue;
    const guides = row.depth === 0 ? [] : [...curr.guides, !curr.lastChild];
    for (let i = row.childIds.length - 1; i >= 0; i--)
      stack.push({ id: row.childIds[i], guides, lastChild: i === row.childIds.length - 1 });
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
  onCloseAll,
  onCloseAllStale,
  onRename,
  onRelaunch,
  onOpenSettings,
  settingsCombo,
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
  onOpenBoard,
  onConfirm,
  sessionsLoaded = true,
  remoteRows,
  linksPanel,
  activeRemoteId,
  onSelectRemote,
  onCloseRemote,
  onManageRemote,
  onNewRemote,
  onUpdateRemote,
  onMoveSession,
  externalTreeParentIds,
  expandTreeParent,
  machines,
}: {
  /** This window's sessions; the tree orders them, so the incoming order is not used. */
  sessions: Session[];
  expandTreeParent?: (id: string) => void;
  externalTreeParentIds?: readonly string[];
  machines?: readonly import('../../src/contracts/machines').MachineView[];
  projects: Project[];
  /** Open windows; the delete copy can only count this window's sessions (spec D13). */
  windowCount: number;
  onNewInProject: (projectId: string | null) => void;
  onOpenBoard: (sessionId: string) => void;
  onConfirm: (c: ConfirmState) => void;
  /** False until the first authoritative snapshot: the list shows a placeholder, never a
   *  first-run flash (spec §9 Hydrating). */
  sessionsLoaded?: boolean;
  agents: AgentDefinition[];
  activeId: string | undefined;
  onSelect: (id: string) => void;
  onNew: () => void;
  onKill: (id: string) => void;
  onCloseAll: () => void;
  onCloseAllStale: () => void;
  onRename: (id: string, name: string) => void;
  onRelaunch: (id: string) => void;
  onOpenSettings: () => void;
  /** The live Settings binding, for its tooltip. */
  settingsCombo?: string;
  /** `scope` carries the multi-selection and the row's sub-agents, so the menu can act on them. */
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
  remoteRows: readonly RemoteRow[];
  linksPanel: React.ReactNode;
  activeRemoteId: string | null;
  onSelectRemote: (key: RemoteKey) => void;
  onCloseRemote?: (key: RemoteKey) => void;
  onManageRemote?: RemoteManage['run'];
  onNewRemote?: (row: RemoteRow) => void;
  onUpdateRemote?: (machineId: string) => void;
  onMoveSession: MoveSession;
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

  const [filter, setFilter] = useState('');
  const [filterOpen, setFilterOpen] = useState(false);
  const [menu, setMenu] = useState<MenuState | null>(null);
  // Renderer-only multi-selection (CON-167); never persisted.
  const [selection, setSelection] = useState<RowSelection>(NO_SELECTION);
  const previousActiveRow = useRef<string | undefined>(undefined);
  const activeRow = activeRemoteId === null ? activeId : undefined;
  useEffect(() => {
    const previous = previousActiveRow.current;
    previousActiveRow.current = activeRow;
    if (previous === undefined || previous === activeRow) return;
    // An isolated active-row pick follows navigation. A range still belongs to the user.
    setSelection((current) =>
      current.ids.length === 1 && current.ids[0] === previous ? NO_SELECTION : current,
    );
  }, [activeRow]);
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

  const [renamingRemote, setRenamingRemote] = useState<string | null>(null);
  const [remoteDrag, setRemoteDrag] = useState<RemoteRow | null>(null);
  const online = (row: RemoteRow) => row.machineState === 'up' || row.machineState === 'degraded';
  const manageRemote = (row: RemoteRow) =>
    online(row) &&
    (row.protocolMinor ?? 0) >= AGENT_MANAGE_MIN_MINOR &&
    onManageRemote !== undefined;
  const nodes = useMemo<AgentNode[]>(
    () => [...sessions, ...remoteRows.map((row) => remoteNode(row, projects))],
    [sessions, remoteRows, projects],
  );
  const remoteById = useMemo(() => new Map(remoteRows.map((r) => [r.id, r])), [remoteRows]);
  const linkedMachines = useMemo(
    () =>
      (machines ?? [])
        .map((m) => ({
          id: m.machine_id,
          name: m.machine,
          offline: m.state !== 'up' && m.state !== 'degraded',
        }))
        .sort((a, b) => a.name.localeCompare(b.name)),
    [machines],
  );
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
        showEmptyLoose: remoteDrag !== null,
        runtime,
        askSessionIds,
      }),
    [projects, nodes, runtime, askSessionIds, remoteDrag],
  );
  const visibleSpaceRows = useMemo(
    () =>
      viewSpaceRows(spaceRows, spacesView, { sessions, selectedKey: selectionKey(ui.selection) }),
    [spaceRows, spacesView, sessions, ui.selection],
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
    ];
    onConfirm({
      ...dialog,
      message: lines.join('\n'),
      confirmLabel: SIDEBAR_STR.deleteSpaceConfirm,
      danger: true,
      focusCancel: true,
      onConfirm: () => void projectAnnouncer.deleteSpace(project.id, project.name),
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
      const target = openBoardTarget(project.id, sessions, activeId);
      items = [
        {
          label: SIDEBAR_STR.newAgentInSpace,
          icon: <IconPlus size={13} />,
          onClick: () => onNewInProject(project.id),
        },
        {
          label: SIDEBAR_STR.openBoard,
          icon: <IconBoard size={13} />,
          disabled: target === undefined,
          onClick: () => target !== undefined && onOpenBoard(target),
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

  const moveRemote = (row: RemoteRow, space: string | null) => {
    if (!manageRemote(row) || (row.session.space?.sharedId ?? null) === space) return;
    void onManageRemote?.(row.key, {
      op: 'move',
      sessionId: row.key.sessionId,
      space,
      confirm: { guests: [], rules: [] },
    });
  };

  const spaceDrop = (row: SpaceRowModel): SpaceDropHandlers | undefined => {
    if (row.key === SPACE_KEY_ALL) return undefined;
    const target = row.projectId ?? undefined;
    const project = projects.find((entry) => entry.id === target);
    const shared =
      target === undefined ? null : project?.held ? undefined : project?.sharedIds?.[0];
    const acceptsRemote =
      remoteDrag !== null &&
      manageRemote(remoteDrag) &&
      shared !== undefined &&
      (remoteDrag.session.space?.sharedId ?? null) !== shared;
    const accepts = () => {
      const s = dragIdRef.current ? sessionsById.get(dragIdRef.current) : undefined;
      return s !== undefined && s.projectId !== target ? s : undefined;
    };
    return {
      onDragOver: (e) => {
        if (!accepts() && !acceptsRemote) return;
        e.preventDefault();
        setDropKey(row.key);
      },
      onDragLeave: (e) => {
        if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
        setDropKey((k) => (k === row.key ? null : k));
      },
      onDrop: (e) => {
        e.preventDefault();
        if (remoteDrag && acceptsRemote && shared !== undefined) moveRemote(remoteDrag, shared);
        setRemoteDrag(null);
        const s = accepts();
        if (s)
          onMoveSession(s.id, row.projectId, {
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
            const remote = remoteById.get(node.id);
            const machine = remote && machines?.find((m) => m.machine_id === remote.key.machineId);
            return sessionMatchesFilter(node, filter, {
              projectName: projectName(node.projectId),
              agentLabel: local ? labelFor(local) : (remote?.session.agent ?? ''),
              machineName: machine?.machine ?? remote?.machineName,
            });
          })
          .map((node) => node.id),
      ),
    [nodes, filter, projectName, labelFor, sessionsById, remoteById, machines],
  );
  const kindOf = useCallback(
    (node: AgentNode) => {
      const remote = remoteById.get(node.id);
      if (remote) return agentKindOf(remoteSessionIcon(remote.session));
      const s = sessionsById.get(node.id);
      if (!s) return 'other';
      return agentKindOf(
        resolveAgentIcon({
          session: s,
          agents,
          boundCli: bindings[s.id]?.cli,
          handle: bindings[s.id]?.handle,
        }),
      );
    },
    [agents, bindings, remoteById, sessionsById],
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
  const model = useMemo(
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
  const activeTreeId = activeRemoteId ?? activeId;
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
    return {
      selectedIds: selection.ids.includes(id) ? ids : [],
      subAgentIds: descendantIds((x) => model.rows[x]?.childIds ?? [], id).filter((x) =>
        sessionsById.has(x),
      ),
      move: {
        targets: sessions.filter((s) => !wouldCreateTreeCycle(sessionsById, selected, s.id)),
        run: (parentId) => void reparent(ids, parentId),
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
    () =>
      visibleIds.flatMap((id) => {
        const since = model.rows[id].stateSince;
        return since === 0 && remoteById.has(id) ? [] : [since];
      }),
    [visibleIds, model, remoteById],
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
  const [scroll, setScroll] = useState({ top: 0, height: 600, root: 30, child: 26 });
  const readScroll = useCallback(() => {
    const el = scrollRef.current;
    if (!el || !windowed) return;
    const css = getComputedStyle(el);
    setScroll({
      top: el.scrollTop,
      height: el.clientHeight || 600,
      root: Number.parseFloat(css.getPropertyValue('--density-agent-row-h')) || 30,
      child: Number.parseFloat(css.getPropertyValue('--density-agent-child-h')) || 26,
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
  const rowHeight = (index: number) => {
    const item = items[index];
    return (
      (item.kind === 'group' || model.rows[item.key].depth === 0 ? scroll.root : scroll.child) + 1
    );
  };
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
      gap += rowHeight(index);
      continue;
    }
    if (gap > 0) renderedTreeItems.push({ kind: 'gap', key: `gap:${item.navId}`, height: gap - 1 });
    gap = 0;
    renderedTreeItems.push(item);
  }
  if (gap > 0) renderedTreeItems.push({ kind: 'gap', key: 'gap:end', height: gap - 1 });
  const itemElement = useCallback((navId: string) => {
    const selector = isGroupNavId(navId)
      ? `[data-agent-group="${cssId(navId.slice(GROUP_NAV.length))}"]`
      : `[data-sessionid="${cssId(navId)}"], [data-remote-id="${cssId(navId)}"]`;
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
    let offset = 0;
    for (let i = 0; i < index; i++) offset += rowHeight(i);
    el.scrollTop = offset;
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

  async function reparent(ids: readonly string[], parentId: string | null) {
    const reply = await requestHost(
      (requestId) => ({ type: 'session:reparent', sessionIds: [...ids], parentId, requestId }),
      ['session:opResult'],
      10_000,
    );
    if (!reply?.ok) {
      const message = reply?.reason === 'cycle' ? SIDEBAR_STR.moveCycle : SIDEBAR_STR.moveFailed;
      setTreeAnnouncement(message);
      pushToast({ message, variant: 'error' });
      return;
    }
    if (parentId !== null) expandTreeParent?.(parentId);
    setTreeAnnouncement(
      SIDEBAR_STR.movedAgents(
        ids.length,
        parentId === null ? undefined : sessionsById.get(parentId)?.name,
      ),
    );
    setFocusAfterMove(ids);
  }

  const treeDropHandlers = (parentId: string | null) => ({
    onDragOver: (e: React.DragEvent) => {
      if (!dragIds || wouldCreateTreeCycle(sessionsById, dragIds, parentId)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      if (!treeDrop || treeDrop.parentId !== parentId) setTreeDrop({ parentId });
    },
    onDragLeave: (e: React.DragEvent) => {
      if (e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget)) return;
      setTreeDrop((cur) => (cur?.parentId === parentId ? null : cur));
    },
    onDrop: (e: React.DragEvent) => {
      if (!dragIds) return;
      e.preventDefault();
      e.stopPropagation();
      dragIdRef.current = null;
      setDragIds(null);
      setTreeDrop(null);
      setDropKey(null);
      void reparent([...dragIds], parentId);
    },
  });

  // A focused item that vanished (closed, folded away, filtered) hands focus to its nearest
  // visible ancestor, else the nearest item, else New agent — only if focus was in the tree when
  // it went, or the item's own menu removed it (spec §9).
  const prevNavRef = useRef<readonly string[]>(navIds);
  const prevGroupOfRowRef = useRef(groupOfRow);
  const treeHadFocusRef = useRef(false);
  useEffect(() => {
    const prev = prevNavRef.current;
    const prevGroups = prevGroupOfRowRef.current;
    prevNavRef.current = navIds;
    prevGroupOfRowRef.current = groupOfRow;
    if (focusId === null || navIds.includes(focusId) || !treeHadFocusRef.current) return;
    const active = document.activeElement;
    if (active && active !== document.body && !treeRef.current?.contains(active)) return;
    let next: string | undefined;
    const vanishedRemote = !knownSessionIds.has(focusId) && focusId.startsWith('remote:');
    let p = model.rows[focusId]?.parentId ?? null;
    if (vanishedRemote) {
      const index = prev.indexOf(focusId);
      next = prev.slice(index + 1).find((id) => navIds.includes(id) && !isGroupNavId(id));
    }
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
    if (next !== undefined) focusItem(next);
    else {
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

  const openRemoteMenu = (
    row: RemoteRow,
    at: Pick<MenuState, 'x' | 'y' | 'anchor' | 'keyboard'>,
  ) => {
    noteMenuRow(row.id);
    const items: MenuState['items'] = [
      { label: SIDEBAR_STR.viewMenu.openRemote, onClick: () => onSelectRemote(row.key) },
    ];
    if (manageRemote(row)) {
      items.push(
        { label: SIDEBAR_STR.menu.rename, hint: 'F2', onClick: () => setRenamingRemote(row.id) },
        {
          label: MACHINES_STR.moveRemoteSpace,
          submenu: () => [
            { label: SIDEBAR_STR.noSpace, onClick: () => moveRemote(row, null) },
            ...[...projects]
              .sort((a, b) => a.name.localeCompare(b.name))
              .map((project) => ({
                label: project.name,
                disabled: project.held !== undefined || !project.sharedIds?.length,
                onClick: () => {
                  if (project.sharedIds?.[0]) moveRemote(row, project.sharedIds[0]);
                },
              })),
          ],
        },
      );
      if (row.session.status !== 'running') {
        items.push(
          {
            label: 'Relaunch',
            onClick: () =>
              void onManageRemote?.(row.key, {
                op: 'relaunch',
                sessionId: row.key.sessionId,
              }),
          },
          {
            label: SIDEBAR_STR.menu.close,
            onClick: () =>
              void onManageRemote?.(row.key, {
                op: 'remove',
                sessionId: row.key.sessionId,
              }),
          },
        );
      } else if (onCloseRemote)
        items.push({
          label: SIDEBAR_STR.menu.close,
          onClick: () => onCloseRemote(row.key),
        });
      if (onNewRemote)
        items.push({ label: MACHINES_STR.newAgentRemote, onClick: () => onNewRemote(row) });
    } else if (online(row)) {
      if (row.session.status === 'running' && onCloseRemote)
        items.push({
          label: SIDEBAR_STR.menu.close,
          onClick: () => onCloseRemote(row.key),
        });
      if (
        row.protocolMinor !== undefined &&
        row.protocolMinor < AGENT_MANAGE_MIN_MINOR &&
        onUpdateRemote
      )
        items.push(
          {
            label: MACHINES_STR.remoteManageOld(row.machineName),
            disabled: true,
            onClick: () => {},
          },
          {
            label: MACHINES_STR.remoteUpdateAction,
            onClick: () => onUpdateRemote(row.key.machineId),
          },
        );
    }
    setMenu({ ...at, items });
  };

  const onTreeKey = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'Escape' && selection.ids.length > 0) {
      e.preventDefault();
      setSelection(NO_SELECTION);
      return;
    }
    const el = e.target as HTMLElement;
    if (el.getAttribute('role') !== 'treeitem') return;
    const groupKey = el.dataset.agentGroup as AgentGroupKey | undefined;
    const navId =
      groupKey !== undefined ? groupNavId(groupKey) : (el.dataset.sessionid ?? el.dataset.remoteId);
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
    const remote = remoteById.get(id);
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
        if (remote) onSelectRemote(remote.key);
        else {
          setSelection(selectPlain(id));
          onSelect(id);
        }
        return;
      case ' ':
        e.preventDefault();
        if (remote) return;
        setSelection((cur) => applyRowClick(cur, id, { ctrl: true, shift: false }, visibleRowIds));
        return;
      case 'F2':
        if (remote && !manageRemote(remote)) return;
        e.preventDefault();
        if (remote) setRenamingRemote(remote.id);
        else onSetRenaming(id);
        return;
      case 'ContextMenu':
      case 'F10': {
        if (e.key === 'F10' && !e.shiftKey) return;
        if (remote) {
          e.preventDefault();
          const anchor = el.getBoundingClientRect();
          openRemoteMenu(remote, { x: anchor.left, y: anchor.bottom, anchor, keyboard: true });
          return;
        }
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
  const revealFilter = useCallback(() => {
    setFilterOpen(true);
    setRevealTick((n) => n + 1);
  }, []);
  useEffect(() => {
    if (revealTick > 0) filterRef.current?.focus();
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
    const run = { new: onNew, closeAll: onCloseAll, closeAllStale: onCloseAllStale };
    setMenu({
      x: e.clientX,
      y: e.clientY,
      items: buildAgentsPaneMenu({
        sessionCount: sessions.length,
        staleCount: staleSessionIds(sessions).length,
      }).map((it) => ({
        label: it.label,
        icon: it.action === 'new' ? <IconPlus size={13} /> : <IconTrash size={13} />,
        danger: it.danger,
        disabled: it.disabled,
        separatorBefore: it.separatorBefore,
        onClick: run[it.action],
      })),
    });
  };

  // ---- Rows -----------------------------------------------------------------------------------
  const showAll = ui.selection.kind === 'all';
  const tooltipExtra = (s: Session): (string | undefined)[] => {
    const badge = mcpBadges[s.id];
    const link = cardMcpStatus(badge, mcpNotConnected[s.id], mcpEnabled);
    return [
      badge?.unavailable
        ? MCP_STR.unavailable[badge.unavailable]
        : badge?.gate && badge.gate !== 'open'
          ? MCP_STR.gate[badge.gate]
          : undefined,
      s.openedBy && MCP_STR.tools.openedBy(s.openedBy.handle),
      !link
        ? undefined
        : link.kind === 'connected'
          ? MCP_STR.install.connectedTip(link.handle)
          : link.install === 'installed'
            ? MCP_STR.install.notConnectedInstalledTip(link.cli)
            : MCP_STR.install.notConnectedTip(link.cli),
    ];
  };

  const renderRow = (f: FlatRow) => {
    const s = sessionsById.get(f.id);
    const row = model.rows[f.id];
    if (!s || !row) return null;
    const space = showAll ? projectName(s.projectId) : undefined;
    const descendantNeedsYou = row.state !== 'blocked' && row.effectiveState === 'blocked';
    const binding = bindings[s.id];
    const machine =
      s.treeParentId === undefined && s.openedBy?.machineId
        ? machines?.find((entry) => entry.machine_id === s.openedBy?.machineId)
        : undefined;
    const parentNote = row.parentUnavailable
      ? SIDEBAR_STR.parentUnavailable
      : machine?.state === 'down' || machine?.state === 'disabled'
        ? SIDEBAR_STR.parentMachineDisconnected
        : undefined;
    return (
      <AgentRow
        key={s.id}
        session={s}
        refusal={refusalsBySession?.[s.id]}
        onRefusal={onRefusalClick ? (latest) => onRefusalClick(s.id, latest) : undefined}
        row={row}
        parentNote={parentNote}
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
        space={row.depth === 0 ? space : undefined}
        now={now}
        selected={s.id === activeId && activeRemoteId === null}
        multiSelected={selection.ids.includes(s.id)}
        selectionExplicit={selection.ids.length > 0}
        tabbable={s.id === tabId}
        pinned={ui.pinnedIds.includes(s.id)}
        guides={f.guides}
        lastChild={f.lastChild}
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
            dragIdRef.current = null;
            setDragIds(null);
            setTreeDrop(null);
            setDropKey(null);
          },
        }}
      />
    );
  };

  const renderRemote = (f: FlatRow, remote: RemoteRow) => {
    const row = model.rows[f.id];
    return (
      <RemoteSessionRow
        key={remote.id}
        row={remote}
        spaces={projects}
        tree={row}
        now={now}
        level={row.depth + 2}
        guides={f.guides}
        lastChild={f.lastChild}
        selected={activeRemoteId === remote.id}
        tabbable={remote.id === tabId}
        onSelect={() => {
          setFocusId(remote.id);
          onSelectRemote(remote.key);
        }}
        onToggleFold={() => toggleFold(remote.id)}
        editing={renamingRemote === remote.id}
        onRenameEnd={(draft) => {
          setRenamingRemote(null);
          const name = draft === null ? undefined : normalizeSessionLabel(draft);
          if (name && name !== remote.session.label && manageRemote(remote))
            void onManageRemote?.(remote.key, {
              op: 'rename',
              sessionId: remote.key.sessionId,
              name,
            });
          requestAnimationFrame(() => focusItem(remote.id));
        }}
        drag={
          manageRemote(remote)
            ? {
                onDragStart: (event) => {
                  event.dataTransfer.effectAllowed = 'move';
                  event.dataTransfer.setData('text/plain', remote.id);
                  setRemoteDrag(remote);
                },
                onDragEnd: () => {
                  setRemoteDrag(null);
                  setDropKey(null);
                },
              }
            : undefined
        }
        onTooltipEscape={() => setSelection(NO_SELECTION)}
        onContextMenu={(e) => {
          e.preventDefault();
          openRemoteMenu(remote, { x: e.clientX, y: e.clientY });
        }}
        onFocus={() => {
          setFocusId(remote.id);
          treeHadFocusRef.current = true;
        }}
      />
    );
  };
  const liveCount = nodes.filter((s) => s.status === 'running' && !s.remote?.offline).length;
  const agentsMenu = buildAgentsViewMenu(
    agentsView,
    agentViewCounts(nodes, runtime, askSessionIds, { selection: ui.selection, matchingIds }),
    linkedMachines,
    setAgentsView,
  );
  const selected = selectionKey(ui.selection);
  const shown = model.groups.length > 0;

  let empty: React.ReactNode = null;
  if (!sessionsLoaded) empty = <EmptyState role="status" title={SIDEBAR_STR.loading} />;
  else if (nodes.length === 0)
    empty = (
      <EmptyState
        variant="panel"
        title={SIDEBAR_STR.firstRunTitle}
        hint={SIDEBAR_STR.firstRunHint}
        action={
          <button type="button" className="btn btn--primary" onClick={onNew}>
            {SIDEBAR_STR.startAgent}
          </button>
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
        <div className="panel-head__actions">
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
          <ViewMenu
            label={SIDEBAR_STR.viewMenu.spacesLabel}
            model={buildSpacesViewMenu(spacesView, setSpacesView)}
          />
        </div>
      </div>
      <div className="spaces">
        {visibleSpaceRows.map((row) => (
          <SpaceRow
            key={row.key}
            row={row}
            name={spaceName(row)}
            detail={SIDEBAR_STR.agentCount(row.count)}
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
          <div className="space space--neutral">
            <span className="space__tile" aria-hidden />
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

      <div className="panel-head sidebar__section-start">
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
        {!dragIds && liveCount > 0 && (
          <span className="sidebar__live">{SIDEBAR_STR.live(liveCount)}</span>
        )}
        <div className="panel-head__actions">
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
            onClick={() => (showFilter && filter === '' ? setFilterOpen(false) : revealFilter())}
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
          <ViewMenu label={SIDEBAR_STR.viewMenu.agentsLabel} model={agentsMenu} />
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
                ✕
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
              const remote = remoteById.get(it.key);
              return remote ? renderRemote(it.row, remote) : renderRow(it.row);
            })}
          </div>
        )}
      </div>

      {linksPanel}

      <div className="sidebar__foot sidebar__section-start">
        <button
          type="button"
          className="footbtn"
          onClick={onOpenSettings}
          title={SIDEBAR_STR.settingsTip(settingsCombo)}
        >
          <IconSettings size={15} />
          <span>{SIDEBAR_STR.settings}</span>
        </button>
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
