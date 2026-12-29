// @vitest-environment jsdom
// Every way into a page of Settings from the workbench, by the page it has to land on.
import { emptyPolicyUi } from '@conduit/workspace/conduit-mcp/ui-types';
import { qualify } from '@conduit/workspace/contracts/machine-id';
import { DEFAULT_SETTINGS } from '@conduit/workspace/settings';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';

type Heard = (message: object, machine: string | null) => void;
type Press = Record<string, ((arg?: unknown) => void) | undefined>;
const fake = vi.hoisted(() => ({
  heard: new Set<Heard>(),
  messages: null as Press | null,
  upgrade: null as Press | null,
  whatsNew: null as Press | null,
  workspacePermissions: null as Press | null,
  settings: vi.fn(),
}));
vi.mock('./bridge', async (original) => ({
  ...(await original<typeof import('./bridge')>()),
  isDesktop: true,
  post: vi.fn(),
  attachSession: vi.fn(async () => true),
  subscribe(cb: Heard) {
    fake.heard.add(cb);
    return () => fake.heard.delete(cb);
  },
}));
vi.mock('./editor/editing-code', async () =>
  import('./editor/editing-code.fake').then((m) => m.fakeEditing()),
);
vi.mock('./shell/center-pane', () => ({ CenterPane: () => null }));
vi.mock('./shell/right-pane', () => ({
  RightPane(props: Press) {
    fake.messages = props;
    return null;
  },
}));
vi.mock('./permissions/permissions-upgrade-dialog', () => ({
  PermissionsUpgradeDialog(props: Press) {
    fake.upgrade = props;
    return null;
  },
}));
vi.mock('./release-notes/whats-new-dialog', () => ({
  WhatsNewDialog(props: Press) {
    fake.whatsNew = props;
    return null;
  },
}));
vi.mock('./permissions/session-permissions', async (original) => ({
  ...(await original<typeof import('./permissions/session-permissions')>()),
  SessionPermissions(props: Press) {
    fake.workspacePermissions = props;
    return null;
  },
}));
vi.mock('./settings/settings-page', () => ({
  SettingsPage(props: object) {
    fake.settings(props);
    return null;
  },
}));

import { App } from './app';
// The bridge loads it on the first message, which may come after the test has ended.
import './host/fake-shell';
import { createFakeNetwork, MACHINES } from './dashboard/network.fake';
import { MCP_FIRST } from './messages/mcp-first-strings';
import { SettingsProvider } from './settings/settings';

const THERE = qualify(MACHINES.workstation, 'deploy');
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
const say = (message: object, machine: string | null = null) =>
  act(async () => {
    for (const hear of fake.heard) hear(message, machine);
  });
const session = (id: string) => ({
  id,
  name: id,
  agentId: 'claude',
  home: '/w',
  roots: [],
  status: 'running',
  createdAt: 0,
  lastActiveAt: 0,
});
beforeEach(async () => {
  root = createRoot(document.body.appendChild(document.createElement('div')));
  const network = createFakeNetwork({ thisMachine: MACHINES.laptop });
  network.store.setPreferences({ lastView: 'editor' });
  await act(async () =>
    root.render(
      <SettingsProvider>
        <App network={network.store} />
      </SettingsProvider>,
    ),
  );
  const state = {
    type: 'state',
    agents: [],
    projects: [],
    settings: DEFAULT_SETTINGS,
    sessionsLoaded: true,
  };
  await say({ ...state, sessions: [session('here')] });
  await say({ ...state, sessions: [session(THERE)] }, MACHINES.workstation);
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  Object.assign(fake, {
    messages: null,
    upgrade: null,
    whatsNew: null,
    workspacePermissions: null,
  });
  vi.clearAllMocks();
});

const arrives = (props: object) =>
  vi.waitFor(() => expect(fake.settings.mock.lastCall?.[0]).toMatchObject(props), {
    timeout: 5000,
  });
const there = <T,>(read: () => T | null) =>
  vi.waitFor(
    () => {
      const found = read();
      expect(found).not.toBeNull();
      return found as T;
    },
    { timeout: 5000 },
  );
