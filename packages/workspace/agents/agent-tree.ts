import {
  type AgentGroupKey,
  type AgentRuntime,
  type AgentState,
  agentOwnState,
  type SidebarUiState,
  type SpaceSelection,
} from '../sidebar-state';
import {
  AGENT_KINDS,
  type AgentKind,
  type AgentsView,
  DEFAULT_AGENTS_VIEW,
  effectiveAgentsView,
  kindGroupKey,
  LOCAL_MACHINE,
  machineGroupKey,
  spaceGroupKey,
} from '../sidebar-view';
import type { Project, Session } from '../types';
import type { AgentNode } from './agent-node';

/**
 * The sidebar's agent forest and Space rows (docs/specs/archive/2026-11-02-sidebar-agent-tree.md §3–§5).
 * Pure and iterative throughout: ancestry comes from persisted, possibly malformed records.
 */

export function sessionTreeParent(session: AgentNode): string | null {
  return session.treeParentId === undefined
    ? (session.openedBy?.sessionId ?? null)
    : session.treeParentId;
}

export function wouldCreateTreeCycle(
  sessions: ReadonlyMap<string, AgentNode>,
  selected: ReadonlySet<string>,
  parentId: string | null,
): boolean {
  const visited = new Set<string>();
  for (let id = parentId; id !== null && !visited.has(id); ) {
    if (selected.has(id)) return true;
    visited.add(id);
    const parent = sessions.get(id);
    id = parent ? sessionTreeParent(parent) : null;
  }
  return false;
}

export interface AgentTreeRow {
  sessionId: string;
  parentId: string | null;
  parentUnavailable?: true;
  depth: number;
  state: AgentState;
  effectiveState: AgentState;
  stateSince: number;
  childIds: string[];
  descendantCount: number;
  childState: AgentState | null;
  folded: boolean;
}
export interface AgentTreeGroup {
  key: AgentGroupKey;
  rootIds: string[];
  folded: boolean;
}
export interface AgentTreeModel {
  rows: Readonly<Record<string, AgentTreeRow>>;
  groups: AgentTreeGroup[];
  visibleIds: string[];
}

const RANK: Record<AgentState, 0 | 1 | 2 | 3 | 4> = {
  blocked: 4,
  done: 3,
  working: 2,
  idle: 1,
  stopped: 0,
};
const STATUS_GROUPS: readonly AgentState[] = ['blocked', 'done', 'working', 'idle', 'stopped'];

export function agentStateRank(state: AgentState): 0 | 1 | 2 | 3 | 4 {
  return RANK[state];
}

const maxState = (a: AgentState, b: AgentState): AgentState => (RANK[a] >= RANK[b] ? a : b);
/** A descendant's Done is a nested mark, not something the ancestor needs viewing for (§5). */
const discount = (s: AgentState): AgentState => (s === 'done' ? 'idle' : s);
const byId = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

export function inSelection(s: AgentNode, selection: SpaceSelection): boolean {
  if (selection.kind === 'all') return true;
  if (selection.kind === 'none') return s.projectId === undefined;
  return s.projectId === selection.projectId;
}

/** A row the runtime has not seen yet ages from lastActiveAt, never from the future. */
function sinceFallback(s: AgentNode): number {
  const now = Date.now();
  return Number.isFinite(s.lastActiveAt) ? Math.min(s.lastActiveAt, now) : now;
}

/** Without a seen entry the id is baselined, so it can never read as Done. */
function ownState(s: AgentNode, runtime: AgentRuntime, asks: ReadonlySet<string>): AgentState {
  return agentOwnState(s, runtime.seen[s.id] ?? Number.POSITIVE_INFINITY, asks.has(s.id));
}

/** Running only, Needs you (own state, so a lead is never kept for its helper) and the kinds. */
function passesFilters(
  s: AgentNode,
  view: AgentsView,
  runtime: AgentRuntime,
  asks: ReadonlySet<string>,
  kindOf: (s: AgentNode) => AgentKind,
): boolean {
  if (view.runningOnly && (s.status !== 'running' || s.remote?.offline)) return false;
  if (view.machines.length > 0 && !view.machines.includes(s.remote?.machineId ?? LOCAL_MACHINE))
    return false;
  if (view.needsYou && ownState(s, runtime, asks) !== 'blocked') return false;
  return view.kinds.length === 0 || view.kinds.includes(kindOf(s));
}

