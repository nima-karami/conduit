// @vitest-environment jsdom

import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { WebviewToHost } from '../../src/protocol';
import { defaultSidebarUi } from '../../src/sidebar-state';
import { DEFAULT_AGENTS_VIEW, DEFAULT_SPACES_VIEW } from '../../src/sidebar-view';
import type { Project, Session } from '../../src/types';
import type { ConfirmState } from '../../webview/components/confirm-dialog';
import { Sidebar } from '../../webview/components/sidebar';
import { projectAnnouncer } from '../../webview/project-announcer';
import type { RemoteSessionRow } from '../../webview/remote-sessions';
import { SidebarTreeProvider } from '../../webview/sidebar-tree-state';

const posted = vi.hoisted((): WebviewToHost[] => []);
const requests = vi.hoisted(() => [] as unknown[]);
vi.mock('../../webview/bridge', async (orig) => ({
  ...(await orig<typeof import('../../webview/bridge')>()),
  post: (m: WebviewToHost) => posted.push(m),
}));
vi.mock('../../webview/host-request', () => ({
  requestHost: (build: (id: number) => unknown) => {
    const request = build(7);
    requests.push(request);
    if ((request as WebviewToHost).type === 'project:deletePreview') {
      return Promise.resolve({
        type: 'project:deletePreviewResult',
        requestId: 7,
        rules: [{ key: 'close-limit', tool: 'close_session', effect: 'limit_stops' }],
      });
    }
    return Promise.resolve(null);
  },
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
  posted.length = 0;
  requests.length = 0;
});

const projects: Project[] = [
  { id: 'p-a', name: 'Alpha', order: 0 },
  { id: 'p-b', name: 'Beta', order: 1 },
];

function session(id: string, projectId?: string): Session {
  return {
    id,
    name: id,
    agentId: 'shell:cmd',
    home: `/w/${id}`,
    roots: [],
    status: 'running',
    createdAt: 0,
    lastActiveAt: 0,
    projectId,
  };
}

const remote: RemoteSessionRow = {
  key: { machineId: 'm-studio', sessionId: 'focused' },
  id: 'remote:m-studio:focused',
  machineName: 'Studio',
  machineState: 'down',
  parentId: null,
  session: {
    sessionId: 'focused',
    handle: null,
    label: 'Remote agent',
    agent: 'shell:cmd',
    home: '/work',
    roots: [],
    status: 'running',
    presence: 'busy',
    messaging: 'connected',
    messageable: true,
    notices: 'typed',
    attention: { attentionReason: null, completions: 0 },
    completions: 0,
    limit: null,
    space: { sharedId: 'shared-a', name: 'Alpha' },
  },
};
const sharedProjects = [{ ...projects[0], sharedIds: ['shared-a'] }, projects[1]];

const noop = () => {};

async function render(
  o: {
    onConfirm?: (c: ConfirmState) => void;
    projects?: Project[];
    remoteRows?: RemoteSessionRow[];
    sessions?: Session[];
    onNewInProject?: (id: string | null) => void;
    onOpenBoard?: (id: string) => void;
    onCloseAll?: () => void;
  } = {},
) {
  const host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () => {
    root?.render(
      createElement(
        SidebarTreeProvider,
        {
          value: {
            ui: defaultSidebarUi(),
            runtime: { seen: {}, stateSince: {} },
            hydrated: true,
            askSessionIds: new Set<string>(),
            bindings: {},
            filterRequest: 0,
            requestFilter: noop,
            updateUi: noop,
            agentsView: DEFAULT_AGENTS_VIEW,
            spacesView: DEFAULT_SPACES_VIEW,
            setAgentsView: noop,
            setSpacesView: noop,
            reportVisibleIds: noop,
          },
        },
        createElement(Sidebar, {
          sessions: o.sessions ?? [session('s1', 'p-a'), session('s2', 'p-b'), session('s3')],
          projects: o.projects ?? projects,
          windowCount: 1,
          onNewInProject: o.onNewInProject ?? noop,
          onOpenBoard: o.onOpenBoard ?? noop,
          onConfirm: o.onConfirm ?? noop,
          agents: [],
          activeId: undefined,
          onSelect: noop,
          onNew: noop,
          onKill: noop,
          onCloseAll: o.onCloseAll ?? noop,
          onCloseAllStale: noop,
          onRename: noop,
          onRelaunch: noop,
          onOpenSettings: noop,
          mcpBadges: {},
          mcpNotConnected: {},
          mcpEnabled: false,
          onSetRenaming: noop,
          remoteRows: o.remoteRows ?? [],
          linksPanel: null,
          onMoveSession: (id, projectId, text) =>
            projectAnnouncer.moveSession(id, projectId, text, () => {}),
          activeRemoteId: null,
          onSelectRemote: noop,
        }),
      ),
    );
  });
}

