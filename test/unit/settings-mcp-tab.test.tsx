// @vitest-environment jsdom

import { act, type ComponentProps, useEffect, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentCli, McpInstallStatus } from '../../src/conduit-mcp/install-types';
import { BUILT_IN_PROFILES } from '../../src/conduit-mcp/policy-profiles';
import type { PolicyUiState } from '../../src/conduit-mcp/policy-types';
import type { SetupPlan, SetupStatus } from '../../src/conduit-mcp/setup-types';
import type { RemotePolicyUi } from '../../src/conduit-mcp/ui-types';
import type { NetworkLinkView, NetworkState } from '../../src/contracts/network-state';
import type { WebviewToHost } from '../../src/protocol';
import { type AppSettings, DEFAULT_SETTINGS } from '../../src/settings';
import { RemoteAgentSetup } from '../../webview/components/agent-setup-group';
import { PermissionsAssignments } from '../../webview/components/permissions-assignments';
import { SettingsPage } from '../../webview/components/settings-page';
import { AGENT_SETUP_STR as A, MCP_STR } from '../../webview/conduit-mcp-strings';
import { SettingsProvider } from '../../webview/settings';
import type { SettingsTarget } from '../../webview/settings-target';
import type { ConduitMcpApi } from '../../webview/use-conduit-mcp';

const remoteRows = vi.hoisted(() => ({ current: [] as RemotePolicyUi[] }));
const remoteEdit = vi.hoisted(() => vi.fn());
const linksState = vi.hoisted(() => ({ current: null as NetworkState | null }));
const setTlsLinkDrive = vi.hoisted(() => vi.fn());
vi.mock('../../webview/network-store', () => ({
  useNetworkState: () => linksState.current,
  setTlsLinkDrive,
}));

const S = MCP_STR.install;
const status = (project: boolean): McpInstallStatus => ({
  clis: (['claude', 'codex', 'cursor', 'opencode'] as const).map((cli) => ({
    cli,
    found: true,
    user: { state: 'not-installed', path: `/h/${cli}` },
    project: project
      ? { entries: [], installable: cli !== 'cursor', installPath: `/p/${cli}` }
      : null,
  })),
});

const setupStatus = (): SetupStatus => ({
  home: { path: '/h', prefix: '~' },
  clis: status(false).clis.map((row) => ({
    ...row,
    items: {
      mcp: { state: 'missing', path: row.user.path },
      skill: { state: 'unsupported', path: '' },
      hook: { state: 'unsupported', path: '' },
    },
  })),
  attention: [],
});

const bridge = vi.hoisted(() => ({
  post: vi.fn<(m: unknown) => void>(),
  mcpInstallStatus: vi.fn<(p: string | null) => Promise<McpInstallStatus>>(),
  mcpInstallAct: vi.fn(),
  agentSetupStatus: vi.fn<() => Promise<SetupStatus>>(),
  agentSetupPlan: vi.fn<() => Promise<SetupPlan>>(),
  agentSetupApply: vi.fn(),
}));
const seed = vi.hoisted(() => ({ settings: undefined as AppSettings | undefined }));
const roles = vi.hoisted(() => ({ stepBack: vi.fn<() => boolean>() }));
vi.mock('../../webview/components/permissions-roles', () => ({
  PermissionsRoles: ({ registerBack }: { registerBack(handler: (() => boolean) | null): void }) => {
    useEffect(() => {
      registerBack(() => roles.stepBack());
      return () => registerBack(null);
    }, [registerBack]);
    const [count, setCount] = useState(0);
    return (
      <>
        <p>roles panel</p>
        <button type="button" className="roles-counter" onClick={() => setCount((n) => n + 1)}>
          count {count}
        </button>
      </>
    );
  },
}));
const policyFixture = (): PolicyUiState => ({
  editToken: 'v1',
  saveError: null,
  backupWarning: null,
  profiles: [...BUILT_IN_PROFILES],
  assignments: [],
  sessions: {},
  grants: [],
  legacy: { global: {}, byCli: {}, sessions: {} },
  readOnly: false,
});
vi.mock('../../webview/use-conduit-mcp', () => ({
  useConduitMcp: () => ({
    remoteEdit,
    state: { requests: { open: [] }, policy: { ...policyFixture(), machines: remoteRows.current } },
  }),
}));
vi.mock('../../webview/bridge', async (importOriginal) => {
  const orig = await importOriginal<typeof import('../../webview/bridge')>();
  return {
    ...orig,
    ...bridge,
    get initialSettings() {
      return seed.settings ?? orig.initialSettings;
    },
  };
});

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});

