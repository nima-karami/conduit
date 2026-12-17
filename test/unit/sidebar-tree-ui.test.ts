// @vitest-environment jsdom

import { act, createElement, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { needYouEntries, presentationSessions } from '../../src/attention';
import type { MachineView } from '../../src/contracts/machines';
import { defaultSidebarUi, type SidebarUiState } from '../../src/sidebar-state';
import {
  type AgentsView,
  DEFAULT_AGENTS_VIEW,
  DEFAULT_SPACES_VIEW,
  type SpacesView,
} from '../../src/sidebar-view';
import type { Project, Session } from '../../src/types';
import { Sidebar } from '../../webview/components/sidebar';
import { projectAnnouncer } from '../../webview/project-announcer';
import type { RemoteKey, RemoteSessionRow } from '../../webview/remote-sessions';
import { remoteKeyId } from '../../webview/remote-sessions';
import type { RowMenuScope } from '../../webview/sidebar-selection';
import {
  type SidebarTreeContextValue,
  SidebarTreeProvider,
} from '../../webview/sidebar-tree-state';

const requests = vi.hoisted(() => [] as unknown[]);
vi.mock('../../webview/host-request', () => ({
  requestHost: (build: (id: number) => unknown) => {
    requests.push(build(1));
    return Promise.resolve(null);
  },
}));
vi.mock('../../webview/bridge', async (orig) => ({
  ...(await orig<typeof import('../../webview/bridge')>()),
  post: () => {},
}));

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  Element.prototype.scrollIntoView = () => {};
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
      unobserve() {}
    },
  );
});

let root: Root | null = null;
afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  document.body.innerHTML = '';
  requests.length = 0;
  vi.useRealTimers();
});

const NOW = 100 * 60_000;

it('App presentation suppresses snoozed reasons in Sidebar and footer while preserving asks', async () => {
  const raw = [session('blocked', { attentionReason: 'blocked', needsAttention: true })];
  const snoozed = new Map([['blocked', NOW + 1000]]);
  const sessions = presentationSessions(raw, snoozed, NOW);
  await render({ sessions });
  expect(rowEl('blocked').getAttribute('aria-label')).toBe('blocked, Idle');
  expect(needYouEntries(raw, [], snoozed, NOW)).toEqual([]);
  expect(raw[0].attentionReason).toBe('blocked');
  await act(async () => root?.unmount());
  root = null;
  await render({ sessions, tree: { askSessionIds: new Set(['blocked']) } });
  expect(rowEl('blocked').getAttribute('aria-label')).toBe('blocked, Needs you');
});

function session(id: string, o: Partial<Session> = {}): Session {
  return {
    id,
    name: id,
    agentId: 'shell:cmd',
    home: `/w/${id}`,
    roots: [],
    status: 'running',
    createdAt: 0,
    lastActiveAt: NOW,
    ...o,
  };
}

const projects: Project[] = [
  { id: 'p-a', name: 'Alpha', order: 0 },
  { id: 'p-b', name: 'Beta', order: 1 },
];

interface Setup {
  sessions: Session[];
  ui?: Partial<SidebarUiState>;
  tree?: Partial<SidebarTreeContextValue>;
  activeId?: string;
  onSelect?: (id: string) => void;
  onContextMenu?: (e: React.MouseEvent, s: Session, scope: RowMenuScope) => void;
  onSetRenaming?: (id: string | null) => void;
  onKill?: (id: string) => void;
  onNew?: () => void;
  sessionsLoaded?: boolean;
  renamingId?: string;
  onRowMenu?: (s: Session, at: { anchor: unknown; keyboard: true }) => void;
  remote?: RemoteSessionRow[];
  spaces?: Project[];
  machines?: MachineView[];
  agentsView?: Partial<AgentsView>;
  activeRemoteId?: string | null;
  onSelectRemote?: (key: RemoteKey) => void;
  onCloseRemote?: (key: RemoteKey) => void;
  onManageRemote?: import('../../webview/remote-manage').RemoteManage['run'];
  onNewRemote?: (row: RemoteSessionRow) => void;
  onUpdateRemote?: (machineId: string) => void;
}

const spies = {
  updateUi: vi.fn<(ui: SidebarUiState) => void>(),
  reportVisibleIds: vi.fn<(ids: readonly string[]) => void>(),
};
let bumpFilter: () => void = () => {};
let setActive: (next: string) => void = () => {};
let setSessions: (next: Session[]) => void = () => {};
let setRemote: (next: RemoteSessionRow[]) => void = () => {};

async function render(s: Setup) {
  spies.updateUi.mockClear();
  spies.reportVisibleIds.mockClear();
  function Harness() {
    const [ui, setUi] = useState<SidebarUiState>({ ...defaultSidebarUi(), ...s.ui });
    const [filterRequest, setFilterRequest] = useState(0);
    bumpFilter = () => setFilterRequest((n) => n + 1);
    const [agentsView, setAgentsView] = useState<AgentsView>({
      ...DEFAULT_AGENTS_VIEW,
      ...s.agentsView,
    });
    const [spacesView, setSpacesView] = useState<SpacesView>(DEFAULT_SPACES_VIEW);
    const [activeId, setCurrent] = useState(s.activeId);
    setActive = setCurrent;
    const [sessions, setList] = useState(s.sessions);
    setSessions = setList;
    const [remoteRows, setRemoteRows] = useState(s.remote ?? []);
    setRemote = setRemoteRows;
    const value: SidebarTreeContextValue = {
      ui,
      hydrated: true,
      runtime: { seen: {}, stateSince: {} },
      askSessionIds: new Set(),
      bindings: {},
      filterRequest,
      requestFilter: () => {},
      updateUi: (next) => {
        spies.updateUi(next);
        setUi(next);
      },
      agentsView,
      spacesView,
      setAgentsView,
      setSpacesView,
      reportVisibleIds: spies.reportVisibleIds,
      ...s.tree,
    };
    return createElement(
      SidebarTreeProvider,
      { value },
      createElement(Sidebar, {
        sessions,
        projects: s.spaces ?? projects,
        windowCount: 1,
        onNewInProject: () => {},
        onOpenBoard: () => {},
        onConfirm: () => {},
        agents: [],
        activeId,
        onSelect: s.onSelect ?? (() => {}),
        onNew: s.onNew ?? (() => {}),
        onKill: s.onKill ?? (() => {}),
        onCloseAll: () => {},
        onCloseAllStale: () => {},
        onRename: () => {},
        onRelaunch: () => {},
        onOpenSettings: () => {},
        onContextMenu: s.onContextMenu,
        mcpBadges: {},
        mcpNotConnected: {},
        mcpEnabled: false,
        onSetRenaming: s.onSetRenaming ?? (() => {}),
        renamingId: s.renamingId,
        onRowMenu: s.onRowMenu,
        sessionsLoaded: s.sessionsLoaded,
        remoteRows,
        machines: s.machines,
        linksPanel: null,
        onMoveSession: (id, projectId, text) =>
          projectAnnouncer.moveSession(id, projectId, text, () => {}),
        activeRemoteId: s.activeRemoteId ?? null,
        onSelectRemote: s.onSelectRemote ?? (() => {}),
        onCloseRemote: s.onCloseRemote,
        onManageRemote: s.onManageRemote,
        onNewRemote: s.onNewRemote,
        onUpdateRemote: s.onUpdateRemote,
      }),
    );
  }
  const host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root?.render(createElement(Harness)));
}

