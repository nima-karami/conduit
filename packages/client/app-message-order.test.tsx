// @vitest-environment jsdom
import { qualify } from '@conduit/workspace/contracts/machine-id';
import type { HostToWebview } from '@conduit/workspace/protocol';
import { DEFAULT_SETTINGS } from '@conduit/workspace/settings';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { App } from './app';
// The bridge loads it on the first message, which may come after the test has ended.
import './host/fake-shell';
import { installBrowserShell } from './bridge';
import { createFakeNetwork, demoDirectory, MACHINES } from './dashboard/network.fake';
import { browserTabs } from './host/browser-tabs';
import './navigation/command-palette';
import { loadEverything } from './on-demand';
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
vi.mock('./shell/center-pane', () => ({
  CenterPane: ({ files }: { files: Map<string, { content: string }> }) => (
    <main>
      {[...files].map(([path, { content }]) => (
        <pre key={path}>{content}</pre>
      ))}
    </main>
  ),
}));

const machine = MACHINES.workstation;
const session = qualify(machine, 'deploy');
const folder = qualify(machine, '/w');
const file = qualify(machine, '/w/notes.txt');

let root: Root;
let stop: () => void;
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
  await end();
  vi.unstubAllGlobals();
});

async function end() {
  await act(async () => root.unmount());
  stop();
  document.body.replaceChildren();
  localStorage.clear();
  sessionStorage.clear();
}
const say = (message: HostToWebview) =>
  act(async () => {
    for (const hear of heard) hear(message, machine);
  });

async function start() {
  // The app itself starts after this too.
  await loadEverything();
  const network = createFakeNetwork({ directory: demoDirectory });
  stop = installBrowserShell('0.0.0', {
    person: demoDirectory.me,
    network: network.store,
  });
  const tabs = browserTabs(demoDirectory.me);
  tabs.load();
  tabs.save({
    agents: [session],
    selected: session,
    docs: [{ kind: 'file', path: file, sessionId: session, active: true }],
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
        repos: [{ root: folder, name: 'w', folder, tag: 'home' }],
        status: 'running',
        createdAt: 0,
        lastActiveAt: 0,
      },
    ],
  });
  await say({ type: 'activateSession', sessionId: session });
}

const text = (content: string): HostToWebview => ({
  type: 'fileContent',
  doc: { path: file, content, language: 'plaintext', binary: false, truncated: false },
});
const git = (name: string): HostToWebview => ({
  type: 'repoDelta',
  sessionId: session,
  full: false,
  repos: {
    [folder]: {
      changes: [{ path: `${folder}/${name}`, kind: 'M', added: 1, removed: 0, staged: false }],
      lines: true,
      refreshedAt: 1,
    },
  },
});

it('shows the same when the text of a file passes an older message about its repository', async () => {
  const screens: string[] = [];
  for (const order of [
    [git('changed.txt'), text('new text')],
    [text('new text'), git('changed.txt')],
  ]) {
    await start();
    await say(text('old text'));
    for (const message of order) await say(message);
    await vi.waitFor(() =>
      expect(document.querySelector('[aria-label="Changes, 1 change"]')).not.toBeNull(),
    );
    expect(document.body.textContent).toContain('new text');
    screens.push(document.body.textContent ?? '');
    await end();
  }
  expect(screens[1]).toBe(screens[0]);
});