const space = (id: string) =>
  document.querySelector(`button[data-space-id="${id}"]`) as HTMLElement;
const menuLabels = () =>
  [...document.querySelectorAll<HTMLElement>('.ctxmenu__item')].map((el) => el.textContent);
const menuItem = (label: string) =>
  [...document.querySelectorAll<HTMLElement>('.ctxmenu__item')].find(
    (el) => el.textContent === label,
  );
const separatedLabels = () =>
  [...document.querySelectorAll('.ctxmenu__sep')].map(
    (el) => el.parentElement?.querySelector('.ctxmenu__item')?.textContent,
  );
async function contextMenu(el: Element) {
  await act(async () => {
    el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
  });
}

describe('Sidebar: Space menus', () => {
  it('a Space offers New agent in Space, Open board, Rename and Delete', async () => {
    const onNewInProject = vi.fn();
    const onOpenBoard = vi.fn();
    await render({ onNewInProject, onOpenBoard });
    await contextMenu(space('p-a'));
    expect(menuLabels()).toEqual(['New agent in space', 'Open board', 'Rename…', 'Delete space…']);
    expect(separatedLabels()).toEqual(['Delete space…']);
    expect(menuItem('Delete space…')?.classList).toContain('ctxmenu__item--danger');
    await act(async () => menuItem('New agent in space')?.click());
    expect(onNewInProject).toHaveBeenCalledWith('p-a');
    await contextMenu(space('p-a'));
    await act(async () => menuItem('Open board')?.click());
    expect(onOpenBoard).toHaveBeenCalledWith('s1');
  });

  it('confirming Delete space posts the delete with the Space copy', async () => {
    let confirm: ConfirmState | undefined;
    await render({
      onConfirm: (c) => {
        confirm = c;
      },
    });
    await contextMenu(space('p-a'));
    await act(async () => menuItem('Delete space…')?.click());
    expect(confirm?.confirmLabel).toBe('Delete space');
    expect(confirm?.danger).toBe(true);
    expect(confirm?.message).toContain('Rules limiting close session will stop applying.');
    await act(async () => confirm?.onConfirm());
    expect(requests).toContainEqual({ type: 'project:delete', id: 'p-a', requestId: 7 });
  });

  it('names the remote machine in the accessible name for a remote-only space', async () => {
    await render({ projects: sharedProjects, remoteRows: [remote], sessions: [] });
    const row = space('p-a');
    expect(row.getAttribute('aria-label')).toBe('Alpha, Agents on Studio');
    expect(row.textContent).not.toContain('Studio');
    expect(row.querySelector('.space__notice svg')).not.toBeNull();
  });

  it('ignores pointer focus and shows the notice on hover anywhere in the row', async () => {
    await render({ projects: sharedProjects, remoteRows: [remote], sessions: [] });
    const row = space('p-a');
    const matches = row.matches.bind(row);
    const focusVisible = vi
      .spyOn(row, 'matches')
      .mockImplementation((selector) =>
        selector === ':focus-visible' ? false : matches(selector),
      );
    const tooltip = () => document.querySelector('[role="tooltip"]');
    try {
      await act(async () => row.focus());
      expect(tooltip()).toBeNull();
      await act(async () => row.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })));
      expect(tooltip()?.textContent).toBe('Agents on Studio');
      await act(async () => row.dispatchEvent(new MouseEvent('mouseout', { bubbles: true })));
      expect(tooltip()).toBeNull();
    } finally {
      focusVisible.mockRestore();
    }
  });

  it('counts agents on both machines and explains the offline delay in the delete dialog', async () => {
    const onConfirm = vi.fn<(c: ConfirmState) => void>();
    await render({ projects: sharedProjects, remoteRows: [remote], onConfirm });
    expect(space('p-a').getAttribute('aria-label')).toBe('Alpha');
    expect(space('p-a').querySelector('.space__notice')).toBeNull();
    await contextMenu(space('p-a'));
    await act(async () => menuItem('Delete space…')?.click());
    expect(onConfirm.mock.calls[0]?.[0].message).toContain(
      'Its 2 agents on this computer and Studio keep running. They move to No space unless a rule on a linked machine keeps them in the space. Studio will follow when it is back online.',
    );
  });

  it('marks a held space and keeps its rename and rule-aware delete available', async () => {
    const onConfirm = vi.fn<(c: ConfirmState) => void>();
    await render({ projects: [{ ...projects[0], held: { by: 'unknown' } }], onConfirm });
    expect(space('p-a').getAttribute('aria-label')).toBe(
      'Alpha, Deleted on another machine. Kept here because a rule needs it.',
    );
    await contextMenu(space('p-a'));
    expect(menuLabels()).toContain('Rename…');
    await act(async () => menuItem('Delete space…')?.click());
    expect(onConfirm.mock.calls[0]?.[0].message).toContain('Rules limiting close session');
  });

  it('Rename… opens the inline input; Enter posts the rename', async () => {
    await render();
    await contextMenu(space('p-b'));
    await act(async () => menuItem('Rename…')?.click());
    const input = document.querySelector<HTMLInputElement>('input[aria-label="Rename Beta"]');
    expect(input).not.toBeNull();
    if (!input) return;
    input.value = 'Beta 2';
    await act(async () => {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    expect(posted).toContainEqual({ type: 'project:rename', id: 'p-b', name: 'Beta 2' });
  });

  it('No space offers New agent without a Space', async () => {
    const onNewInProject = vi.fn();
    await render({ onNewInProject });
    await contextMenu(space('no-space'));
    expect(menuLabels()).toEqual(['New agent without a space']);
    await act(async () => menuItem('New agent without a space')?.click());
    expect(onNewInProject).toHaveBeenCalledWith(null);
  });
});