const q = <T extends Element = HTMLElement>(sel: string) => document.querySelector(sel) as T;
const qa = <T extends Element = HTMLElement>(sel: string) => [...document.querySelectorAll<T>(sel)];
const rowEl = (id: string) => q(`.session[data-sessionid="${id}"]`);
const rowIds = () => qa('.session[role="treeitem"]').map((el) => el.dataset.sessionid);
const click = async (el: Element | null) => act(async () => (el as HTMLElement).click());
async function key(el: Element, k: string, init: KeyboardEventInit = {}) {
  await act(async () => {
    el.dispatchEvent(
      new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...init }),
    );
  });
}

/** Parent p (Alpha) with child c (Beta) and grandchild g (Alpha); loose l has no Space. */
const family = () => [
  session('p', { projectId: 'p-a', createdAt: 1 }),
  session('c', { projectId: 'p-b', openedBy: { sessionId: 'p', handle: 'p-1' }, createdAt: 2 }),
  session('g', { projectId: 'p-a', openedBy: { sessionId: 'c', handle: 'c-1' }, createdAt: 3 }),
  session('l', { createdAt: 4 }),
];

describe('selector contract', () => {
  it('one [data-agent-tree] tree named Agents, with status groups and treeitems', async () => {
    await render({ sessions: family(), activeId: 'c' });
    const tree = q('[data-agent-tree]');
    expect(tree.getAttribute('role')).toBe('tree');
    expect(tree.getAttribute('aria-label')).toBe('Agents');
    const group = q('button.proj__label[data-agent-group="idle"]');
    expect(group.getAttribute('aria-expanded')).toBe('true');
    // Two roots (p and l); the descendants are not counted.
    expect(group.getAttribute('aria-label')).toBe('Idle (2)');
    // One flat list: headers and rows are all direct children of the tree.
    expect(group.getAttribute('role')).toBe('treeitem');
    expect(group.getAttribute('aria-level')).toBe('1');
    expect(group.parentElement).toBe(tree);
    expect(rowEl('g').parentElement).toBe(tree);
    expect(tree.querySelector('[role="group"], [role="none"]')).toBeNull();
    expect(rowIds()).toEqual(['p', 'c', 'g', 'l']);
    expect(rowEl('p').getAttribute('aria-level')).toBe('2');
    expect(rowEl('c').getAttribute('aria-level')).toBe('3');
    expect(rowEl('g').getAttribute('aria-level')).toBe('4');
    expect(rowEl('c').getAttribute('aria-selected')).toBe('true');
    expect(rowEl('p').getAttribute('aria-selected')).toBe('false');
    expect(rowEl('p').getAttribute('aria-expanded')).toBe('true');
    expect(rowEl('l').hasAttribute('aria-expanded')).toBe(false);
  });

  it('row names carry the Space only under All', async () => {
    await render({ sessions: family() });
    expect(rowEl('p').getAttribute('aria-label')).toBe('p, Idle, Alpha');
    expect(rowEl('l').getAttribute('aria-label')).toBe('l, Idle');
    expect(rowEl('p').querySelector('.session__space')?.textContent).toBe(' · Alpha');
    // Children carry it in the name only, not as a dim suffix.
    expect(rowEl('c').querySelector('.session__space')).toBeNull();
  });

  it('Spaces: All, each Space and No space, pressed per selection', async () => {
    await render({ sessions: family() });
    expect(qa('button[data-space-id]').map((b) => b.dataset.spaceId)).toEqual([
      'all',
      'p-a',
      'p-b',
      'no-space',
    ]);
    expect(q('button[data-space-id="all"]').getAttribute('aria-pressed')).toBe('true');
    expect(q('button[data-space-id="all"]').getAttribute('aria-label')).toBe('All');
    expect(q('button[data-space-id="no-space"]').getAttribute('aria-label')).toBe('No space');
    expect(q('button[data-space-id="p-a"]').getAttribute('aria-label')).toBe('Alpha');
    const desc = q('button[data-space-id="all"]').getAttribute('aria-describedby') ?? '';
    expect(document.getElementById(desc)?.textContent).toBe('4 agents');
  });

  it('No space hides when nothing is loose', async () => {
    await render({ sessions: [session('a', { projectId: 'p-a' })] });
    expect(q('button[data-space-id="no-space"]')).toBeNull();
    expect(q('button[data-space-id="p-b"]')).not.toBeNull();
  });

  it('a descendant that needs you promotes the root and says so in its name', async () => {
    const sessions = family();
    sessions[2] = { ...sessions[2], attentionReason: 'blocked' };
    await render({ sessions });
    const header = q('button.proj__label[data-agent-group="blocked"]');
    expect(header.getAttribute('aria-label')).toBe('Needs you (1)');
    expect(rowEl('p').className).toContain('session--attention');
    expect(rowEl('p').getAttribute('aria-label')).toBe('p, Idle, Alpha, a sub-agent needs you');
    expect(rowEl('g').getAttribute('aria-label')).toBe('g, Needs you, Alpha');
  });
});

describe('Space filter', () => {
  it('selecting a Space persists it and re-roots cross-Space children', async () => {
    await render({ sessions: family() });
    await click(q('button[data-space-id="p-b"]'));
    expect(spies.updateUi).toHaveBeenLastCalledWith(
      expect.objectContaining({ selection: { kind: 'space', projectId: 'p-b' } }),
    );
    expect(rowIds()).toEqual(['c']);
    expect(rowEl('c').getAttribute('aria-level')).toBe('2');
    expect(rowEl('c').getAttribute('aria-label')).toBe('c, Idle');
    await click(q('button[data-space-id="no-space"]'));
    expect(rowIds()).toEqual(['l']);
  });

  it('an empty selected Space says so', async () => {
    await render({ sessions: family(), ui: { selection: { kind: 'space', projectId: 'p-x' } } });
    expect(q('[data-agent-tree]')).toBeNull();
    expect(document.body.textContent).toContain('No agents in this space');
  });
});