/** Cuts every cycle at its lexically smallest id, in place. */
function breakCycles(parent: Map<string, string | null>): void {
  const mark = new Map<string, 1 | 2>();
  for (const start of [...parent.keys()].sort(byId)) {
    const path: string[] = [];
    let cur: string | null | undefined = start;
    while (cur != null && !mark.has(cur)) {
      mark.set(cur, 1);
      path.push(cur);
      cur = parent.get(cur);
    }
    if (cur != null && mark.get(cur) === 1) {
      const cycle = path.slice(path.indexOf(cur));
      const cut = cycle.reduce((a, b) => (b < a ? b : a));
      parent.set(cut, null);
    }
    for (const id of path) mark.set(id, 2);
  }
}

const byName = (a: AgentNode | undefined, b: AgentNode | undefined) =>
  (a?.name ?? '').localeCompare(b?.name ?? '', undefined, { sensitivity: 'base', numeric: true });

export function buildAgentTree(input: {
  sessions: readonly AgentNode[];
  knownSessionIds?: ReadonlySet<string>;
  runtime: AgentRuntime;
  ui: SidebarUiState;
  matchingIds: ReadonlySet<string>;
  askSessionIds: ReadonlySet<string>;
  /** The ⋯ menu's options; absent = the defaults, which are the sidebar as it was. */
  view?: AgentsView;
  /** Which agent family a session belongs to (the kind filter and By agent type). */
  kindOf?: (s: AgentNode) => AgentKind;
  /** The Spaces in panel order: the By space groups follow it. */
  spaces?: readonly { id: string }[];
  machines?: readonly { id: string }[];
}): AgentTreeModel {
  const { runtime, ui } = input;
  const machines = input.machines ?? [];
  const view = effectiveAgentsView(
    input.view ?? DEFAULT_AGENTS_VIEW,
    new Set(machines.map((m) => m.id)),
  );
  const kindOf = input.kindOf ?? (() => 'other' as const);
  const included = input.sessions.filter(
    (s) =>
      inSelection(s, ui.selection) &&
      input.matchingIds.has(s.id) &&
      passesFilters(s, view, runtime, input.askSessionIds, kindOf),
  );
  const byKey = new Map(included.map((s) => [s.id, s]));
  const known = input.knownSessionIds ?? new Set(input.sessions.map((s) => s.id));
  const pinned = ui.pinnedIds.filter((id) => byKey.has(id));
  const pinnedSet = new Set(pinned);

  const all = new Map(input.sessions.map((s) => [s.id, s]));
  /** A parent that a filter hides passes its subagents on to the next one up. */
  function nearestShown(s: AgentNode) {
    const seen = new Set([s.id]);
    for (let p = sessionTreeParent(s); p !== null && !seen.has(p); ) {
      const shown = byKey.get(p);
      if (shown) return shown;
      seen.add(p);
      const hidden = all.get(p);
      p = hidden ? sessionTreeParent(hidden) : null;
    }
    return undefined;
  }
  const parent = new Map<string, string | null>();
  for (const s of included) {
    const above = pinnedSet.has(s.id) ? undefined : nearestShown(s);
    const sameMachine =
      view.group !== 'machine' || above?.remote?.machineId === s.remote?.machineId;
    parent.set(s.id, above && sameMachine ? above.id : null);
  }
  breakCycles(parent);

  const children = new Map<string, string[]>(included.map((s) => [s.id, []]));
  for (const [id, p] of parent) if (p !== null) children.get(p)?.push(id);
  const roots = included.filter((s) => parent.get(s.id) === null).map((s) => s.id);

  const own = new Map(included.map((s) => [s.id, ownState(s, runtime, input.askSessionIds)]));
  const depth = new Map<string, number>();
  const order: string[] = [];
  for (const r of roots) depth.set(r, 0);
  const queue = [...roots];
  for (let i = 0; i < queue.length; i++) {
    const id = queue[i];
    order.push(id);
    for (const c of children.get(id) ?? []) {
      depth.set(c, (depth.get(id) ?? 0) + 1);
      queue.push(c);
    }
  }

  const subtreeMax = new Map<string, AgentState>();
  const descMax = new Map<string, AgentState | null>();
  const descCount = new Map<string, number>();
  for (let i = order.length - 1; i >= 0; i--) {
    const id = order[i];
    let best: AgentState | null = null;
    let count = 0;
    for (const c of children.get(id) ?? []) {
      const m = subtreeMax.get(c) ?? 'stopped';
      best = best === null ? m : maxState(best, m);
      count += 1 + (descCount.get(c) ?? 0);
    }
    const self = discount(own.get(id) ?? 'stopped');
    subtreeMax.set(id, best === null ? self : maxState(self, best));
    descMax.set(id, best);
    descCount.set(id, count);
  }

  const rows: Record<string, AgentTreeRow> = {};
  for (const id of order) {
    const s = byKey.get(id);
    if (!s) continue;
    const d = depth.get(id) ?? 0;
    const mine = own.get(id) ?? 'stopped';
    const state = d === 0 ? mine : discount(mine);
    const below = descMax.get(id) ?? null;
    const kids = children.get(id) ?? [];
    const requested = sessionTreeParent(s);
    rows[id] = {
      sessionId: id,
      parentId: parent.get(id) ?? null,
      ...(requested !== null && !known.has(requested) ? { parentUnavailable: true } : {}),
      depth: d,
      state,
      effectiveState: below === null ? state : maxState(state, below),
      stateSince: runtime.stateSince[id] ?? sinceFallback(s),
      childIds: kids,
      descendantCount: descCount.get(id) ?? 0,
      childState: below,
      folded: kids.length > 0 && ui.foldedSessions.includes(id),
    };
  }

  // 'recent' is the order the sidebar has always had: Needs you rises, then the latest state change.
  const compare = (a: string, b: string): number => {
    const ra = rows[a];
    const rb = rows[b];
    const rank = RANK[rb.effectiveState] - RANK[ra.effectiveState];
    switch (view.sort) {
      case 'name':
        return byName(byKey.get(a), byKey.get(b)) || byId(a, b);
      case 'status':
        return rank || byName(byKey.get(a), byKey.get(b)) || byId(a, b);
      case 'created':
        return (byKey.get(b)?.createdAt ?? 0) - (byKey.get(a)?.createdAt ?? 0) || byId(a, b);
      default:
        return (
          rank ||
          rb.stateSince - ra.stateSince ||
          (byKey.get(a)?.createdAt ?? 0) - (byKey.get(b)?.createdAt ?? 0) ||
          byId(a, b)
        );
    }
  };
  for (const row of Object.values(rows)) row.childIds.sort(compare);

  const folds = new Set(ui.foldedGroups);
  const groups: AgentTreeGroup[] = [];
  if (pinned.length > 0)
    groups.push({ key: 'pinned', rootIds: pinned, folded: folds.has('pinned') });
  const unpinned = roots.filter((id) => !pinnedSet.has(id));
  const push = (key: AgentGroupKey, ids: string[]) => {
    if (ids.length > 0)
      groups.push({ key, rootIds: ids.sort(compare), folded: key !== 'flat' && folds.has(key) });
  };
  // A root decides its group; its helpers follow it wherever they would have landed alone.
  if (view.group === 'none') push('flat', unpinned);
  else if (view.group === 'space') {
    const listed = (input.spaces ?? []).map((sp) => spaceGroupKey(sp.id));
    // A root whose Space is not listed (deleted elsewhere, not yet synced) joins the no-Space group
    // instead of vanishing.
    const placed = (id: string) => {
      const key = spaceGroupKey(byKey.get(id)?.projectId);
      return listed.includes(key) ? key : spaceGroupKey(undefined);
    };
    for (const key of [...listed, spaceGroupKey(undefined)])
      push(
        key,
        unpinned.filter((id) => placed(id) === key),
      );
  } else if (view.group === 'machine') {
    const listed = new Set([
      machineGroupKey(undefined),
      ...machines.map(({ id }) => machineGroupKey(id)),
    ]);
    const missing = new Map<ReturnType<typeof machineGroupKey>, string>();
    for (const node of included) {
      if (!node.remote) continue;
      const key = machineGroupKey(node.remote.machineId);
      if (!listed.has(key)) missing.set(key, node.remote.machineName);
    }
    const extras = [...missing].sort((a, b) => a[1].localeCompare(b[1])).map(([key]) => key);
    for (const key of [...listed, ...extras])
      push(
        key,
        unpinned.filter((id) => machineGroupKey(byKey.get(id)?.remote?.machineId) === key),
      );
  } else if (view.group === 'type') {
    for (const kind of AGENT_KINDS)
      push(
        kindGroupKey(kind),
        unpinned.filter((id) => {
          const s = byKey.get(id);
          return s !== undefined && kindOf(s) === kind;
        }),
      );
  } else {
    for (const key of STATUS_GROUPS)
      push(
        key,
        unpinned.filter((id) => rows[id].effectiveState === key),
      );
  }

  const visibleIds: string[] = [];
  for (const g of groups) {
    if (g.folded) continue;
    const stack = [...g.rootIds].reverse();
    while (stack.length > 0) {
      const id = stack.pop() as string;
      visibleIds.push(id);
      const row = rows[id];
      if (!row.folded)
        for (let i = row.childIds.length - 1; i >= 0; i--) stack.push(row.childIds[i]);
    }
  }
  return { rows, groups, visibleIds };
}