describe('Sidebar: pane menu', () => {
  it('the All row offers New agent alone', async () => {
    await render();
    await contextMenu(space('all'));
    expect(menuLabels()).toEqual(['New agent']);
  });

  it('a status group header has no menu of its own: the pane menu opens from it', async () => {
    await render();
    await contextMenu(document.querySelector('[data-agent-tree] [data-agent-group]') as Element);
    expect(menuLabels()).toEqual(['New agent', 'Close all sessions', 'Close all stale sessions']);
  });

  it('empty list space offers New agent and the bulk closes', async () => {
    const onCloseAll = vi.fn();
    await render({ onCloseAll });
    await contextMenu(document.querySelector('.sidebar__scroll') as Element);
    expect(menuLabels()).toEqual(['New agent', 'Close all sessions', 'Close all stale sessions']);
    await act(async () => menuItem('Close all sessions')?.click());
    expect(onCloseAll).toHaveBeenCalledTimes(1);
  });

  it('the sort and group-by-project controls are gone', async () => {
    await render();
    expect(document.querySelector('button[aria-label="Sort & filter sessions"]')).toBeNull();
    expect(document.querySelector('.proj__add')).toBeNull();
  });
});

describe('Sidebar: drag a row onto a Space', () => {
  const drag = async (el: Element, type: string) => {
    const ev = new Event(type, { bubbles: true, cancelable: true });
    Object.defineProperty(ev, 'dataTransfer', { value: { effectAllowed: '' } });
    await act(async () => {
      el.dispatchEvent(ev);
    });
    return ev;
  };

  it('moves only that session; its own Space and All refuse the drop', async () => {
    await render();
    const row = document.querySelector('.session[data-sessionid="s1"]') as Element;
    await drag(row, 'dragstart');
    expect((await drag(space('all'), 'dragover')).defaultPrevented).toBe(false);
    expect((await drag(space('p-a'), 'dragover')).defaultPrevented).toBe(false);
    const over = await drag(space('p-b'), 'dragover');
    expect(over.defaultPrevented).toBe(true);
    expect(space('p-b').className).toContain('space--drop');
    await drag(space('p-b'), 'drop');
    expect(requests).toEqual([
      {
        type: 'session:setProject',
        sessionId: 's1',
        projectId: 'p-b',
        requestId: 7,
        confirmedGains: [],
        confirmedRules: [],
      },
    ]);
    expect(space('p-b').className).not.toContain('space--drop');
  });

  it('No space takes a session out of its Space', async () => {
    await render();
    await drag(document.querySelector('.session[data-sessionid="s2"]') as Element, 'dragstart');
    await drag(space('no-space'), 'dragover');
    await drag(space('no-space'), 'drop');
    expect(requests).toEqual([
      {
        type: 'session:setProject',
        sessionId: 's2',
        projectId: null,
        requestId: 7,
        confirmedGains: [],
        confirmedRules: [],
      },
    ]);
  });
});