describe('keyboard', () => {
  it('one tab stop; arrows, Home and End walk the visible order', async () => {
    await render({ sessions: family(), activeId: 'c' });
    expect(qa('[role="treeitem"][tabindex="0"]').map((e) => e.dataset.sessionid)).toEqual(['c']);
    expect(q('button.proj__label').getAttribute('tabindex')).toBe('-1');
    for (const b of qa('.session button')) expect(b.getAttribute('tabindex')).toBe('-1');
    await act(async () => rowEl('c').focus());
    await key(rowEl('c'), 'ArrowDown');
    expect(document.activeElement).toBe(rowEl('g'));
    await key(rowEl('g'), 'End');
    expect(document.activeElement).toBe(rowEl('l'));
    // Home and Up reach the group header, a treeitem of its own.
    const header = q('button.proj__label[data-agent-group="idle"]');
    await key(rowEl('l'), 'Home');
    expect(document.activeElement).toBe(header);
    await key(header, 'ArrowDown');
    expect(document.activeElement).toBe(rowEl('p'));
    await key(rowEl('p'), 'ArrowUp');
    expect(document.activeElement).toBe(header);
    expect(qa('[role="treeitem"][tabindex="0"]')).toEqual([header]);
  });

  it('Left folds then goes to the parent; Right unfolds then enters the first child', async () => {
    await render({ sessions: family() });
    await act(async () => rowEl('c').focus());
    await key(rowEl('c'), 'ArrowLeft');
    expect(spies.updateUi).toHaveBeenLastCalledWith(
      expect.objectContaining({ foldedSessions: ['c'] }),
    );
    expect(rowEl('g')).toBeNull();
    expect(document.activeElement).toBe(rowEl('c'));
    await key(rowEl('c'), 'ArrowLeft');
    expect(document.activeElement).toBe(rowEl('p'));
    await key(rowEl('c'), 'ArrowRight');
    expect(rowEl('g')).not.toBeNull();
    await key(rowEl('c'), 'ArrowRight');
    expect(document.activeElement).toBe(rowEl('g'));
  });

  it('folding the parent of the focused row hands focus to the parent', async () => {
    await render({ sessions: family() });
    await act(async () => rowEl('g').focus());
    await click(rowEl('p').querySelector('[data-agent-action="fold"]'));
    expect(rowEl('g')).toBeNull();
    expect(document.activeElement).toBe(rowEl('p'));
    expect(rowEl('p').querySelector('.session__kids')?.textContent).toBe('2');
  });

  it('click and Enter select the agent; F2 renames; buttons never activate the row', async () => {
    const onSelect = vi.fn();
    const onSetRenaming = vi.fn();
    const onKill = vi.fn();
    await render({ sessions: family(), onSelect, onSetRenaming, onKill });
    await click(rowEl('l').querySelector('[data-agent-action="select"]'));
    expect(onSelect).toHaveBeenCalledWith('l');
    onSelect.mockClear();
    await key(rowEl('l'), 'Enter');
    expect(onSelect).toHaveBeenCalledWith('l');
    await key(rowEl('l'), 'F2');
    expect(onSetRenaming).toHaveBeenCalledWith('l');
    onSelect.mockClear();
    await click(rowEl('l').querySelector('[data-agent-action="close"]'));
    expect(onKill).toHaveBeenCalledWith('l');
    await click(rowEl('l').querySelector('[data-agent-action="pin"]'));
    expect(onSelect).not.toHaveBeenCalled();
    await click(rowEl('l').querySelector('[data-agent-action="select"]'));
    expect(onSelect).toHaveBeenCalledTimes(1);
  });

  it('reports the visible order on change only', async () => {
    await render({ sessions: family() });
    expect(spies.reportVisibleIds).toHaveBeenLastCalledWith(['p', 'c', 'g', 'l']);
    const calls = spies.reportVisibleIds.mock.calls.length;
    await click(rowEl('c').querySelector('[data-agent-action="fold"]'));
    expect(spies.reportVisibleIds).toHaveBeenLastCalledWith(['p', 'c', 'l']);
    expect(spies.reportVisibleIds.mock.calls.length).toBe(calls + 1);
  });

  it('the context menu reaches the App with the row session', async () => {
    // The App's handler claims the event, so the pane menu underneath stays shut.
    const onContextMenu = vi.fn((e: React.MouseEvent, _s: Session) => e.preventDefault());
    await render({ sessions: family(), onContextMenu });
    await act(async () => {
      rowEl('g').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
    });
    expect(onContextMenu.mock.calls[0]?.[1].id).toBe('g');
  });
});

describe('multi-selection', () => {
  const modClick = async (el: Element, init: MouseEventInit) =>
    act(async () => {
      el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, ...init }));
    });
  const selectedIds = () =>
    qa('.session[role="treeitem"][aria-selected="true"]').map((el) => el.dataset.sessionid);

  it('Ctrl+click adds rows without opening them; a plain click opens and resets', async () => {
    const onSelect = vi.fn();
    await render({ sessions: family(), onSelect });
    await click(rowEl('p').querySelector('[data-agent-action="select"]'));
    expect(onSelect).toHaveBeenLastCalledWith('p');
    await modClick(rowEl('l').querySelector('[data-agent-action="select"]') as Element, {
      ctrlKey: true,
    });
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(selectedIds()).toEqual(['p', 'l']);
    expect(rowEl('l').classList.contains('session--picked')).toBe(true);
    await click(rowEl('g').querySelector('[data-agent-action="select"]'));
    expect(onSelect).toHaveBeenLastCalledWith('g');
    expect(selectedIds()).toEqual(['g']);
  });

  it('follows external activation after a plain selection', async () => {
    await render({ sessions: family(), activeId: 'p' });
    await click(rowEl('p').querySelector('[data-agent-action="select"]'));
    await act(async () => setActive('c'));
    expect(selectedIds()).toEqual(['c']);
    expect(rowEl('c').getAttribute('aria-current')).toBe('true');
    expect(rowEl('p').hasAttribute('aria-current')).toBe(false);
  });

  it('keeps multiple selected rows when a different session becomes active', async () => {
    await render({ sessions: family(), activeId: 'p' });
    await click(rowEl('p').querySelector('[data-agent-action="select"]'));
    await modClick(rowEl('l').querySelector('[data-agent-action="select"]') as Element, {
      ctrlKey: true,
    });
    await act(async () => setActive('c'));
    expect(selectedIds()).toEqual(['p', 'l']);
    expect(rowEl('c').getAttribute('aria-current')).toBe('true');
  });

  it('Shift+click selects the visible range from the anchor', async () => {
    await render({ sessions: family() });
    await click(rowEl('c').querySelector('[data-agent-action="select"]'));
    await modClick(rowEl('l').querySelector('[data-agent-action="select"]') as Element, {
      shiftKey: true,
    });
    expect(selectedIds()).toEqual(['c', 'g', 'l']);
  });

  it('Escape clears the selection', async () => {
    await render({ sessions: family() });
    await modClick(rowEl('p').querySelector('[data-agent-action="select"]') as Element, {
      ctrlKey: true,
    });
    expect(selectedIds()).toEqual(['p']);
    await key(rowEl('p'), 'Escape');
    expect(selectedIds()).toEqual([]);
  });

  it('a right-click carries the selection, or moves it to a row outside it', async () => {
    const onContextMenu = vi.fn((e: React.MouseEvent, _s: Session, _scope: RowMenuScope) =>
      e.preventDefault(),
    );
    await render({ sessions: family(), onContextMenu });
    await modClick(rowEl('p').querySelector('[data-agent-action="select"]') as Element, {
      ctrlKey: true,
    });
    await modClick(rowEl('l').querySelector('[data-agent-action="select"]') as Element, {
      ctrlKey: true,
    });
    await act(async () => {
      rowEl('l').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
    });
    expect(onContextMenu.mock.calls[0]?.[2]).toEqual({
      selectedIds: ['p', 'l'],
      subAgentIds: [],
      move: { targets: [], run: expect.any(Function) },
    });
    await act(async () => {
      rowEl('c').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
    });
    expect(onContextMenu.mock.calls[1]?.[2]).toEqual({
      selectedIds: [],
      subAgentIds: ['g'],
      move: {
        targets: [expect.objectContaining({ id: 'p' }), expect.objectContaining({ id: 'l' })],
        run: expect.any(Function),
      },
    });
    expect(selectedIds()).toEqual(['c']);
  });

  it('a lead passes its sub-agents, every descendant and not itself', async () => {
    const onContextMenu = vi.fn((e: React.MouseEvent, _s: Session, _scope: RowMenuScope) =>
      e.preventDefault(),
    );
    await render({ sessions: family(), onContextMenu });
    await act(async () => {
      rowEl('p').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
    });
    expect(onContextMenu.mock.calls[0]?.[2]).toEqual({
      selectedIds: [],
      subAgentIds: ['c', 'g'],
      move: { targets: [expect.objectContaining({ id: 'l' })], run: expect.any(Function) },
    });
  });
});

