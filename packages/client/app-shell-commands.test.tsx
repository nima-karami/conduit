// @vitest-environment jsdom
import { qualify } from '@conduit/workspace/contracts/machine-id';
import type { HostToWebview } from '@conduit/workspace/protocol';
import { DEFAULT_SETTINGS } from '@conduit/workspace/settings';
import { act, type MouseEvent } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';

type Heard = (message: object, machine: string | null) => void;
const heard = vi.hoisted(() => new Set<Heard>());
const shell = vi.hoisted(() => ({ desktop: true }));
vi.mock('./bridge', async (original) => ({
  ...(await original<typeof import('./bridge')>()),
  get isDesktop() {
    return shell.desktop;
  },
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
// The bridge loads it on the first message, which may come after the test has ended.
import './host/fake-shell';
import type { MenuState } from './components/context-menu';
// The editor's parts load on demand. Loaded with this file, the first paint doesn't wait on a transform.
import './navigation/command-palette';
import './sessions/session-bar';
import './sessions/sidebar';
import './shell/bottom-bar';
import './shell/compact-editor';
import './shell/panel-frame';
import './shell/right-pane';
import './shell/right-rail';
import './source-control/changes-actions';
import { MACHINES } from './dashboard/network.fake';
import { SettingsProvider } from './settings/settings';
import { registerTerminal, type TerminalApi } from './terminal/terminal-bus';

const B = MACHINES.workstation;
const local = 'deploy';
const elsewhere = qualify(B, 'deploy');

let root: Root;
let unregister = () => {};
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
beforeEach(() => {
  shell.desktop = true;
});
afterEach(async () => {
  unregister();
  await act(async () => root.unmount());
  document.body.replaceChildren();
  localStorage.clear();
  sessionStorage.clear();
});

const say = (message: HostToWebview | object, machine: string | null = null) =>
  act(async () => {
    for (const hear of heard) hear(message, machine);
  });

async function mount(sessions: string[]) {
  root = createRoot(document.body.appendChild(document.createElement('div')));
  await act(async () =>
    root.render(
      <SettingsProvider>
        <App />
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
    sessions: sessions.map((id) => ({
      id,
      name: 'Deploy',
      agentId: 'bash',
      home: id === local ? '/w' : qualify(B, '/w'),
      roots: [],
      status: 'running',
      createdAt: 0,
      lastActiveAt: 0,
    })),
  });
}

function terminal(pane: string) {
  const openDetectedLink = vi.fn();
  unregister = registerTerminal(pane, {
    openDetectedLink,
    focus() {},
    bracketedPaste: () => false,
    getSelection: () => '',
  } as unknown as TerminalApi);
  return openDetectedLink;
}

async function commands() {
  await act(
    async () =>
      void document.body.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'P',
          code: 'KeyP',
          ctrlKey: true,
          shiftKey: true,
          bubbles: true,
        }),
      ),
  );
  const input = await vi.waitFor(() => {
    const found = document.querySelector<HTMLInputElement>('.palette__input');
    if (!found) throw Error('The palette is not open.');
    return found;
  });
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, '>');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  return [...document.querySelectorAll('.palette__title')].map((title) => title.textContent);
}

async function menuOf(selector: string) {
  const target = await vi.waitFor(() => {
    const found = document.querySelector(selector);
    if (!found) throw Error(`Nothing matches ${selector}.`);
    return found;
  });
  await act(
    async () =>
      void target.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })),
  );
  return [...document.querySelectorAll('[role="menuitem"]')].map((item) => item.textContent);
}

async function runDetectedLink() {
  const entry = [...document.querySelectorAll<HTMLElement>('.palette__title')].find(
    (title) => title.textContent === OPEN_LINK,
  );
  await act(async () => entry?.click());
}

const RESTART = "Restart Conduit's background service";
const QUIT = 'Quit and stop all agents';
const MOVE = 'Move session to new window';
const ROW_MOVE = 'Move to new window';
const OPEN_LINK = 'Terminal: Open Detected Link…';

async function openLocal() {
  await mount([local]);
  await say({ type: 'activateSession', sessionId: local });
}
async function openElsewhere() {
  await mount([elsewhere]);
  await say({ type: 'activateSession', sessionId: elsewhere });
}

it('Desktop offers its own commands and window moves for an agent on this computer', async () => {
  await openLocal();
  const open = terminal(local);
  const found = await commands();
  expect(found).toEqual(expect.arrayContaining([RESTART, QUIT, MOVE, OPEN_LINK]));
  await runDetectedLink();
  expect(open).toHaveBeenCalledOnce();
  expect(await menuOf(`.session[data-sessionid="${local}"]`)).toContain(ROW_MOVE);
  expect(await menuOf('[data-terminal-tab]')).toContain(ROW_MOVE);
});

it('Desktop offers no window moves for an agent on another machine', async () => {
  await openElsewhere();
  const open = terminal(elsewhere);
  const found = await commands();
  expect(found).toEqual(expect.arrayContaining([RESTART, QUIT, OPEN_LINK]));
  expect(found).not.toContain(MOVE);
  await runDetectedLink();
  expect(open).toHaveBeenCalledOnce();
  expect(await menuOf(`.session[data-sessionid="${elsewhere}"]`)).not.toContain(ROW_MOVE);
  expect(await menuOf('[data-terminal-tab]')).not.toContain(ROW_MOVE);
});

it('a browser offers no background service, quit or window moves', async () => {
  shell.desktop = false;
  await openElsewhere();
  terminal(elsewhere);
  const found = await commands();
  expect(found).toContain(OPEN_LINK);
  for (const label of [RESTART, QUIT, MOVE]) expect(found).not.toContain(label);
  expect(await menuOf(`.session[data-sessionid="${elsewhere}"]`)).not.toContain(ROW_MOVE);
  expect(await menuOf('[data-terminal-tab]')).not.toContain(ROW_MOVE);
});