/**
 * The active agent's row is always visible, like an explorer's reveal: unfold its group and every
 * folded ancestor. Returns `ui` itself when nothing needs to change, or the id is not in the tree
 * (filtered or out of the selected Space).
 */
export function revealActive(
  ui: SidebarUiState,
  tree: AgentTreeModel,
  activeId: string | null | undefined,
): SidebarUiState {
  if (activeId === null || activeId === undefined || !tree.rows[activeId]) return ui;
  const unfoldSessions = new Set<string>();
  let root = activeId;
  for (let p = tree.rows[activeId].parentId; p !== null; p = tree.rows[p]?.parentId ?? null) {
    if (ui.foldedSessions.includes(p)) unfoldSessions.add(p);
    root = p;
  }
  const group = tree.groups.find((g) => g.rootIds.includes(root));
  const groupKey = group !== undefined && ui.foldedGroups.includes(group.key) ? group.key : null;
  if (groupKey === null && unfoldSessions.size === 0) return ui;
  return {
    ...ui,
    foldedGroups: ui.foldedGroups.filter((g) => g !== groupKey),
    foldedSessions: ui.foldedSessions.filter((id) => !unfoldSessions.has(id)),
  };
}

export type SpaceHue = 'green' | 'violet' | 'blue' | 'accent' | 'neutral';
export interface SpaceRowModel {
  key: string;
  projectId: string | null;
  name: string;
  letter: string;
  hue: SpaceHue;
  state: AgentState | null;
  count: number;
  machines: string[];
}