describe('a row that changes group keeps its node', () => {
  it('focus survives Working → Done and a pin', async () => {
    await render({
      sessions: [session('w', { busy: true, completions: 0 }), session('i')],
      tree: { runtime: { seen: { w: 0, i: 0 }, stateSince: {} } },
    });
    const node = rowEl('w');
    expect(q('button.proj__label[data-agent-group="working"]')).not.toBeNull();
    await act(async () => node.focus());
    await act(async () =>
      setSessions([session('w', { busy: false, completions: 1 }), session('i')]),
    );
    expect(q('button.proj__label[data-agent-group="done"]')).not.toBeNull();
    expect(q('button.proj__label[data-agent-group="working"]')).toBeNull();
    expect(rowEl('w')).toBe(node);
    expect(document.activeElement).toBe(node);
    await click(node.querySelector('[data-agent-action="pin"]'));
    expect(q('button.proj__label[data-agent-group="pinned"]')).not.toBeNull();
    expect(rowEl('w')).toBe(node);
  });

  it('an open rename keeps its draft across the move', async () => {
    await render({
      sessions: [session('w', { busy: true })],
      tree: { runtime: { seen: { w: 0 }, stateSince: {} } },
      renamingId: 'w',
    });
    const input = q<HTMLInputElement>('input.session__edit');
    input.value = 'half typed';
    await act(async () => setSessions([session('w', { busy: false, completions: 1 })]));
    expect(q('input.session__edit')).toBe(input);
    expect(input.value).toBe('half typed');
    expect(document.activeElement).toBe(input);
  });

  it('Escape in a row rename ends it without renaming, and only once', async () => {
    const onSetRenaming = vi.fn();
    await render({ sessions: [session('w')], renamingId: 'w', onSetRenaming });
    const input = q<HTMLInputElement>('input.session__edit');
    input.value = 'nope';
    await key(input, 'Escape');
    await act(async () => input.blur());
    expect(onSetRenaming.mock.calls).toEqual([[null]]);
  });
});

describe('focus repair', () => {
  it('a row closed from its own menu hands focus to the nearest row', async () => {
    const onContextMenu = vi.fn((e: React.MouseEvent, _s: Session) => e.preventDefault());
    await render({ sessions: family(), onContextMenu });
    await act(async () => rowEl('l').focus());
    await act(async () => {
      rowEl('l').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
    });
    // The App's menu takes focus while open, then Close removes the row.
    await act(async () => (document.activeElement as HTMLElement).blur());
    await act(async () => setSessions(family().filter((s) => s.id !== 'l')));
    expect(document.activeElement).toBe(rowEl('g'));
  });

  it('the last row gone hands focus to New agent', async () => {
    await render({ sessions: [session('a')] });
    await act(async () => rowEl('a').focus());
    await act(async () => setSessions([]));
    expect(document.activeElement).toBe(q('button[aria-label="New agent"]'));
  });

  it('focus moved to a control outside the tree is never pulled back', async () => {
    await render({ sessions: family() });
    await act(async () => rowEl('l').focus());
    const search = q<HTMLButtonElement>('button[aria-label="Search agents"]');
    await act(async () => search.focus());
    await act(async () => setSessions(family().filter((s) => s.id !== 'l')));
    expect(document.activeElement).toBe(search);
  });
});

describe('keyboard menu and group headers', () => {
  it('Shift+F10 and the Menu key open the row menu anchored to the row', async () => {
    const onRowMenu = vi.fn();
    await render({ sessions: family(), onRowMenu });
    const el = rowEl('c');
    el.getBoundingClientRect = () =>
      ({ left: 1, right: 201, top: 10, bottom: 36, width: 200, height: 26 }) as DOMRect;
    const ev = new KeyboardEvent('keydown', {
      key: 'F10',
      shiftKey: true,
      bubbles: true,
      cancelable: true,
    });
    await act(async () => {
      el.dispatchEvent(ev);
    });
    expect(ev.defaultPrevented).toBe(true);
    expect(onRowMenu).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'c' }),
      {
        anchor: { left: 1, right: 201, top: 10, bottom: 36 },
        keyboard: true,
      },
      {
        selectedIds: [],
        subAgentIds: ['g'],
        move: {
          targets: [expect.objectContaining({ id: 'p' }), expect.objectContaining({ id: 'l' })],
          run: expect.any(Function),
        },
      },
    );
    await key(el, 'ContextMenu');
    await key(el, 'F10');
    expect(onRowMenu).toHaveBeenCalledTimes(2);
  });

  it('Left folds a group header, Right unfolds then enters its first root', async () => {
    await render({ sessions: family() });
    const header = () => q('button.proj__label[data-agent-group="idle"]');
    await act(async () => header().focus());
    await key(header(), 'ArrowLeft');
    expect(header().getAttribute('aria-expanded')).toBe('false');
    expect(rowIds()).toEqual([]);
    await key(header(), 'ArrowRight');
    expect(header().getAttribute('aria-expanded')).toBe('true');
    await key(header(), 'ArrowRight');
    expect(document.activeElement).toBe(rowEl('p'));
    await key(rowEl('p'), 'ArrowLeft');
    await key(rowEl('p'), 'ArrowLeft');
    expect(document.activeElement).toBe(header());
  });
});

describe('pins and groups', () => {
  it('Pin to top makes a Pinned group, and a pinned child roots there once', async () => {
    await render({ sessions: family() });
    await click(rowEl('g').querySelector('[data-agent-action="pin"]'));
    expect(spies.updateUi).toHaveBeenLastCalledWith(expect.objectContaining({ pinnedIds: ['g'] }));
    expect(q('button.proj__label[data-agent-group="pinned"]').getAttribute('aria-label')).toBe(
      'Pinned (1)',
    );
    expect(rowIds()).toEqual(['g', 'p', 'c', 'l']);
    expect(rowEl('g').getAttribute('aria-level')).toBe('2');
    expect(rowEl('g').querySelector('[data-agent-action="pin"]')?.getAttribute('aria-label')).toBe(
      'Unpin',
    );
  });

  it('a group folds and stays out of the visible order; Stopped starts folded', async () => {
    await render({ sessions: [...family(), session('x', { status: 'exited' })] });
    expect(q('button.proj__label[data-agent-group="stopped"]').getAttribute('aria-expanded')).toBe(
      'false',
    );
    expect(rowEl('x')).toBeNull();
    await click(q('button.proj__label[data-agent-group="idle"]'));
    expect(rowIds()).toEqual([]);
    expect(spies.reportVisibleIds).toHaveBeenLastCalledWith([]);
  });
});