let root: Root | null = null;
let host: HTMLDivElement;
beforeEach(() => {
  vi.useFakeTimers();
  HTMLElement.prototype.scrollIntoView = vi.fn();
  bridge.agentSetupStatus.mockImplementation(async () => setupStatus());
  bridge.mcpInstallStatus.mockImplementation(async (p) => status(p !== null));
});
afterEach(async () => {
  const current = root;
  root = null;
  if (current) await act(async () => current.unmount());
  host?.remove();
  document.body.innerHTML = '';
  vi.useRealTimers();
  vi.clearAllMocks();
  seed.settings = undefined;
});

async function mount(
  o: {
    tab?: 'general' | 'mcp';
    projectPath?: string | null;
    initialCli?: AgentCli;
    serverConnected?: boolean;
    page?: Partial<ComponentProps<typeof SettingsPage>>;
  } = {},
) {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await render(o);
}
async function render(
  o: {
    tab?: 'general' | 'mcp';
    projectPath?: string | null;
    initialCli?: AgentCli;
    serverConnected?: boolean;
    page?: Partial<ComponentProps<typeof SettingsPage>>;
  } = {},
) {
  await act(async () =>
    root?.render(
      <SettingsProvider>
        <SettingsPage
          onOpenConnection={() => {}}
          agents={[]}
          initialTab={o.tab ?? 'mcp'}
          projectPath={o.projectPath ?? null}
          initialCli={o.initialCli}
          serverConnected={o.serverConnected ?? true}
          onClose={() => {}}
          onSetChangesView={() => {}}
          {...o.page}
        />
      </SettingsProvider>,
    ),
  );
}
const mcpTabs = () => [...document.body.querySelectorAll<HTMLElement>('[role="tab"]')];
const selectedMcpTab = () =>
  mcpTabs().find((t) => t.getAttribute('aria-selected') === 'true')?.textContent;

const navLabels = () =>
  [...document.body.querySelectorAll('.settings__navitem')].map((b) => b.textContent);
const groupTitles = () =>
  [...document.body.querySelectorAll('h3.setgroup__title, .agent-setup-title')].map(
    (h) => h.textContent,
  );
const settingSwitch = (title: string) => {
  for (const row of document.body.querySelectorAll('.set')) {
    if (row.querySelector('.set__title')?.textContent === title)
      return row.querySelector<HTMLButtonElement>('[role="switch"]');
  }
  return null;
};
const posted = () =>
  bridge.post.mock.calls
    .map(([m]) => m as WebviewToHost)
    .filter(
      (m): m is Extract<WebviewToHost, { type: 'updateSettings' }> => m.type === 'updateSettings',
    );

