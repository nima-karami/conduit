// @vitest-environment jsdom
import type { Directory } from '@conduit/protocol/network/directory';
import { qualify } from '@conduit/workspace/contracts/machine-id';
import type { HostToWebview } from '@conduit/workspace/protocol';
import { DEFAULT_SETTINGS } from '@conduit/workspace/settings';
import { act, type MouseEvent } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from './app';
// The bridge loads it on the first message, which may come after the test has ended.
import './host/fake-shell';
import { installBrowserShell, openLink } from './bridge';
import { createFakeNetwork, demoDirectory, MACHINES, withOffline } from './dashboard/network.fake';
import type { OpenDoc } from './editor/docs';
import { browserTabs } from './host/browser-tabs';
import './navigation/command-palette';
import { SettingsProvider } from './settings/settings';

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
vi.mock('./shell/center-pane', async () => {
  const { WebView } = await import('./web/web-view');
  return {
    CenterPane({
      layout,
      onTabContextMenu,
    }: {
      layout: { groups: { docs: OpenDoc[] }[]; webDocs: OpenDoc[] };
      onTabContextMenu(e: MouseEvent, doc: OpenDoc, group: 1 | 2): void;
    }) {
      return (
        <>
          {layout.groups[0]?.docs.map((doc) => (
            <button key={doc.id} type="button" onContextMenu={(e) => onTabContextMenu(e, doc, 1)}>
              {doc.path}
            </button>
          ))}
          {layout.webDocs.map((doc) => (
            <WebView key={doc.id} url={doc.path} sessionId={doc.sessionId} />
          ))}
        </>
      );
    },
  };
});

const machine = MACHINES.workstation;
const session = qualify(machine, 'deploy');
const file = qualify(machine, '/w/notes.txt');
const local = 'http://localhost:5173/';
const public_ = 'https://example.test/notes';
const machineName = 'Workstation';
/** The palette and the prompt are loaded when first asked for. */
const LAZY = { timeout: 10_000 };

const viewOnly: Directory = {
  ...demoDirectory,
  sessions: demoDirectory.sessions.map((s) =>
    s.session === 'deploy' ? { ...s, access: 'view' as const } : s,
  ),
};

let root: Root;
let stop: () => void;
const mounted = vi.fn(async () => () => {});
const opened = vi.fn(() => null);
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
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
  vi.stubGlobal('open', opened);
  vi.stubGlobal('isSecureContext', false);
  Element.prototype.scrollIntoView ??= () => {};
});
afterEach(async () => {
  await act(async () => root.unmount());
  stop();
  document.body.replaceChildren();
  localStorage.clear();
  sessionStorage.clear();
  vi.unstubAllGlobals();
  mounted.mockClear();
  opened.mockClear();
});

const say = (message: HostToWebview) =>
  act(async () => {
    for (const hear of heard) hear(message, machine);
  });

async function start(directory: Directory = demoDirectory, extra: string[] = []) {
  const network = createFakeNetwork({ directory });
  stop = installBrowserShell('0.0.0', {
    person: directory.me,
    network: network.store,
    preview: mounted,
  });
  const tabs = browserTabs(directory.me);
  tabs.load();
  tabs.save({
    agents: [session],
    selected: session,
    docs: [
      { kind: 'file', path: file, sessionId: session, active: true },
      ...extra.map((path) => ({ kind: 'web' as const, path, sessionId: session })),
    ],
  });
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
    settings: DEFAULT_SETTINGS,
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
    doc: {
      path: file,
      content: 'notes',
      language: 'plaintext',
      binary: false,
      truncated: false,
    },
  });
  await vi.waitFor(() => expect(button(file)).toBeDefined(), { timeout: 10_000 });
  return network;
}
const button = (label: string) =>
  [...document.querySelectorAll('button')].find((item) => item.textContent === label);
const message = () => document.querySelector('.webview__error-title')?.textContent;

const type = (input: HTMLInputElement, value: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });

/** "Open web page…" from the command palette, as a person does it. */
async function prompt(address: string) {
  // With no network host the fake browser answers the app's own requests with an error.
  while (button('Dismiss')) await act(async () => button('Dismiss')?.click());
  await act(async () =>
    document.body.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'P',
        code: 'KeyP',
        ctrlKey: true,
        shiftKey: true,
        bubbles: true,
      }),
    ),
  );
  const search = await vi.waitFor(() => {
    const input = document.querySelector<HTMLInputElement>('.palette__input');
    if (!input) throw Error('no palette');
    return input;
  }, LAZY);
  await type(search, '>Open web page');
  const command = await vi.waitFor(() => {
    const row = [...document.querySelectorAll<HTMLElement>('.palette__title')].find((item) =>
      item.textContent?.includes('Open web page'),
    );
    if (!row) throw Error('no command');
    return row;
  }, LAZY);
  await act(async () => command.click());
  const field = await vi.waitFor(() => {
    const input = document.querySelector<HTMLInputElement>('[role="dialog"] .modal__input');
    if (!input) throw Error('no prompt');
    return input;
  }, LAZY);
  await type(field, address);
  await act(async () => button('Open')?.click());
}
const agentOpens = (url: string) =>
  say({
    type: 'mcp:ui',
    requestId: `open-${url}`,
    sessionId: session,
    action: { kind: 'openUrl', url, focus: true },
  });
// A terminal link and a link in a file both go through `openLink`.
const click = (url: string) => act(async () => void openLink(url));

const callers = [
  ['Open web page', prompt],
  ['a link in the terminal or a file', click],
  ['the agent’s open_url', agentOpens],
] as const;

describe.each(callers)('%s', (_name, open) => {
  it('frames the agent’s localhost with Control', async () => {
    await start();
    await open(local);
    await vi.waitFor(() => expect(mounted).toHaveBeenCalledOnce(), LAZY);
    expect(mounted.mock.calls[0]?.slice(1, 3)).toEqual([
      { kind: 'localhost', session, port: 5173 },
      '/',
    ]);
    expect(opened).not.toHaveBeenCalled();
  });

  it.each([
    ['View', viewOnly, 'You need Control to open this page'],
    ['an offline machine', withOffline(demoDirectory, machine), `${machineName} is offline`],
  ])('says why with %s', async (_label, directory, words) => {
    await start(directory);
    await open(local);
    expect(message()).toBe(words);
    expect(mounted).not.toHaveBeenCalled();
    expect(opened).not.toHaveBeenCalled();
  });
});

it.each([
  ['Open web page', prompt],
  ['a link', click],
])('%s opens a public page in a new browser tab on the click', async (_name, open) => {
  await start();
  await open(public_);
  expect(opened).toHaveBeenCalledExactlyOnceWith(public_, '_blank', 'noopener,noreferrer');
  expect(document.querySelector('.webview')).toBeNull();
});

it('leaves a link for a public page the agent asks for', async () => {
  await start();
  await agentOpens(public_);
  expect(document.querySelector<HTMLAnchorElement>('.webview a')?.href).toBe(public_);
  expect(opened).not.toHaveBeenCalled();
});

it('keeps the asked address and its agent, and nothing else, over a refresh', async () => {
  const asked = 'http://127.0.0.1:5173/';
  await start();
  await agentOpens(asked);
  await vi.waitFor(() =>
    expect(browserTabs(demoDirectory.me).load().docs).toContainEqual({
      kind: 'web',
      path: asked,
      sessionId: session,
      active: true,
    }),
  );
});

it('brings the tab back after a refresh', async () => {
  await start(demoDirectory, [local]);
  await vi.waitFor(() => expect(button(local)).toBeDefined());
  expect(document.querySelector('.webview')).not.toBeNull();
});