const press = (init: KeyboardEventInit) =>
  act(async () => void document.body.dispatchEvent(new KeyboardEvent('keydown', init)));

it.each([
  ['openAbout', { initialTab: 'about', initialAboutReleaseNotes: false }],
  ['openReleaseNotes', { initialTab: 'about', initialAboutReleaseNotes: true }],
  ['openSettings', { initialTab: undefined }],
])('the app menu and status icon command %s', async (command, props) => {
  await say({ type: 'menu:command', command });
  await arrives(props);
});

async function palette(title: string) {
  await press({ key: 'P', code: 'KeyP', ctrlKey: true, shiftKey: true, bubbles: true });
  const row = await there(
    () =>
      [...document.querySelectorAll<HTMLElement>('.palette__row')].find((one) =>
        one.textContent?.includes(title),
      ) ?? null,
  );
  await act(async () => row.click());
}

it.each([
  ['Open Settings: General', { initialTab: undefined }],
  ['Open Settings: Account', { initialTab: 'account' }],
  ['Open Settings: Network', { initialTab: 'network' }],
  ['Open Settings: Library', { initialTab: 'library' }],
  ['Open Settings: Appearance', { initialTab: 'appearance' }],
  ['Open Settings: Shortcuts', { initialTab: 'shortcuts' }],
  ['Open Settings: About', { initialTab: 'about' }],
  ['Open Settings: Machine', { initialTab: 'machine' }],
  ['Open Settings: Agents', { initialTab: 'agents' }],
  ['Open Settings: Permissions', { initialTab: 'permissions' }],
  [MCP_FIRST.setupCommand, { initialTab: 'agents' }],
  ['Open Permissions Activity', { initialTab: 'permissions', initialPermissionsTab: 'activity' }],
])('the palette’s “%s”', async (title, props) => {
  await palette(title);
  await arrives(props);
});

it('Messages, where the tools are off', async () => {
  const messages = await there(() => fake.messages);
  await act(async () => messages.onOpenSettings?.());
  await arrives({ initialTab: 'permissions' });
});

it.each([
  ['this computer', 'here', undefined],
  ['another machine', THERE, MACHINES.workstation],
])('a session’s permissions, on %s', async (_, id, machine) => {
  const panel = await there(() => fake.workspacePermissions);
  await act(async () => panel.onOpenInSettings?.({ sessionId: id }));
  await arrives({
    initialTab: 'permissions',
    initialPermissionsTab: 'agents',
    initialMachineId: machine,
  });
});

it('What’s new, for all the notes', async () => {
  await say({ type: 'releaseNotes', version: '1.2.0', notes: 'Better.', showToast: true });
  const open = await there(
    () =>
      [...document.querySelectorAll('button')].find((one) => one.textContent === "What's new") ??
      null,
  );
  await act(async () => open.click());
  const dialog = await there(() => fake.whatsNew);
  await act(async () => dialog.onShowAllNotes?.());
  await arrives({ initialTab: 'about', initialAboutReleaseNotes: true });
});

it('the dialog after the permissions upgrade', async () => {
  const policy = {
    ...emptyPolicyUi(),
    migration: {
      acknowledged: false,
      summary: [
        {
          point: { kind: 'default' },
          fields: [],
          profileId: 'worker',
          exceptions: 0,
          onScreenOnly: false,
        },
      ],
    },
  };
  await say({
    type: 'mcp:state',
    state: {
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
      policy,
      requests: { open: [], ended: [] },
    },
  });
  const dialog = await there(() => fake.upgrade);
  await act(async () => dialog.onReview?.());
  await arrives({ initialTab: 'permissions', initialPermissionsTab: 'agents' });
});

it('the shortcut for Settings', async () => {
  await press({ key: ',', code: 'Comma', ctrlKey: true, bubbles: true });
  await arrives({ initialTab: undefined });
});

it('the account menu', async () => {
  const account = await there(() => document.querySelector<HTMLButtonElement>('button.account'));
  await act(async () => account.click());
  const entry = await there(
    () =>
      [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((one) =>
        one.textContent?.startsWith('Settings'),
      ) ?? null,
  );
  await act(async () => entry.click());
  await arrives({ initialTab: undefined });
});