describe('Settings → MCP tab', () => {
  it('disables server-owned controls and explains the disconnect', async () => {
    await mount({ serverConnected: false });
    expect(settingSwitch(MCP_STR.settingsToggle)?.disabled).toBe(true);
    expect(document.body.textContent).toContain('Connect to Conduit to change these settings.');
  });
  it('MCP nav item sits after General', async () => {
    await mount();
    expect(navLabels().slice(0, 2)).toEqual(['General', S.tab]);
  });

  it('groups in order: Messaging, Agent setup, Suggestions', async () => {
    await mount();
    expect(groupTitles()).toEqual([MCP_STR.settingsTitle, A.title, S.suggestTitle]);
  });

  it('places Library beside Links in the Settings navigation', async () => {
    await mount();
    expect(navLabels()).toEqual([
      'General',
      'MCP',
      'Links',
      'Library',
      'Appearance',
      'Shortcuts',
      'Skills',
      'About',
    ]);
  });

  it('opens on the MCP Settings tab and with initialMcpTab roles selects Roles', async () => {
    await mount();
    expect(selectedMcpTab()).toBe('Settings');
    await act(async () => root?.unmount());
    root = null;
    await mount({ page: { initialMcpTab: 'roles' } });
    expect(selectedMcpTab()).toBe('Roles');
    expect(document.body.textContent).toContain('roles panel');
  });

  it('changing navSeq re-applies the target without remounting', async () => {
    await mount({ page: { navSeq: 1 } });
    const page = document.body.querySelector('.settings-page');
    const row = document.body.querySelector('.mcp-install-row');
    expect(selectedMcpTab()).toBe('Settings');
    await render({ page: { navSeq: 1, initialMcpTab: 'roles' } });
    expect(selectedMcpTab()).toBe('Settings');
    await render({ page: { navSeq: 2, initialMcpTab: 'roles' } });
    expect(selectedMcpTab()).toBe('Roles');
    await act(async () => document.body.querySelector<HTMLElement>('.roles-counter')?.click());
    expect(document.body.querySelector('.roles-counter')?.textContent).toBe('count 1');
    await render({ page: { navSeq: 3, initialMcpTab: 'roles' } });
    expect(selectedMcpTab()).toBe('Roles');
    expect(document.body.querySelector('.roles-counter')?.textContent).toBe('count 1');
    await render({ tab: 'general', page: { navSeq: 4 } });
    expect(navLabels().indexOf('General')).toBe(0);
    expect(document.body.querySelector('.settings__navitem--active')?.textContent).toBe('General');
    expect(document.body.querySelector('.settings-page')).toBe(page);
    expect(row?.isConnected).toBe(false);
    await render({ page: { navSeq: 5 } });
    expect(document.body.querySelector('.settings-page')).toBe(page);
    expect(selectedMcpTab()).toBe('Settings');
  });

  describe('agent deep link', () => {
    const agentsPage = { initialMcpTab: 'agents', initialAgentKey: 'cli:claude' } as const;
    const drawerTitle = () =>
      document.body.querySelector('aside .permissions-drawer__title')?.textContent ?? null;
    const nav = (label: string) =>
      [...document.body.querySelectorAll<HTMLButtonElement>('.settings__navitem')].find(
        (b) => b.textContent === label,
      );

    it('leaving the Agents tab and returning does not reopen the old agent', async () => {
      await mount({ page: agentsPage });
      expect(drawerTitle()).toBe('claude sessions');
      await act(async () => nav('General')?.click());
      await act(async () => nav(S.tab)?.click());
      expect(selectedMcpTab()).toBe('Agents');
      expect(drawerTitle()).toBeNull();
    });

    it('bumping navSeq with the same agent key reopens it', async () => {
      await mount({ page: { ...agentsPage, navSeq: 1 } });
      await act(async () =>
        document.body.querySelector<HTMLElement>('[aria-label="Close"]')?.click(),
      );
      expect(drawerTitle()).toBeNull();
      await render({ page: { ...agentsPage, navSeq: 2 } });
      expect(drawerTitle()).toBe('claude sessions');
    });
  });

  it('Esc steps back through a registered handler before closing', async () => {
    const onClose = vi.fn();
    await mount({ page: { initialMcpTab: 'roles', onClose } });
    const esc = () =>
      act(async () => {
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      });
    roles.stepBack.mockReturnValueOnce(true);
    await esc();
    expect(roles.stepBack).toHaveBeenCalledTimes(1);
    expect(onClose).not.toHaveBeenCalled();
    roles.stepBack.mockReturnValueOnce(false);
    await esc();
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('the Settings tab has no Open Permissions button', async () => {
    await mount();
    expect(document.body.textContent).not.toContain('Open Permissions');
  });

  it('the Messaging group says Conduit’s policy is the only gate once installed', async () => {
    await mount();
    const hints = [...document.body.querySelectorAll('.settools__hint')].map((p) => p.textContent);
    expect(hints).toContain(S.singleGate);
  });

  it('four rows in fixed order Claude Code, Codex, Cursor, OpenCode', async () => {
    await mount();
    const names = [...document.body.querySelectorAll('.agent-setup-expander')].map(
      (n) => n.textContent,
    );
    expect(names).toEqual(['Claude Code', 'Codex', 'Cursor', 'OpenCode']);
    expect(bridge.agentSetupStatus).toHaveBeenCalled();
  });

  it('project section hidden without a project, shown with one', async () => {
    await mount();
    expect(document.body.querySelector('.mcp-project')).toBeNull();
    await act(async () => root?.unmount());
    root = null;
    await mount({ projectPath: '/work/app' });
    expect(bridge.mcpInstallStatus).toHaveBeenLastCalledWith('/work/app');
    expect(document.body.querySelector('.mcp-project')).not.toBeNull();
  });

  it('master off: rows usable, hint shown', async () => {
    await mount();
    expect(document.body.textContent).not.toContain(S.masterOffHint);
    await act(async () => settingSwitch(MCP_STR.settingsToggle)?.click());
    expect(document.body.textContent).toContain(S.masterOffHint);
    const install = document.body.querySelector<HTMLButtonElement>(
      `button[aria-label="${A.actionFor(A.setup, 'Codex')}"]`,
    );
    expect(install?.disabled).toBe(false);
  });

  it('turning Suggestions on clears dismissals in the same update (AC12)', async () => {
    seed.settings = {
      ...DEFAULT_SETTINGS,
      mcpInstallSuggest: false,
      mcpInstallPromptDismissed: { codex: true },
    };
    await mount();
    expect(settingSwitch(S.suggestToggle)?.getAttribute('aria-checked')).toBe('false');
    await act(async () => settingSwitch(S.suggestToggle)?.click());
    await act(async () => {
      vi.advanceTimersByTime(300);
    });
    const sent = posted();
    expect(sent).toHaveLength(1);
    expect(sent[0].settings.mcpInstallSuggest).toBe(true);
    expect(sent[0].settings.mcpInstallPromptDismissed).toEqual({});
  });

  it('initialCli focuses that row’s first button', async () => {
    await mount({ initialCli: 'cursor' });
    expect(document.activeElement?.textContent).toBe('Cursor');
  });

  it('initialCli focuses only on the first open, not when switching back to the tab', async () => {
    await mount({ initialCli: 'cursor' });
    const nav = (label: string) =>
      [...document.body.querySelectorAll<HTMLButtonElement>('.settings__navitem')].find(
        (b) => b.textContent === label,
      );
    expect(document.activeElement?.textContent).toBe('Cursor');
    await act(async () => nav('General')?.click());
    await act(async () => nav(S.tab)?.click());
    expect(document.activeElement?.textContent).not.toBe('Cursor');
  });

  it('Check again keeps rows mounted and focus in the agent setup group', async () => {
    const initial = setupStatus();
    const codex = initial.clis.find((row) => row.cli === 'codex');
    if (codex) codex.items.mcp.state = 'unreadable';
    bridge.agentSetupStatus.mockResolvedValue(initial);
    await mount();
    const check = [
      ...document.body.querySelectorAll<HTMLButtonElement>('[data-cli="codex"] button'),
    ].find((button) => button.textContent === A.check && !button.closest('[hidden]'));
    check?.focus();
    let release: () => void = () => {};
    bridge.agentSetupStatus.mockImplementation(
      () =>
        new Promise((resolve) => {
          release = () => resolve(setupStatus());
        }),
    );
    await act(async () => check?.click());
    expect(document.activeElement).toBe(check);
    expect(document.body.querySelectorAll('.mcp-install-row')).toHaveLength(4);
    expect(
      document.body.querySelector('[data-cli="codex"] .mcp-install-row__status')?.textContent,
    ).toContain(A.state.unreadable);
    await act(async () => release());
    expect(
      document.body.querySelector('[data-cli="codex"] .mcp-install-row__status')?.textContent,
    ).toContain(A.state.missing);
  });

  it('reviews user setup separately and preserves the project section', async () => {
    bridge.agentSetupPlan.mockResolvedValue({
      id: 'review-id',
      home: { path: '/h', prefix: '~' },
      permissions: [],
      entries: [{ cli: 'claude', item: 'mcp', action: 'add', path: '/h/claude' }],
    });
    await mount({ projectPath: '/work/app' });
    const install = document.body.querySelector<HTMLButtonElement>(
      `button[aria-label="${A.actionFor(A.setup, 'Claude Code')}"]`,
    );
    await act(async () => install?.click());
    expect(bridge.agentSetupPlan).toHaveBeenCalledWith({ cli: 'claude', action: 'setup' });
    expect(bridge.agentSetupApply).not.toHaveBeenCalled();
    expect(
      document.body.querySelector('[role="dialog"] .agent-setup-path [aria-hidden="true"]')
        ?.textContent,
    ).toBe('~/claude');
    expect(
      document.body.querySelector('[role="dialog"] .agent-setup-path .sr-only')?.textContent,
    ).toBe('/h/claude');
    expect(
      document.body.querySelector(`button[aria-label="${S.installProjectAria('claude')}"]`),
    ).not.toBeNull();
  });

  it('clears the MCP attention dot when setup is current on recheck', async () => {
    bridge.agentSetupStatus.mockResolvedValue({
      ...setupStatus(),
      attention: [{ cli: 'codex', item: 'skill', state: 'missing' }],
    });
    await mount();
    expect(document.body.querySelector('.agent-setup-dot')).not.toBeNull();
    expect(document.body.querySelector('.settings__navitem--active')?.textContent).toContain(
      A.attention,
    );
    bridge.agentSetupStatus.mockResolvedValue(setupStatus());
    await act(async () => window.dispatchEvent(new Event('focus')));
    expect(document.body.querySelector('.agent-setup-dot')).toBeNull();
  });

  it('keeps an absent CLI hidden until it is the focus target', async () => {
    const initial = setupStatus();
    const cursor = initial.clis.find((row) => row.cli === 'cursor');
    if (cursor) cursor.found = false;
    bridge.agentSetupStatus.mockResolvedValue(initial);
    await mount({ page: { navSeq: 1 } });
    expect(document.body.querySelector('[data-cli="cursor"]')).toBeNull();
    await render({ initialCli: 'cursor', page: { navSeq: 2 } });
    expect(document.activeElement?.textContent).toBe('Cursor');
    expect(document.body.querySelector('[data-cli="cursor"]')?.textContent).toContain(
      A.state['not-found'],
    );
  });

  it('General no longer contains the messaging master switch', async () => {
    await mount({ tab: 'general' });
    expect(settingSwitch(MCP_STR.settingsToggle)).toBeNull();
    expect(groupTitles()).not.toContain(MCP_STR.settingsTitle);
  });
});

it('lists connections and opens the selected connection', async () => {
  const onOpenConnection = vi.fn();
  const own = (name: string): NetworkLinkView => ({
    machineId: name,
    linkId: name,
    name,
    trust: 'own',
    transport: 'tls',
    state: 'up',
    editToken: '',
    since: '',
    revokedBy: null,
    addresses: [],
    capabilities: { messaging: true, monitor: false, drive: false },
    peerCapabilities: null,
    unsupported: [],
    fingerprint: '',
    lastActivity: null,
    snapshot: null,
  });
  linksState.current = {
    machineId: 'self',
    selfName: 'Self',
    links: [own('First'), own('Second')],
    listening: [],
    machines: [],
    pairing: null,
    pendingInvite: null,
  };
  try {
    await mount({ page: { initialTab: 'links', onOpenConnection } });
    const second = host.querySelector<HTMLButtonElement>('button[aria-label="Second, connected"]');
    expect(second).toBeDefined();
    await act(async () => second?.click());
    expect(host.textContent).not.toContain('Rules');
    expect(host.querySelector('select, [role="switch"]')).toBeNull();
    expect(onOpenConnection).toHaveBeenCalledWith('Second');
  } finally {
    linksState.current = null;
  }
});

it('lists a controller separately from the agents on this computer', async () => {
  linksState.current = {
    machineId: 'self',
    selfName: 'Self',
    links: [
      {
        machineId: 'controller',
        linkId: 'link',
        name: 'Laptop',
        trust: 'own',
        transport: 'ssh',
        controller: true,
        state: 'up',
        editToken: '',
        since: '',
        revokedBy: null,
        addresses: [],
        capabilities: { messaging: true, monitor: true, drive: true },
        peerCapabilities: null,
        unsupported: [],
        fingerprint: '',
        lastActivity: null,
        snapshot: null,
      },
    ],
    listening: [],
    machines: [],
    pairing: null,
    pendingInvite: null,
  };
  try {
    await mount({ page: { initialMcpTab: 'agents' } });
    expect(host.textContent).toContain('What agents on this computer may do there');
    expect(host.textContent).toContain('What agents from Laptop may do on this computer');
    const role = host.querySelector<HTMLSelectElement>('select[aria-label="Role for Laptop"]');
    expect(role?.value).toBe('lead');
    expect(role?.disabled).toBe(false);
  } finally {
    linksState.current = null;
  }
});

it('reviews a fresh setup plan on the selected machine after an expired plan', async () => {
  const plan = {
    id: 'first',
    home: { path: '/remote', prefix: '~' },
    permissions: [],
    entries: [{ cli: 'claude', item: 'mcp', action: 'add', path: '/remote/claude' }],
  } satisfies SetupPlan;
  let planReads = 0;
  const config = vi.fn<SettingsTarget['config']>(async (op) => {
    if (op.op === 'setup.get')
      return { ok: true, result: { op: 'setup', rev: '1', status: setupStatus() } };
    if (op.op === 'setup.plan') {
      planReads += 1;
      return {
        ok: true,
        result: { op: 'setupPlan', plan: { ...plan, id: planReads === 1 ? 'first' : 'second' } },
      };
    }
    if (op.op === 'setup.apply' && op.planId === 'second')
      return { ok: true, result: { op: 'setupApplied', results: [] } };
    return { ok: false, error: 'not_found', message: 'Setup review expired' };
  });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () =>
    root?.render(<RemoteAgentSetup machineId="remote" config={config} connected />),
  );
  const install = host.querySelector<HTMLButtonElement>(
    `button[aria-label="${A.actionFor(A.setup, 'Claude Code')}"]`,
  );
  expect(install).not.toBeNull();
  await act(async () => install?.click());
  const confirm = () => document.querySelector<HTMLButtonElement>('[role="dialog"] .btn--primary');
  expect(confirm()).not.toBeNull();
  await act(async () => confirm()?.click());
  expect(planReads).toBe(2);
  expect(config.mock.calls.map(([op]) => op).filter(({ op }) => op === 'setup.apply')).toEqual([
    { op: 'setup.apply', planId: 'first' },
  ]);
  await act(async () => confirm()?.click());
  expect(config).toHaveBeenCalledWith({ op: 'setup.apply', planId: 'second' });
  expect(bridge.agentSetupApply).not.toHaveBeenCalled();
});

it('labels the default role control on the selected machine’s MCP Agents page', async () => {
  linksState.current = {
    machineId: 'self',
    selfName: 'Self',
    links: [],
    listening: [],
    pairing: null,
    pendingInvite: null,
    machines: [
      {
        machine: 'Studio',
        machine_id: 'studio',
        target: 'studio.local',
        state: 'down',
        mode: 'full',
        os: 'windows',
        arch: 'x64',
        conduit_version: null,
        agents: [],
        sessions: 0,
        last_seen: null,
        survives_logout: null,
      },
    ],
  };
  remoteRows.current = [
    {
      machineId: 'studio',
      name: 'Studio',
      link: 'down',
      rev: 1,
      status: 'applied',
      nativeSupport: true,
      nativeReviewRequired: false,
      refusal: null,
      conflict: null,
      grants: [],
      policy: {
        ...policyFixture(),
        assignments: [
          {
            point: { kind: 'default' },
            assignment: {
              profileId: 'observer',
              exceptions: [],
              onScreenOnly: false,
            },
          },
        ],
      },
    },
  ];
  try {
    await mount({ page: { initialMachineId: 'studio', initialMcpTab: 'agents' } });
    expect(host.querySelector('h1')?.textContent).toBe('MCP on Studio');
    const role = host.querySelector<HTMLSelectElement>('.permissions-agents-list__new select');
    expect(role?.value).toBe('observer');
    expect(role?.labels?.[0]?.textContent).toBe('New agents start with');
    expect(role?.disabled).toBe(false);
    if (!role) throw new Error('Missing default-role select');
    remoteEdit.mockResolvedValue({ ok: true });
    role.focus();
    await act(async () => {
      role.value = 'worker';
      role.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(role.value).toBe('worker');
    expect(remoteEdit).not.toHaveBeenCalled();
    const button = (label: string) =>
      [...host.querySelectorAll('button')].find((item) => item.textContent === label);
    const review = button('Review changes');
    expect(review).toBeDefined();
    review?.focus();
    await act(async () => review?.click());
    const heading = [...host.querySelectorAll('h3')].find((item) =>
      item.textContent?.startsWith('Review assignment'),
    );
    expect(heading).toBeDefined();
    expect(document.activeElement).toBe(heading);
    await act(async () => button('Back')?.click());
    expect(document.activeElement).toBe(button('Review changes'));
    await act(async () => button('Cancel')?.click());
    expect(document.activeElement).toBe(role);
    await act(async () => {
      role.value = 'worker';
      role.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await act(async () => button('Review changes')?.click());
    await act(async () => button('Confirm and save')?.click());
    expect(remoteEdit).toHaveBeenCalledWith(
      'studio',
      'v1',
      {
        kind: 'assignment',
        point: { kind: 'default' },
        assignment: { profileId: 'worker', exceptions: [], onScreenOnly: false },
      },
      undefined,
    );

    // The RPC can reply before the renderer sees the next policy broadcast.
    expect(role.value).toBe('worker');
    expect(role.disabled).toBe(true);
    const [remote] = remoteRows.current;
    remoteRows.current = [
      {
        ...remote,
        rev: 2,
        policy: {
          ...remote.policy,
          editToken: 'v2',
          assignments: [
            {
              point: { kind: 'default' },
              assignment: {
                profileId: 'worker',
                exceptions: [],
                onScreenOnly: false,
              },
            },
          ],
        },
      },
    ];
    await render({ page: { initialMachineId: 'studio', initialMcpTab: 'agents' } });
    expect(role.value).toBe('worker');
    expect(role.disabled).toBe(false);
  } finally {
    linksState.current = null;
    remoteRows.current = [];
  }
});

it('keeps drive editable only for the selected own TLS connection', async () => {
  const link: NetworkLinkView = {
    machineId: 'studio',
    linkId: 'link',
    name: 'Studio',
    trust: 'own',
    transport: 'tls',
    state: 'up',
    editToken: 'shown-revision',
    since: '',
    revokedBy: null,
    addresses: [],
    capabilities: { messaging: true, monitor: true, drive: true },
    peerCapabilities: null,
    unsupported: [],
    fingerprint: '',
    lastActivity: null,
    snapshot: null,
  };
  linksState.current = {
    machineId: 'self',
    selfName: 'Self',
    listening: [],
    machines: [],
    pairing: null,
    pendingInvite: null,
    links: [
      link,
      { ...link, machineId: 'laptop', name: 'Laptop', transport: 'ssh', controller: true },
    ],
  };
  try {
    setTlsLinkDrive.mockResolvedValue('ok');
    await mount({ page: { initialMcpTab: 'agents', initialAgentKey: 'peer:studio' } });
    const switches = host.querySelectorAll<HTMLButtonElement>('button[role="switch"]');
    expect(switches).toHaveLength(1);
    expect(switches[0].getAttribute('aria-label')).toBe(
      'Let agents from Studio type into sessions on this computer',
    );
    expect(switches[0].getAttribute('aria-checked')).toBe('true');
    await act(async () => switches[0].click());
    expect(setTlsLinkDrive).toHaveBeenCalledWith('studio', false, 'shown-revision');
  } finally {
    linksState.current = null;
  }
});

it('reviews and saves a controller assignment with the selected machine’s portable token', async () => {
  const portable = { ...policyFixture(), editToken: 'portable-v1' };
  const combined = { ...portable, editToken: JSON.stringify(['portable-v1', 'rules-v2']) };
  const point = { kind: 'peer', machineId: 'controller' } as const;
  const assignment = { profileId: 'observer', exceptions: [], onScreenOnly: false };
  const reviewLocalPolicy = vi.fn().mockResolvedValue({ ok: true });
  const saveAssignment = vi.fn().mockResolvedValue({ ok: true });
  const mcp = {
    state: { policy: { machines: [{ machineId: 'studio', status: 'applied', policy: portable }] } },
    reviewLocalPolicy,
    saveAssignment,
  } as unknown as ConduitMcpApi;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () =>
    root?.render(
      <PermissionsAssignments
        mcp={mcp}
        policy={combined}
        sessions={[]}
        serverConnected
        machineName="Studio"
        controllers={[{ machineId: 'controller', name: 'This computer' }]}
        registerBack={() => {}}
      />,
    ),
  );
  const role = host.querySelector<HTMLSelectElement>('select[aria-label="Role for This computer"]');
  if (!role) throw new Error('Missing controller role');
  await act(async () => {
    role.value = 'observer';
    role.dispatchEvent(new Event('change', { bubbles: true }));
  });
  for (const label of ['Review changes', 'Confirm and save']) {
    const button = [...host.querySelectorAll('button')].find(
      (candidate) => candidate.textContent === label,
    );
    expect(button).toBeDefined();
    await act(async () => button?.click());
  }
  expect(reviewLocalPolicy).toHaveBeenCalledWith(
    { kind: 'assignment', point, assignment },
    'portable-v1',
  );
  expect(saveAssignment).toHaveBeenCalledWith(point, assignment, 'portable-v1', undefined);
});