describe('search', () => {
  it('Search agents reveals the filter; Escape clears, hides and returns focus', async () => {
    await render({ sessions: family() });
    const search = q<HTMLButtonElement>('button[aria-label="Search agents"]');
    expect(search.getAttribute('aria-expanded')).toBe('false');
    expect(q('input.sessbar__filter')).toBeNull();
    await click(search);
    const input = q<HTMLInputElement>('input.sessbar__filter');
    expect(input.getAttribute('aria-label')).toBe('Filter sessions');
    expect(document.activeElement).toBe(input);
    expect(search.getAttribute('aria-expanded')).toBe('true');
    expect(document.getElementById(search.getAttribute('aria-controls') ?? '')).not.toBeNull();
    await key(input, 'Escape');
    expect(q('input.sessbar__filter')).toBeNull();
    expect(document.activeElement).toBe(search);
  });

  it('a filter request from the App reveals and focuses it', async () => {
    await render({ sessions: family() });
    await act(async () => bumpFilter());
    expect(document.activeElement).toBe(q('input.sessbar__filter'));
  });

  it('matching filters before ancestry, and a miss offers Clear filters', async () => {
    await render({ sessions: family() });
    await click(q('button[aria-label="Search agents"]'));
    const input = q<HTMLInputElement>('input.sessbar__filter');
    await act(async () => {
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
      set?.call(input, 'g');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(rowIds()).toEqual(['g']);
    expect(rowEl('g').getAttribute('aria-level')).toBe('2');
    await act(async () => {
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
      set?.call(input, 'zzz');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(document.body.textContent).toContain('No agents match');
    await click(qa('button').find((b) => b.textContent === 'Clear filters') ?? null);
    expect(rowIds()).toEqual(['p', 'c', 'g', 'l']);
  });
});

describe('states and ages', () => {
  it('keeps row identity across snapshots and shows a start refusal as Stopped with its reason', async () => {
    const s = session('nope', { agentId: 'nope-agent' });
    await render({ sessions: [s], ui: { foldedGroups: [] } });
    const before = rowEl('nope');
    for (let i = 0; i < 5; i++) {
      await act(async () => setSessions([{ ...s, lastActiveAt: NOW + i }]));
      expect(rowEl('nope')).toBe(before);
    }
    await act(async () =>
      setSessions([
        {
          ...s,
          status: 'stale',
          startRefusal: { reason: 'unresolvable', command: 'conduit-nope-xyz' },
        },
      ]),
    );
    expect(rowEl('nope')).toBe(before);
    expect(before.getAttribute('aria-label')).toBe('nope, Stopped');
    expect(before.title).toContain("Can't start: conduit-nope-xyz wasn't found");
  });
  it('an active row hidden by the Space is not revealed later when the Space changes', async () => {
    await render({
      sessions: family(),
      activeId: 'l',
      ui: { selection: { kind: 'space', projectId: 'p-a' }, foldedGroups: ['idle'] },
    });
    expect(rowEl('l')).toBeNull();
    await click(q('button[data-space-id="all"]'));
    expect(spies.updateUi).toHaveBeenCalledTimes(1);
    expect(spies.updateUi).toHaveBeenLastCalledWith(
      expect.objectContaining({ selection: { kind: 'all' }, foldedGroups: ['idle'] }),
    );
    expect(rowEl('l')).toBeNull();
  });

  it('hydrating shows a loading placeholder, not the first-run state', async () => {
    await render({ sessions: [], sessionsLoaded: false });
    expect(document.body.textContent).toContain('Loading agents…');
    expect(document.body.textContent).not.toContain('No agents yet');
  });

  it('first run: no agents yet with Start an agent', async () => {
    const onNew = vi.fn();
    await render({ sessions: [], onNew });
    expect(document.body.textContent).toContain('No agents yet');
    await click(qa('button').find((b) => b.textContent === 'Start an agent') ?? null);
    expect(onNew).toHaveBeenCalledTimes(1);
    expect(q('button[data-space-id="all"]').getAttribute('aria-describedby')).not.toBeNull();
  });

  it('Done needs an unseen server completion, and the age is the state age', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    await render({
      sessions: [session('d', { completions: 2 })],
      tree: { runtime: { seen: { d: 1 }, stateSince: { d: NOW - 59_000 } } },
    });
    expect(q('button.proj__label[data-agent-group="done"]')).not.toBeNull();
    expect(rowEl('d').querySelector('.agentmark__dot--done')).not.toBeNull();
    expect(rowEl('d').querySelector('.session__age')?.textContent).toBe('<1m');
    // One shared clock wakes at the next minute boundary.
    await act(async () => vi.advanceTimersByTime(1_500));
    expect(rowEl('d').querySelector('.session__age')?.textContent).toBe('1m');
  });

  it('Add space names a new Space inline and posts the create', async () => {
    await render({ sessions: family() });
    await click(q('button[aria-label="Add space"]'));
    const input = q<HTMLInputElement>('input[aria-label="New space name"]');
    expect(document.activeElement).toBe(input);
    input.value = 'Gamma';
    await key(input, 'Enter');
    expect(requests).toEqual([{ type: 'project:create', name: 'Gamma', requestId: 1 }]);
    expect(q('input[aria-label="New space name"]')).toBeNull();
  });
});

describe('panel ⋯ view menus', () => {
  const stubResizeObserver = () =>
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        disconnect() {}
        unobserve() {}
      },
    );
  const pick = async (label: string) =>
    click(qa('[role^="menuitem"]').find((e) => e.textContent?.startsWith(label)) as HTMLElement);
  const agentsMenu = async () => click(q('button[aria-label^="Agents view options"]'));
  const spacesMenu = async () => click(q('button[aria-label^="Spaces view options"]'));
  const headers = () => qa('button.proj__label').map((e) => e.getAttribute('aria-label'));

  it('each panel header carries a ⋯ menu button, closed and unmarked by default', async () => {
    await render({ sessions: family() });
    for (const name of ['Agents view options', 'Spaces view options']) {
      const btn = q(`button[aria-label="${name}"]`);
      expect(btn.getAttribute('aria-expanded')).toBe('false');
      expect(btn.closest('.panel-head')).not.toBeNull();
    }
    expect(q('.viewmenu__dot')).toBeNull();
  });

  it('Group: By agent type regroups the same rows under Claude / Codex / Other headers', async () => {
    stubResizeObserver();
    await render({
      sessions: [
        session('a', { appIcon: 'claude' }),
        session('b', { appIcon: 'codex' }),
        session('c', { appIcon: 'claude' }),
        session('d'),
      ],
    });
    expect(headers()).toEqual(['Idle (4)']);
    await agentsMenu();
    await pick('By agent type');
    expect(headers()).toEqual(['Claude (2)', 'Codex (1)', 'Other (1)']);
    expect(rowIds()).toEqual(['a', 'c', 'b', 'd']);
    expect(q('.viewmenu__dot')).toBeNull();
  });

  it('By space titles each group with its Space, and None drops the headers', async () => {
    stubResizeObserver();
    await render({ sessions: family() });
    await agentsMenu();
    await pick('By space');
    expect(headers()).toEqual(['Alpha (1)', 'No space (1)']);
    await pick('None');
    expect(headers()).toEqual([]);
    expect(rowIds()).toEqual(['p', 'c', 'g', 'l']);
  });

  it('Filter: Running only hides stopped agents', async () => {
    stubResizeObserver();
    await render({ sessions: [session('on'), session('off', { status: 'exited' })] });
    await agentsMenu();
    await pick('Running only');
    expect(rowIds()).toEqual(['on']);
  });

  it('a filter that hides everything leaves one No agents match row, and Clear filters brings them back', async () => {
    stubResizeObserver();
    await render({ sessions: [session('a', { appIcon: 'claude' })] });
    await agentsMenu();
    await pick('Codex');
    expect(rowIds()).toEqual([]);
    const row = q('.agents__nomatch');
    expect(row.textContent).toBe('No agents matchClear filters');
    await click(row.querySelector('button'));
    expect(rowIds()).toEqual(['a']);
    expect(q('.agents__nomatch')).toBeNull();
  });

  it('Spaces: Sort by Recent puts the active Space first, Hide empty drops an empty one', async () => {
    stubResizeObserver();
    await render({ sessions: [session('a', { projectId: 'p-b' })] });
    const spaces = () => qa('button.space').map((e) => e.dataset.spaceId);
    expect(spaces()).toEqual(['all', 'p-a', 'p-b']);
    await spacesMenu();
    await pick('Hide empty spaces');
    expect(spaces()).toEqual(['all', 'p-b']);
    await pick('Hide empty spaces');
    await pick('Recent');
    expect(spaces()).toEqual(['all', 'p-b', 'p-a']);
  });
});

/** A remote session on machine `m1`, opened by the local session `parent` (or none). */
function remoteRow(sessionId: string, parent: string | null, o: { label?: string } = {}) {
  const key = { machineId: 'm1', sessionId };
  return {
    key,
    id: remoteKeyId(key),
    machineName: 'win-box',
    machineState: 'up' as const,
    parentId: parent,
    session: {
      sessionId,
      handle: null,
      label: o.label ?? sessionId,
      agent: 'claude',
      presence: 'busy' as const,
      messaging: 'connected' as const,
      messageable: false,
      notices: 'pull' as const,
      home: '/remote',
      roots: [],
      attention: { attentionReason: null, completions: 0 },
      completions: 0,
      limit: null,
      status: 'running' as const,
    },
  };
}

/** Every tree item in DOM order, by its navigation id (sessions, remote rows, group headers). */
const treeOrder = () =>
  qa('[data-agent-tree] [role="treeitem"]').map(
    (el) => el.dataset.sessionid ?? el.dataset.remoteId ?? `group:${el.dataset.agentGroup}`,
  );

describe('remote rows in the Agents tree', () => {
  it('remote rows share state ordering at the child depth and hide when folded', async () => {
    await render({ sessions: family(), remote: [remoteRow('r1', 'p')] });
    const r = q(`[data-remote-id="remote:m1:r1"]`);
    expect(treeOrder()).toEqual([
      'group:working',
      'p',
      'remote:m1:r1',
      'c',
      'g',
      'group:idle',
      'l',
    ]);
    expect(r.getAttribute('aria-level')).toBe('3');
    expect(rowEl('p').getAttribute('aria-expanded')).toBe('true');
    await click(rowEl('p').querySelector('[data-agent-action="fold"]'));
    expect(q('[data-remote-id="remote:m1:r1"]')).toBeNull();
    expect(rowEl('g')).toBeNull();
    expect(rowEl('p').querySelector('.session__kids')?.textContent).toBe('3');
  });

  it('a lead with only remote children folds and counts them', async () => {
    await render({
      sessions: [session('p', { createdAt: 1 })],
      remote: [remoteRow('r1', 'p'), remoteRow('r2', 'p')],
    });
    expect(treeOrder()).toEqual(['group:working', 'p', 'remote:m1:r1', 'remote:m1:r2']);
    expect(rowEl('p').getAttribute('aria-expanded')).toBe('true');
    await click(rowEl('p').querySelector('[data-agent-action="fold"]'));
    expect(q('[data-remote-id="remote:m1:r1"]')).toBeNull();
    expect(rowEl('p').querySelector('.session__kids')?.textContent).toBe('2');
  });

  it('remote rows are not .session', async () => {
    await render({ sessions: family(), remote: [remoteRow('r1', 'p')] });
    const r = q('[data-remote-id="remote:m1:r1"]');
    expect(r.getAttribute('role')).toBe('treeitem');
    expect(r.classList.contains('remote-session')).toBe(true);
    expect(r.classList.contains('session')).toBe(false);
    expect(rowIds()).toEqual(['p', 'c', 'g', 'l']);
  });

  it('a remote agent with no lead is a row', async () => {
    await render({ sessions: family(), remote: [remoteRow('r9', null)] });
    expect(q('[data-remote-id="remote:m1:r9"]')).not.toBeNull();
  });

  it('Enter on a remote row selects it by its machine key; ArrowLeft goes to the lead', async () => {
    const onSelectRemote = vi.fn();
    await render({
      sessions: family(),
      remote: [remoteRow('r1', 'p')],
      onSelectRemote,
      activeRemoteId: 'remote:m1:r1',
    });
    expect(q('[data-remote-id="remote:m1:r1"]').getAttribute('aria-selected')).toBe('true');
    await act(async () => q('[data-remote-id="remote:m1:r1"]').focus());
    await key(q('[data-remote-id="remote:m1:r1"]'), 'ArrowLeft');
    expect(document.activeElement).toBe(rowEl('p'));
    await act(async () => q('[data-remote-id="remote:m1:r1"]').focus());
    await key(q('[data-remote-id="remote:m1:r1"]'), 'Enter');
    expect(onSelectRemote).toHaveBeenCalledWith({ machineId: 'm1', sessionId: 'r1' });
  });

  it('ArrowRight on a lead with only remote children moves into its first remote row', async () => {
    await render({ sessions: [session('p', { createdAt: 1 })], remote: [remoteRow('r1', 'p')] });
    await act(async () => rowEl('p').focus());
    await key(rowEl('p'), 'ArrowRight');
    expect(document.activeElement).toBe(q('[data-remote-id="remote:m1:r1"]'));
  });

  it('when a focused remote row vanishes, focus goes to its lead', async () => {
    await render({ sessions: [session('p', { createdAt: 1 })], remote: [remoteRow('r1', 'p')] });
    await act(async () => q('[data-remote-id="remote:m1:r1"]').focus());
    await act(async () => setRemote([]));
    expect(q('[data-remote-id="remote:m1:r1"]')).toBeNull();
    expect(document.activeElement).toBe(rowEl('p'));
  });
});

describe('linked agent rows', () => {
  it('keeps the machine name in the accessible label and link icon tooltip', async () => {
    await render({ sessions: [session('p')], remote: [remoteRow('r1', 'p')] });
    const row = q('[data-remote-id="remote:m1:r1"]');
    expect(row.textContent).not.toContain('win-box');
    expect(row.getAttribute('aria-label')).toContain('on win-box');
    const icon = row.querySelector('.remote-machine-icon');
    expect(icon?.getAttribute('aria-hidden')).toBe('true');
    expect(icon?.getAttribute('data-tooltip')).toBe('On win-box');
    await act(async () => row.focus());
    expect(row.matches(':focus')).toBe(true);
  });

  it('shows Offline and uses the snapshot icon', async () => {
    const remote = remoteRow('r1', 'p');
    await render({
      sessions: [session('p')],
      remote: [
        {
          ...remote,
          machineState: 'down',
          session: {
            ...remote.session,
            icon: { kind: 'codex', override: null },
            statusText: { text: 'Compiling' },
          },
        },
      ],
    });
    const row = q('[data-remote-id="remote:m1:r1"]');
    expect(row.textContent).toContain('Offline');
    expect(row.textContent).not.toContain('Compiling');
    expect(row.getAttribute('aria-label')).toContain('Offline, on win-box');
    expect(row.querySelector('.agent-mark--codex')).not.toBeNull();
  });

  it('searches by machine name and shows a remote-only list', async () => {
    await render({ sessions: [], remote: [remoteRow('r1', null)] });
    expect(treeOrder()).toEqual(['group:working', 'remote:m1:r1']);
    await click(q('[aria-label="Search agents"]'));
    const input = q<HTMLInputElement>('input');
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
    await act(async () => {
      setValue?.call(input, 'win-box');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(q('[data-remote-id="remote:m1:r1"]')).not.toBeNull();
  });

  it('offers Open and Close in the remote keyboard menu', async () => {
    const onCloseRemote = vi.fn();
    await render({ sessions: [session('p')], remote: [remoteRow('r1', 'p')], onCloseRemote });
    const row = q('[data-remote-id="remote:m1:r1"]');
    await act(async () => row.focus());
    await key(row, 'ContextMenu');
    expect(qa('[role="menuitem"]').map((item) => item.textContent)).toEqual(['Open', 'Close']);
    await click(qa('[role="menuitem"]')[1]);
    expect(onCloseRemote).toHaveBeenCalledWith({ machineId: 'm1', sessionId: 'r1' });
  });

  it('windows a large remote tree', async () => {
    await render({
      sessions: [],
      remote: Array.from({ length: 150 }, (_, i) => remoteRow(`r${i}`, null)),
    });
    expect(qa('[data-remote-id]').length).toBeGreaterThan(0);
    expect(qa('[data-remote-id]').length).toBeLessThan(150);
  });
});

it('keeps the focused tree row mounted when its scroll window leaves it', async () => {
  await render({ sessions: Array.from({ length: 150 }, (_, i) => session(`agent-${i}`)) });
  const target = q<HTMLElement>('.session[role=treeitem]');
  await act(async () => target.focus());
  const scroller = q('.sidebar__scroll');
  await act(async () => {
    scroller.scrollTop = 3600;
    scroller.dispatchEvent(new Event('scroll', { bubbles: true }));
  });
  expect(document.activeElement).toBe(target);
  expect(target.tabIndex).toBe(0);
});

it('a folded linked lead exposes its blocked descendant in its label', async () => {
  const lead = remoteRow('lead', null);
  const rowModel = remoteRow('helper', lead.id);
  const helper = {
    ...rowModel,
    session: {
      ...rowModel.session,
      attention: { attentionReason: 'blocked' as const, completions: 0 },
    },
  };
  await render({ sessions: [], remote: [lead, helper], ui: { foldedSessions: [lead.id] } });
  const row = q(`[data-remote-id="${lead.id}"]`);
  expect(row.getAttribute('aria-label')).toContain('a sub-agent needs you');
  expect(row.querySelector('.agentmark__spin')).not.toBeNull();
  await click(row.querySelector('[data-agent-action=fold]'));
  expect(q(`[data-remote-id="${helper.id}"]`)).not.toBeNull();
  expect(row.classList.contains('remote-session--attention')).toBe(true);
});

it('announces linked agent attention and machine connectivity changes', async () => {
  const one = remoteRow('one', null);
  const two = remoteRow('two', null);
  await render({ sessions: [], remote: [one, two] });
  const blocked = {
    ...one,
    session: { ...one.session, attention: { attentionReason: 'blocked' as const, completions: 0 } },
  };
  const region = q('.sidebar > [aria-live=polite]:last-child');
  await act(async () => setRemote([blocked, two]));
  expect(region.textContent).toContain('one on win-box');
  expect(region.textContent).toContain('Needs you');
  await act(async () =>
    setRemote([
      { ...blocked, machineState: 'down' },
      { ...two, machineState: 'down' },
    ]),
  );
  expect(region.textContent).toBe('win-box is offline');
  await act(async () => setRemote([blocked, two]));
  expect(region.textContent).toBe('win-box reconnected');
});

it('consumes Space on a linked row without selecting or renaming it', async () => {
  const onSetRenaming = vi.fn();
  const onSelectRemote = vi.fn();
  await render({
    sessions: [session('local'), session('another')],
    remote: [remoteRow('one', null)],
    onSetRenaming,
    onSelectRemote,
  });
  await click(rowEl('local').querySelector('[data-agent-action=select]'));
  const selectedIds = () =>
    qa('[data-agent-tree] [aria-selected=true]').map(
      (item) => item.dataset.sessionid ?? item.dataset.remoteId,
    );
  expect(selectedIds()).toEqual(['local']);
  const row = q('[data-remote-id]');
  const space = new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true });
  await act(async () => row.dispatchEvent(space));
  expect(space.defaultPrevented).toBe(true);
  expect(selectedIds()).toEqual(['local']);
  await key(row, 'F2');
  expect(onSetRenaming).not.toHaveBeenCalled();
  expect(onSelectRemote).not.toHaveBeenCalled();
});

it('reveals a selected remote below a folded lead and opens it on click', async () => {
  const lead = remoteRow('lead', null);
  const child = remoteRow('child', lead.id);
  const onSelectRemote = vi.fn();
  await render({
    sessions: [],
    remote: [lead, child],
    ui: { foldedSessions: [lead.id] },
    activeRemoteId: child.id,
    onSelectRemote,
  });
  const row = q(`[data-remote-id="${child.id}"]`);
  expect(row.getAttribute('aria-selected')).toBe('true');
  await click(row.querySelector('[data-agent-action=select]'));
  expect(onSelectRemote).toHaveBeenCalledWith(child.key);
});

it('hands focus to the next linked row when its predecessor disappears', async () => {
  const one = remoteRow('a', null);
  const two = remoteRow('b', null);
  await render({ sessions: [], remote: [one, two] });
  await act(async () => q(`[data-remote-id="${one.id}"]`).focus());
  await act(async () => setRemote([two]));
  expect(document.activeElement).toBe(q(`[data-remote-id="${two.id}"]`));
});

it('renames a supported remote row with F2 and offers only Open offline', async () => {
  const online = { ...remoteRow('a', null), protocolMinor: 14 };
  const offline = { ...remoteRow('b', null), protocolMinor: 14, machineState: 'down' as const };
  const manage = vi.fn(async () => true);
  await render({ sessions: [], remote: [online, offline], onManageRemote: manage });
  await key(q(`[data-remote-id="${online.id}"]`), 'F2');
  const input = q<HTMLInputElement>('.remote-session input');
  expect(input).not.toBeNull();
  input.value = 'Renamed';
  await key(input, 'Enter');
  expect(manage).toHaveBeenCalledWith(online.key, {
    op: 'rename',
    sessionId: online.key.sessionId,
    name: 'Renamed',
  });
  await key(q(`[data-remote-id="${offline.id}"]`), 'ContextMenu');
  expect(qa('[role=menuitem]').map((item) => item.textContent)).toEqual(['Open']);
});

it('offers the full menu for current peers and upgrade guidance for an older peer', async () => {
  const online = { ...remoteRow('a', null), protocolMinor: 14 };
  const old = { ...remoteRow('b', null), protocolMinor: 13 };
  const other = remoteRow('c', null);
  const stopped = {
    ...other,
    protocolMinor: 14,
    session: { ...other.session, status: 'exited' as const },
  };
  const onManageRemote = vi.fn(async () => true);
  const onUpdateRemote = vi.fn();
  await render({
    sessions: [],
    remote: [online, old, stopped],
    ui: { foldedGroups: [] },
    onManageRemote,
    onCloseRemote: vi.fn(),
    onNewRemote: vi.fn(),
    onUpdateRemote,
  });
  const menu = async (id: string) => {
    await key(q(`[data-remote-id="${id}"]`), 'ContextMenu');
    return qa('[role=menuitem]').map((item) => item.querySelector('.ctxmenu__label')?.textContent);
  };
  expect(await menu(online.id)).toEqual([
    'Open',
    'Rename',
    'Move to space',
    'Close',
    'New agent here',
  ]);
  expect(await menu(stopped.id)).toEqual([
    'Open',
    'Rename',
    'Move to space',
    'Relaunch',
    'Close',
    'New agent here',
  ]);
  const close = qa('[role=menuitem]').find((item) => item.textContent === 'Close');
  await act(async () => close?.click());
  expect(onManageRemote).toHaveBeenCalledWith(stopped.key, {
    op: 'remove',
    sessionId: stopped.key.sessionId,
  });
  const older = await menu(old.id);
  expect(older).toEqual([
    'Open',
    'Close',
    expect.stringContaining('Update Conduit'),
    'How to update',
  ]);
  await act(async () =>
    qa('[role=menuitem]')
      .find((item) => item.textContent === 'How to update')
      ?.click(),
  );
  expect(onUpdateRemote).toHaveBeenCalledWith(old.key.machineId);
});

it.each([
  { target: 'space-1', initial: null, next: 'shared-1' },
  { target: 'no-space', initial: 'shared-1', next: null },
])(
  'drops a remote agent on $target using the shared ID or a null space',
  async ({ target, initial, next }) => {
    const original = remoteRow('a', null);
    const row = {
      ...original,
      protocolMinor: 14,
      session: {
        ...original.session,
        space: initial === null ? null : { sharedId: initial, name: 'Work' },
      },
    };
    const onManageRemote = vi.fn(async () => true);
    await render({
      sessions: [],
      remote: [row],
      onManageRemote,
      spaces: [{ id: 'space-1', name: 'Work', order: 0, sharedIds: ['shared-1'] }],
    });
    const start = new Event('dragstart', { bubbles: true, cancelable: true });
    Object.defineProperty(start, 'dataTransfer', {
      value: { effectAllowed: '', setData: vi.fn() },
    });
    await act(async () => q(`[data-remote-id="${row.id}"]`).dispatchEvent(start));
    expect(q(`[data-space-id="${target}"]`)).not.toBeNull();
    await act(async () =>
      q(`[data-space-id="${target}"]`).dispatchEvent(
        new Event('drop', { bubbles: true, cancelable: true }),
      ),
    );
    expect(onManageRemote).toHaveBeenCalledWith(row.key, {
      op: 'move',
      sessionId: row.key.sessionId,
      space: next,
      confirm: { guests: [], rules: [] },
    });
  },
);

it('offers only Open offline and on a stopped row without management, and excludes both from live count', async () => {
  const online = remoteRow('a', null);
  const offline = { ...remoteRow('b', null), machineState: 'down' as const };
  const sessionRow = remoteRow('c', null);
  const stopped = { ...sessionRow, session: { ...sessionRow.session, status: 'exited' as const } };
  await render({
    sessions: [],
    remote: [online, offline, stopped],
    ui: { foldedGroups: [] },
    onCloseRemote: vi.fn(),
  });
  expect(q('.sidebar__live').textContent).toBe('1 live');
  await key(q(`[data-remote-id="${offline.id}"]`), 'ContextMenu');
  expect(qa('[role=menuitem]').map((item) => item.textContent)).toEqual(['Open']);
  await key(q(`[data-remote-id="${stopped.id}"]`), 'ContextMenu');
  expect(qa('[role=menuitem]').map((item) => item.textContent)).toEqual(['Open']);
});

it('announces a named offline machine group and clears the saved machine chip', async () => {
  const row = { ...remoteRow('a', null), machineState: 'down' as const };
  const machine: MachineView = {
    machine: 'win-box',
    machine_id: 'm1',
    target: 'win-box',
    state: 'down',
    mode: 'full',
    os: 'windows',
    arch: 'x64',
    conduit_version: '1',
    agents: [],
    sessions: 1,
    last_seen: null,
    survives_logout: null,
  };
  await render({
    sessions: [session('local')],
    remote: [row],
    machines: [machine],
    agentsView: {
      machines: ['m1'],
      runningOnly: true,
      kinds: ['codex'],
      group: 'machine',
    },
  });
  await click(qa('button').find((button) => button.textContent === 'Clear filters') ?? null);
  expect(q('[data-sessionid=local]')).not.toBeNull();
  expect(q('[data-agent-group="machine:m1"]').getAttribute('aria-label')).toBe(
    'win-box, offline (1)',
  );
});

it('opens the linked tooltip by pointer and keyboard and Escape clears local selection', async () => {
  await render({ sessions: [session('local')], remote: [remoteRow('a', null)] });
  const row = q('[data-remote-id]');
  const icon = row.querySelector('.remote-machine-icon');
  await act(async () => icon?.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })));
  expect(q('[role=tooltip]')?.textContent).toBe('On win-box');
  await act(async () => icon?.dispatchEvent(new MouseEvent('mouseout', { bubbles: true })));
  await click(rowEl('local').querySelector('[data-agent-action=select]'));
  expect(rowEl('local').getAttribute('aria-selected')).toBe('true');
  const matches = row.matches.bind(row);
  const focusVisible = vi
    .spyOn(row, 'matches')
    .mockImplementation((selector) => selector === ':focus-visible' || matches(selector));
  await act(async () => row.focus());
  focusVisible.mockRestore();
  expect(q('[role=tooltip]')?.textContent).toBe('On win-box');
  await key(row, 'Escape');
  expect(q('[role=tooltip]')).toBeNull();
  expect(rowEl('local').getAttribute('aria-selected')).toBe('false');
});

