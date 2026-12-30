// @vitest-environment jsdom

import type { McpUiState } from '@conduit/workspace/conduit-mcp/ui-types';
import { qualify } from '@conduit/workspace/contracts/machine-id';
import type { HostToWebview } from '@conduit/workspace/protocol';
import { DEFAULT_SETTINGS } from '@conduit/workspace/settings';
import { act, type MouseEvent } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, expect, it, vi } from 'vitest';

type Heard = (message: object, machine: string | null) => void;
const heard = vi.hoisted(() => new Set<Heard>());
const posted = vi.hoisted(() => vi.fn());
vi.mock('./bridge', async (original) => ({
  ...(await original<typeof import('./bridge')>()),
  isDesktop: true,
  post: posted,
  subscribe(cb: Heard) {
    heard.add(cb);
    return () => heard.delete(cb);
  },
}));
vi.mock('./editor/editing-code', async () =>
  import('./editor/editing-code.fake').then((m) => m.fakeEditing()),
);
vi.mock('./components/context-menu', async (original) => ({
  ...(await original<typeof import('./components/context-menu')>()),
  ContextMenu: ({ menu }: { menu: MenuState }) =>
    menu.items.map((item) => (
      <span role="menuitem" key={item.label}>
        {item.label}
      </span>
    )),
}));
vi.mock('./shell/center-pane', () => ({
  CenterPane: ({ onTerminalTabContextMenu }: { onTerminalTabContextMenu(e: MouseEvent): void }) => (
    <button type="button" data-terminal-tab onContextMenu={onTerminalTabContextMenu}>
      Terminal
    </button>
  ),
}));

import { App } from './app';
import { flushMarks } from './attention/mark-state';
import { canMarkAll, markAllRead } from './attention/marks';
// The bridge loads it on the first message, which may come after the test has ended.
import './host/fake-shell';
import type { MenuState } from './components/context-menu';
// The editor's parts load on demand. Loaded with this file, the first paint doesn't wait on a transform.
import './navigation/search-bar';
import './sessions/session-bar';
import './sessions/sidebar';
import './shell/bottom-bar';
import './shell/compact-editor';
import './shell/panel-frame';
import './shell/right-pane';
import './shell/right-rail';
import './source-control/changes-actions';
import { createFakeNetwork, demoDirectory, MACHINES } from './dashboard/network.fake';
import { REQ_STR } from './requests/request-strings';
import { SettingsProvider } from './settings/settings';

let root: Root;
beforeAll(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('isSecureContext', true);
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  Element.prototype.scrollIntoView ??= () => {};
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  localStorage.clear();
  sessionStorage.clear();
});

const say = (message: HostToWebview | object, machine: string | null = null) =>
  act(async () => {
    for (const hear of heard) hear(message, machine);
  });

const agent = qualify(MACHINES.workstation, 'payment');
/** The demo directory, with its agent that needs you doing so with nothing asked of anyone. */
const directory = {
  ...demoDirectory,
  sessions: demoDirectory.sessions.map((row) =>
    row.state === 'needs_you' ? { ...row, asks: 0 } : row,
  ),
};
const state = (quiet: McpUiState['quiet']) =>
  ({
    enabled: true,
    storeError: null,
    native: {},
    loading: false,
    sessions: {},
    threads: [],
    attention: [],
    youUnread: 0,
    youUrgent: 0,
    youUnreadByThread: [],
    switchable: [],
    notConnected: {},
    awaitingApproval: [],
    waitingAsks: 0,
    requests: { open: [], ended: [] },
    quiet,
  }) as unknown as McpUiState;

const bell = () =>
  [...document.querySelectorAll('button')]
    .map((b) => b.getAttribute('aria-label') ?? '')
    .find((label) => label.startsWith(REQ_STR.panelTitle));

// What app.tsx does with another machine's snoozes: the bell leaves them out, and the app's process
// is told of them for its Dock and alerts.
it('counts by another machine’s quiet state, and passes it on', async () => {
  const network = createFakeNetwork({ directory, thisMachine: MACHINES.laptop });
  root = createRoot(document.body.appendChild(document.createElement('div')));
  await act(async () =>
    root.render(
      <SettingsProvider>
        <App network={network.store} />
      </SettingsProvider>,
    ),
  );
  await say({
    type: 'state',
    agents: [],
    projects: [],
    repos: [],
    launchers: [],
    sessionsLoaded: true,
    windowId: 1,
    settings: DEFAULT_SETTINGS,
    sessions: [],
  });
  await say({ type: 'mcp:state', state: state({ sessions: {}, threads: {} }) });
  await say({ type: 'mcp:state', state: state(undefined) }, MACHINES.workstation);
  await vi.waitFor(() => expect(bell()).toBe(`${REQ_STR.panelTitle}, 1`));

  const until = Date.now() + 600_000;
  await say(
    { type: 'mcp:state', state: state({ sessions: { [agent]: until }, threads: {} }) },
    MACHINES.workstation,
  );
  await vi.waitFor(() => expect(bell()).toBe(REQ_STR.panelTitle));
  expect(posted).toHaveBeenCalledWith({
    type: 'attention:quietThere',
    machines: [MACHINES.workstation],
    sessions: { [agent]: until },
    needs: [],
  });
});

// What app.tsx gives the marks: the Agents list's "done", and the numbers to say it was seen.
it('lists an agent that finished unseen as news, and marks it seen', async () => {
  root = createRoot(document.body.appendChild(document.createElement('div')));
  await act(async () =>
    root.render(
      <SettingsProvider>
        <App />
      </SettingsProvider>,
    ),
  );
  const window = (completions: number) => ({
    type: 'state',
    agents: [],
    projects: [],
    repos: [],
    launchers: [],
    sessionsLoaded: true,
    windowId: 1,
    settings: DEFAULT_SETTINGS,
    sessions: [
      {
        id: 'done-one',
        name: 'Build',
        agentId: 'shell',
        home: '/w',
        roots: ['/w'],
        status: 'running',
        createdAt: 1,
        lastActiveAt: 1,
        busy: false,
        completions,
        episode: completions + 4,
      },
    ],
  });
  await say(window(0));
  await say({ type: 'mcp:state', state: state({ sessions: {}, threads: {} }) });
  expect(canMarkAll()).toBe(false);
  await say(window(1));
  await vi.waitFor(() => expect(canMarkAll()).toBe(true));
  expect(bell()).toBe(`${REQ_STR.panelTitle}, unread news`);
  expect(document.querySelector('.needs-bell__dot')).not.toBeNull();
  await act(async () => {
    markAllRead();
  });
  expect(canMarkAll()).toBe(false);
  await act(async () => flushMarks());
  expect(posted).toHaveBeenCalledWith({
    type: 'attention:seen',
    episodes: [{ sessionId: 'done-one', episode: 5 }],
  });
});