const HUES: readonly SpaceHue[] = ['green', 'violet', 'blue', 'accent'];

/** FNV-1a over the canonical shared id or the original local id (§3). */
function hueOf(projectId: string): SpaceHue {
  let h = 0x811c9dc5;
  for (let i = 0; i < projectId.length; i++) {
    h ^= projectId.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return HUES[h % HUES.length];
}

export function buildSpaceRows(input: {
  projects: readonly Project[];
  sessions: readonly AgentNode[];
  runtime: AgentRuntime;
  askSessionIds: ReadonlySet<string>;
}): SpaceRowModel[] {
  const { sessions, runtime, askSessionIds } = input;
  const stateOf = (members: readonly AgentNode[]): AgentState | null => {
    let best: AgentState | null = null;
    for (const s of members) {
      const st = ownState(s, runtime, askSessionIds);
      best = best === null ? st : maxState(best, st);
    }
    return best;
  };
  const letterOf = (name: string) => (Array.from(name.trim())[0] ?? '').toLocaleUpperCase();
  const rows: SpaceRowModel[] = [
    {
      key: 'all',
      projectId: null,
      name: 'All',
      letter: '',
      hue: 'neutral',
      state: stateOf(sessions),
      count: sessions.length,
      machines: [],
    },
  ];
  for (const p of [...input.projects].sort((a, b) => a.order - b.order || byId(a.id, b.id))) {
    const members = sessions.filter((s) => s.projectId === p.id);
    const machines = new Map<string, string>();
    for (const member of members) {
      if (!member.remote) {
        machines.clear();
        break;
      }
      machines.set(member.remote.machineId, member.remote.machineName);
    }
    rows.push({
      key: p.id,
      projectId: p.id,
      name: p.name,
      letter: letterOf(p.name),
      hue: hueOf(p.sharedIds?.[0] ?? p.id),
      state: stateOf(members),
      count: members.length,
      machines: [...machines.values()].sort((a, b) => a.localeCompare(b)),
    });
  }
  const loose = sessions.filter((s) => s.projectId === undefined);
  if (loose.length > 0)
    rows.push({
      key: 'no-space',
      projectId: null,
      name: 'No space',
      letter: '',
      hue: 'neutral',
      state: stateOf(loose),
      count: loose.length,
      machines: [],
    });
  return rows;
}