it('omits age on older linked rows and shows it when a timestamp is known', async () => {
  const older = remoteRow('old', null);
  const current = remoteRow('current', null);
  const time = Date.now() - 300_000;
  await render({
    sessions: [],
    remote: [
      older,
      { ...current, session: { ...current.session, createdAt: time, lastActiveAt: time } },
    ],
  });
  expect(q(`[data-remote-id="${older.id}"] .session__age`)).toBeNull();
  expect(q(`[data-remote-id="${current.id}"] .session__age`).textContent).toBe('5m');
});

it('retains an offscreen rename and the dragged row in a windowed local tree', async () => {
  const sessions = Array.from({ length: 150 }, (_, i) => session(`agent-${i}`));
  await render({ sessions, renamingId: 'agent-99' });
  const dragged = q<HTMLElement>('.session[draggable=true]');
  const event = new Event('dragstart', { bubbles: true });
  Object.defineProperty(event, 'dataTransfer', { value: { effectAllowed: '' } });
  await act(async () => dragged.dispatchEvent(event));
  const scroller = q('.sidebar__scroll');
  await act(async () => {
    scroller.scrollTop = 3200;
    scroller.dispatchEvent(new Event('scroll', { bubbles: true }));
  });
  expect(dragged.isConnected).toBe(true);
  expect(rowEl('agent-99').querySelector('input')).not.toBeNull();
});

