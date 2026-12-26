// @vitest-environment jsdom
import { qualify } from '@conduit/workspace/contracts/machine-id';
import type { HostToWebview } from '@conduit/workspace/protocol';
import { DEFAULT_SETTINGS } from '@conduit/workspace/settings';
import type { Terminal } from '@xterm/xterm';
import { act, type MouseEvent } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { App } from './app';
// The bridge loads it on the first message, which may come after the test has ended.
import './host/fake-shell';
import { installBrowserShell } from './bridge';
import type { MenuState } from './components/context-menu';
import { createFakeNetwork, demoDirectory, MACHINES } from './dashboard/network.fake';
import type { OpenDoc } from './editor/docs';
import { browserTabs } from './host/browser-tabs';
import { SettingsProvider } from './settings/settings';
import { pasteIntoTerminal } from './terminal/terminal-paste';

const heard = vi.hoisted(() => new Set<(message: HostToWebview, machine: string) => void>());
vi.mock('./bridge', async (original) => {
  const bridge = await original<typeof import('./bridge')>();
  return {
    ...bridge,
    subscribe(cb: Parameters<typeof bridge.subscribe>[0]) {
      heard.add(cb);
      const stop = bridge.subscribe(cb);
      return () => {
        heard.delete(cb);
        stop();
      };
    },
  };
});
vi.mock('./editor/editing-code', async () =>
  import('./editor/editing-code.fake').then((m) => m.fakeEditing()),
);
vi.mock('./components/context-menu', async (original) => ({
  ...(await original<typeof import('./components/context-menu')>()),
  ContextMenu: ({ menu }: { menu: MenuState }) => (
    <>
      {menu.items.map((item) => (
        <button key={item.label} type="button" onClick={() => item.onClick?.()}>
          {item.label}
        </button>
      ))}
    </>
  ),
}));
vi.mock('./shell/center-pane', () => ({
  CenterPane({
    layout,
    onTabContextMenu,
  }: {
    layout: { groups: { docs: OpenDoc[] }[] };
    onTabContextMenu(e: MouseEvent, doc: OpenDoc, group: 1 | 2): void;
  }) {
    return layout.groups[0]?.docs.map((doc) => (
      <button
        data-file-tab={doc.path}
        key={doc.id}
        type="button"
        onContextMenu={(e) => onTabContextMenu(e, doc, 1)}
      >
        {doc.path}
      </button>
    ));
  },
}));

const machine = MACHINES.workstation;
const session = qualify(machine, 'deploy');
const plainPath = '/w/project notes.txt';
const path = qualify(machine, plainPath);

let root: Root;
let stop: () => void;
let clipboard = '';
const writeText = vi.fn(async (text: string) => {
  clipboard = text;
});
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('isSecureContext', false);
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
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText, readText: async () => clipboard },
  });
  const network = createFakeNetwork();
  stop = installBrowserShell('0.0.0', { person: demoDirectory.me, network: network.store });
  root = createRoot(document.body.appendChild(document.createElement('div')));
});
afterEach(async () => {
  await act(async () => root.unmount());
  stop();
  document.body.replaceChildren();
  localStorage.clear();
  sessionStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  writeText.mockClear();
  clipboard = '';
});

const say = (message: HostToWebview) =>
  act(async () => {
    for (const hear of heard) hear(message, machine);
  });

async function openRemoteFile() {
  const tabs = browserTabs(demoDirectory.me);
  tabs.load();
  tabs.save({
    agents: [session],
    selected: session,
    docs: [{ kind: 'file', path, sessionId: session }],
  });
  const { store } = createFakeNetwork();
  await act(async () =>
    root.render(
      <SettingsProvider>
        <App network={store} />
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
    about: {
      version: '0.0.0',
      author: '',
      repoUrl: '',
      electronVersion: '',
      nodeVersion: '',
      chromeVersion: '',
      isDev: false,
      e2e: false,
    },
    sessions: [
      {
        id: session,
        name: 'Deploy',
        agentId: 'bash',
        home: qualify(machine, '/w'),
        roots: [],
        status: 'running',
        createdAt: 0,
        lastActiveAt: 0,
      },
    ],
  });
  await say({ type: 'activateSession', sessionId: session });
  await say({
    type: 'fileContent',
    doc: { path, content: 'notes', language: 'plaintext', binary: false, truncated: false },
  });
  await vi.waitFor(() => expect(fileTab()).not.toBeNull(), { timeout: 10_000 });
}
const fileTab = () => document.querySelector(`[data-file-tab="${path}"]`);

it('copies the remote file’s actual path and pastes it to the terminal on that machine', async () => {
  await openRemoteFile();
  const menuGesture = new MouseEvent('contextmenu', { bubbles: true, button: 2, cancelable: true });
  await act(async () => fileTab()?.dispatchEvent(menuGesture));
  expect(menuGesture.defaultPrevented).toBe(true);
  const copy = await vi.waitFor(() => {
    const items = [...document.querySelectorAll<HTMLButtonElement>('button')];
    const item = items.find((entry) => entry.textContent === 'Copy path');
    if (!item) throw Error('The file menu is missing Copy path.');
    return item;
  });
  await act(async () => copy.click());
  const paste = vi.fn();
  await pasteIntoTerminal(
    { paste } as unknown as Terminal,
    { sessionId: session },
    { kind: 'clipboard' },
    'bash',
    () => true,
    vi.fn(),
  );
  expect(paste).toHaveBeenCalledExactlyOnceWith(plainPath);
  expect(writeText).toHaveBeenCalledExactlyOnceWith(plainPath);
});
