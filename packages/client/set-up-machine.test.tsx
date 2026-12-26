// @vitest-environment jsdom
import { qualify } from '@conduit/workspace/contracts/machine-id';
import { DEFAULT_SETTINGS } from '@conduit/workspace/settings';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';

type Heard = (message: object, machine: string | null) => void;
type OpenSetUp = (cli: string, session: string) => void;
const fake = vi.hoisted(() => ({
  heard: new Set<Heard>(),
  openSetUp: null as OpenSetUp | null,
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
vi.mock('./shell/center-pane', () => ({
  CenterPane({ onOpenMcpSettings }: { onOpenMcpSettings: OpenSetUp }) {
    fake.openSetUp = onOpenMcpSettings;
    return null;
  },
}));
vi.mock('./settings/settings-page', () => ({
  SettingsPage(props: object) {
    fake.settings(props);
    return null;
  },
}));

import { emptyPolicyUi } from '@conduit/workspace/conduit-mcp/ui-types';
import { App } from './app';
// The bridge loads it on the first message, which may come after the test has ended.
import './host/fake-shell';
import { createFakeNetwork, MACHINES } from './dashboard/network.fake';
import { MCP_STR } from './messages/conduit-mcp-strings';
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
const say = (message: object, machine: string | null) =>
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
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  fake.openSetUp = null;
  vi.clearAllMocks();
});
const setUp = {
  cli: 'claude',
  install: 'not-installed',
  launch: 1,
  reason: 'no-initialize',
};
const messaging = (notConnected: object) => ({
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
    notConnected,
    awaitingApproval: [],
    waitingAsks: 0,
    policy: emptyPolicyUi(),
    requests: {
      open: [],
      ended: [],
      presence: { state: 'here', since: new Date().toISOString(), until: null, lastAway: null },
    },
  },
});
const agents = async () => {
  const state = { type: 'state', agents: [], projects: [], settings: DEFAULT_SETTINGS };
  await say({ ...state, sessions: [session('here')] }, null);
  await say({ ...state, sessions: [session(THERE)] }, MACHINES.workstation);
  await say(messaging({ here: setUp }), null);
  await say(messaging({ [THERE]: setUp }), MACHINES.workstation);
};
const opened = () => vi.waitFor(() => expect(fake.settings).toHaveBeenCalled(), { timeout: 5000 });

it.each([
  ['another machine', THERE, MACHINES.workstation],
  ['this computer', 'here', undefined],
])('set-up from the banner of an agent on %s opens Settings there', async (_, id, machine) => {
  await agents();
  await vi.waitFor(() => expect(fake.openSetUp).not.toBeNull(), { timeout: 5000 });
  await act(async () => fake.openSetUp?.('claude', id));
  await opened();
  expect(fake.settings.mock.lastCall?.[0]).toMatchObject({
    initialTab: 'mcp',
    initialCli: 'claude',
    initialMachineId: machine,
  });
});

it.each([
  ['another machine', THERE, MACHINES.workstation],
  ['this computer', 'here', undefined],
])('set-up from the menu of an agent on %s opens Settings there', async (_, id, machine) => {
  await agents();
  const row = await vi.waitFor(
    () => {
      const found = document.querySelector(`[data-sessionid="${id}"]`);
      expect(found).not.toBeNull();
      return found as Element;
    },
    { timeout: 5000 },
  );
  await act(
    async () =>
      void row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })),
  );
  const entry = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((one) =>
    one.textContent?.includes(MCP_STR.install.setupCommand),
  );
  expect(entry).toBeDefined();
  await act(async () => entry?.click());
  await opened();
  expect(fake.settings.mock.lastCall?.[0]).toMatchObject({
    initialTab: 'mcp',
    initialCli: 'claude',
    initialMachineId: machine,
  });
});