it('moves focus forward when the middle of three linked rows disappears', async () => {
  const rows = ['a', 'b', 'c'].map((id) => remoteRow(id, null));
  await render({ sessions: [], remote: rows });
  await act(async () => q('[data-remote-id="remote:m1:b"]').focus());
  await act(async () => setRemote([rows[0], rows[2]]));
  expect(document.activeElement).toBe(q('[data-remote-id="remote:m1:c"]'));
});

it('uses the reported icon when filtering for Codex', async () => {
  const codex = remoteRow('code', null);
  const claude = remoteRow('review', null);
  await render({
    sessions: [],
    remote: [
      { ...codex, session: { ...codex.session, icon: { kind: 'codex', override: null } } },
      claude,
    ],
    agentsView: { kinds: ['codex'] },
  });
  expect(qa('[data-remote-id]').map((row) => row.dataset.remoteId)).toEqual([codex.id]);
});

it('does not announce reconnect on the first online transition', async () => {
  const row = remoteRow('agent', null);
  await render({ sessions: [], remote: [{ ...row, machineState: 'connecting' }] });
  await act(async () => setRemote([row]));
  expect(q('.sidebar > [aria-live=polite]:last-child').textContent).toBe('');
});

it('keeps measured height for omitted virtual rows', async () => {
  const ids = Array.from({ length: 150 }, (_, i) => session(`agent-${i}`));
  await render({ sessions: ids, agentsView: { group: 'none' } });
  const tree = q('[data-agent-tree]');
  const visible = qa('[data-agent-tree] [role=treeitem]').length;
  const gap = tree.lastElementChild as HTMLElement;
  expect(gap.getAttribute('aria-hidden')).toBe('true');
  expect(gap.style.height).toBe(`${(ids.length - visible) * 31 - 1}px`);
});
