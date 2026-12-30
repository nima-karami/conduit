// @vitest-environment jsdom

import '../components/loading-dom.testing';
import type { Directory } from '@conduit/protocol/network/directory';
import { act, type ComponentProps, useEffect, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ActivityEntry } from '../../workspace/conduit-mcp/activity-log';
import type { AgentCli, McpInstallStatus } from '../../workspace/conduit-mcp/install-types';
import { BUILT_IN_PROFILES } from '../../workspace/conduit-mcp/policy-profiles';
import type { PolicyUiState } from '../../workspace/conduit-mcp/policy-types';
import type { SetupPlan, SetupStatus } from '../../workspace/conduit-mcp/setup-types';
import type { ConfigReply } from '../../workspace/contracts/machine-config';
import { qualify } from '../../workspace/contracts/machine-id';
import type { HostToWebview, WebviewToHost } from '../../workspace/protocol';
import { type AppSettings, DEFAULT_SETTINGS } from '../../workspace/settings';
import type { Session } from '../../workspace/types';
import { RemoteAgentSetup } from '../agent-setup/agent-setup-group';
import { AGENT_SETUP_STR as A } from '../agent-setup/agent-setup-strings';
import { demoDirectory, MACHINES } from '../dashboard/network.fake';
import { MCP_STR } from '../messages/conduit-mcp-strings';
import type { ConduitMcpApi } from '../messages/use-conduit-mcp';
import { PermissionsAssignments } from '../permissions/permissions-assignments';
import { NetworkStoreContext } from '../shell/seams';
import { createSignedOutNetwork } from '../shell/signed-out-network';
import { SettingsProvider } from './settings';
import { SettingsPage } from './settings-page';
import type { SettingsTarget } from './settings-target';

// The role field's menu measures itself, which jsdom cannot.
vi.stubGlobal(
  'ResizeObserver',
  class {
    observe() {}
    unobserve() {}
    disconnect() {}
  },
);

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
  config: vi.fn<SettingsTarget['config']>(),
}));
type Heard = (event: HostToWebview, from: string | null) => void;
const heard = vi.hoisted(() => new Set<Heard>());
const seed = vi.hoisted(() => ({ settings: undefined as AppSettings | undefined }));
const roles = vi.hoisted(() => ({ stepBack: vi.fn<() => boolean>() }));
vi.mock('../permissions/permissions-roles', () => ({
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
vi.mock('../messages/use-conduit-mcp', () => ({
  useConduitMcp: () => ({
    state: { requests: { open: [] }, policy: { ...policyFixture(), machines: [] } },
    getActivity: async () => ({ rows: [], next: null, writable: true, error: null }),
  }),
}));
vi.mock('../bridge', async (importOriginal) => {
  const orig = await importOriginal<typeof import('../bridge')>();
  return {
    ...orig,
    ...bridge,
    callsOn: () => ({
      permissions: async () => ({
        ok: true,
        result: { op: 'native', rev: 'n1', sessions: {}, impact: null },
      }),
      config: bridge.config,
    }),
    subscribe(listener: Heard) {
      heard.add(listener);
      return () => heard.delete(listener);
    },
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
  bridge.config.mockResolvedValue({ ok: false, error: 'unavailable', message: 'Unavailable' });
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
    tab?: 'general' | 'agents' | 'permissions';
    initialCli?: AgentCli;
    serverConnected?: boolean;
    page?: Partial<ComponentProps<typeof SettingsPage>>;
    directory?: Directory;
  } = {},
) {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await render(o);
}
async function render(
  o: {
    tab?: 'general' | 'agents' | 'permissions';
    initialCli?: AgentCli;
    serverConnected?: boolean;
    page?: Partial<ComponentProps<typeof SettingsPage>>;
    directory?: Directory;
  } = {},
) {
  await act(async () =>
    root?.render(
      <NetworkStoreContext
        value={{ ...createSignedOutNetwork(), directory: () => o.directory ?? null }}
      >
        <SettingsProvider>
          <SettingsPage
            agents={[]}
            initialTab={o.tab ?? 'agents'}
            initialCli={o.initialCli}
            serverConnected={o.serverConnected ?? true}
            onClose={() => {}}
            onSetChangesView={() => {}}
            signOut={() => {}}
            {...o.page}
          />
        </SettingsProvider>
      </NetworkStoreContext>,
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
const toolsSwitch = () =>
  document.body.querySelector<HTMLButtonElement>('.settings-tools [role="switch"]');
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

describe('Settings → Agents and Permissions', () => {
  it('disables server-owned controls and explains the disconnect', async () => {
    await mount({ tab: 'permissions', serverConnected: false });
    expect(toolsSwitch()?.disabled).toBe(true);
    expect(document.body.textContent).toContain('Connect to Conduit to change these settings.');
  });
  it('lists the pages under You, This app and the machine', async () => {
    await mount();
    expect(navLabels()).toEqual([
      'General',
      'Appearance',
      'Shortcuts',
      'Library',
      'About',
      'Machine',
      'Agents',
      'Permissions',
    ]);
  });

  it('turns the tools off only at the second press, and on at the first', async () => {
    await mount({ tab: 'permissions' });
    await act(async () => toolsSwitch()?.click());
    expect(toolsSwitch()?.getAttribute('aria-checked')).toBe('true');
    const confirm = [...document.body.querySelectorAll('button')].find(
      (button) => button.textContent === 'Turn off?',
    );
    await act(async () => confirm?.click());
    expect(toolsSwitch()?.getAttribute('aria-checked')).toBe('false');
    await act(async () => toolsSwitch()?.click());
    expect(toolsSwitch()?.getAttribute('aria-checked')).toBe('true');
  });

  it('opens Permissions on Roles, or on the tab it was asked for', async () => {
    await mount({ tab: 'permissions' });
    expect(selectedMcpTab()).toBe('Roles');
    expect(document.body.textContent).toContain('roles panel');
    await act(async () => root?.unmount());
    root = null;
    await mount({ tab: 'permissions', page: { initialPermissionsTab: 'grants' } });
    expect(selectedMcpTab()).toBe('Grants');
  });

  it('changing navSeq re-applies the target without remounting', async () => {
    const permissions = { tab: 'permissions' } as const;
    await mount({ ...permissions, page: { navSeq: 1 } });
    const page = document.body.querySelector('.settings-page');
    expect(selectedMcpTab()).toBe('Roles');
    await render({ ...permissions, page: { navSeq: 1, initialPermissionsTab: 'grants' } });
    expect(selectedMcpTab()).toBe('Roles');
    await render({ ...permissions, page: { navSeq: 2, initialPermissionsTab: 'grants' } });
    expect(selectedMcpTab()).toBe('Grants');
    await render({ ...permissions, page: { navSeq: 3, initialPermissionsTab: 'roles' } });
    await act(async () => document.body.querySelector<HTMLElement>('.roles-counter')?.click());
    expect(document.body.querySelector('.roles-counter')?.textContent).toBe('count 1');
    await render({ ...permissions, page: { navSeq: 4, initialPermissionsTab: 'roles' } });
    expect(document.body.querySelector('.roles-counter')?.textContent).toBe('count 1');
    await render({ tab: 'general', page: { navSeq: 5 } });
    expect(document.body.querySelector('.settings__navitem--active')?.textContent).toBe('General');
    expect(document.body.querySelector('.settings-page')).toBe(page);
  });

  describe('agent deep link', () => {
    const agentsPage = { initialPermissionsTab: 'agents', initialAgentKey: 'cli:claude' } as const;
    const permissions = { tab: 'permissions', page: agentsPage } as const;
    const drawerTitle = () =>
      document.body.querySelector('aside .permissions-drawer__title')?.textContent ?? null;
    const nav = (label: string) =>
      [...document.body.querySelectorAll<HTMLButtonElement>('.settings__navitem')].find(
        (b) => b.textContent === label,
      );

    it('leaving the Agents tab and returning does not reopen the old agent', async () => {
      await mount(permissions);
      expect(drawerTitle()).toBe('claude sessions');
      await act(async () => nav('General')?.click());
      await act(async () => nav('Permissions')?.click());
      expect(selectedMcpTab()).toBe('Agents');
      expect(drawerTitle()).toBeNull();
    });

    it('bumping navSeq with the same agent key reopens it', async () => {
      await mount({ ...permissions, page: { ...agentsPage, navSeq: 1 } });
      await act(async () =>
        document.body.querySelector<HTMLElement>('[aria-label="Close"]')?.click(),
      );
      expect(drawerTitle()).toBeNull();
      await render({ ...permissions, page: { ...agentsPage, navSeq: 2 } });
      expect(drawerTitle()).toBe('claude sessions');
    });
  });

  it('Esc steps back through a registered handler before closing', async () => {
    const onClose = vi.fn();
    await mount({ tab: 'permissions', page: { onClose } });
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

  it('four rows in fixed order Claude Code, Codex, Cursor, OpenCode', async () => {
    await mount();
    const names = [...document.body.querySelectorAll('.agent-setup-expander')].map(
      (n) => n.textContent,
    );
    expect(names).toEqual(['Claude Code', 'Codex', 'Cursor', 'OpenCode']);
    expect(bridge.agentSetupStatus).toHaveBeenCalled();
  });

  it.each([null, 'studio'])(
    'reviews the project and permission files before setup on %s',
    async (machine) => {
      const [mine] = demoDirectory.machines;
      const request = { action: 'install', cli: 'claude', path: '/work/app' } as const;
      const file = '/work/app/.mcp.json';
      const permission = { path: '/home/me/.claude/settings.json' };
      bridge.config.mockImplementation(async (op) => {
        if (op.op === 'settings.get')
          return { ok: true, result: { op: 'settings', rev: '1', values: DEFAULT_SETTINGS } };
        if (op.op === 'projectSetup.get')
          return {
            ok: true,
            result: {
              op: 'projectSetup',
              rev: '1',
              projects: [
                {
                  path: request.path,
                  clis: [
                    {
                      cli: 'claude',
                      found: true,
                      project: { entries: [], installable: true, installPath: file },
                    },
                  ],
                },
              ],
            },
          };
        if (op.op === 'projectSetup.plan')
          return {
            ok: true,
            result: { op: 'projectSetupPlan', plan: { id: 'one', request, file, permission } },
          };
        if (op.op === 'projectSetup.apply')
          return { ok: true, result: { op: 'projectSetupApplied', result: { ok: true } } };
        return { ok: false, error: 'unavailable', message: 'Unavailable' };
      });
      await mount(
        machine
          ? {
              page: { initialMachineId: machine },
              directory: {
                ...demoDirectory,
                machines: [{ ...mine, id: machine, name: 'Studio', online: true }],
              } as typeof demoDirectory,
            }
          : {},
      );
      const click = async (selector: string) =>
        act(async () => document.body.querySelector<HTMLButtonElement>(selector)?.click());
      const button = `button[aria-label="${S.installProjectAria('claude')}"]`;
      await click(button);
      expect(bridge.config).toHaveBeenCalledWith({ op: 'projectSetup.plan', request });
      const dialog = document.querySelector('[role="alertdialog"]');
      // Each file by name; the whole path only on hover.
      const named = [...(dialog?.querySelectorAll('.named-path') ?? [])];
      expect(named.map((row) => row.getAttribute('title'))).toEqual([file, permission.path]);
      expect(named[0]?.firstChild?.textContent).toBe(file.split(/[\\/]/).pop());
      await click('[role="alertdialog"] button');
      expect(bridge.config).not.toHaveBeenCalledWith({ op: 'projectSetup.apply', planId: 'one' });
      await click(button);
      await click('[role="alertdialog"] button:last-child');
      expect(bridge.config).toHaveBeenCalledWith({ op: 'projectSetup.apply', planId: 'one' });
      expect(bridge.mcpInstallAct).not.toHaveBeenCalled();
    },
  );

  it('master off: rows usable, hint shown', async () => {
    seed.settings = { ...DEFAULT_SETTINGS, conduitMcp: false };
    await mount();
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
    await act(async () => nav('Agents')?.click());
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

  it('reviews user setup separately', async () => {
    bridge.agentSetupPlan.mockResolvedValue({
      id: 'review-id',
      home: { path: '/h', prefix: '~' },
      permissions: [],
      entries: [{ cli: 'claude', item: 'mcp', action: 'add', path: '/h/claude' }],
    });
    await mount();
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
  });

  it('blocks a mixed plan from an older Engine before any hidden skill write', async () => {
    bridge.agentSetupStatus.mockResolvedValue({
      ...setupStatus(),
      attention: [{ cli: 'claude', item: 'skill', state: 'missing' }],
    });
    bridge.agentSetupPlan.mockResolvedValue({
      id: 'older-engine',
      home: { path: '/h', prefix: '~' },
      permissions: [],
      entries: [
        { cli: 'claude', item: 'mcp', action: 'add', path: '/h/claude' },
        { cli: 'claude', item: 'skill', action: 'remove', path: '/h/legacy' },
      ],
    });
    await mount();
    expect(document.body.querySelector('.agent-setup-dot')).toBeNull();
    const install = document.body.querySelector<HTMLButtonElement>(
      `button[aria-label="${A.actionFor(A.setup, 'Claude Code')}"]`,
    );
    await act(async () => install?.click());
    const dialog = document.body.querySelector('[role="dialog"]');
    expect(dialog?.textContent).toContain(A.incompatible);
    expect(Array.from(dialog?.querySelectorAll('button') ?? [], (el) => el.textContent)).toEqual([
      A.close,
    ]);
    expect(bridge.agentSetupApply).not.toHaveBeenCalled();
  });

  it('clears the MCP attention dot when setup is current on recheck', async () => {
    bridge.agentSetupStatus.mockResolvedValue({
      ...setupStatus(),
      attention: [{ cli: 'codex', item: 'hook', state: 'missing' }],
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
    expect(toolsSwitch()).toBeNull();
  });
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
    root?.render(
      <RemoteAgentSetup machineId="remote" config={config} connected spendFocus={() => {}} />,
    ),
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

it('reads the setup of another machine again when it changed there, and only then', async () => {
  const config = vi.fn<SettingsTarget['config']>(async () => ({
    ok: true,
    result: { op: 'setup', rev: '1', status: setupStatus() },
  }));
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () =>
    root?.render(
      <RemoteAgentSetup machineId="remote" config={config} connected spendFocus={() => {}} />,
    ),
  );
  const changed = (revs: object, from: string | null) =>
    act(async () => {
      for (const listener of heard) listener({ type: 'config:changed', revs }, from);
    });
  await changed({ setup: '2' }, 'other');
  await changed({ setup: '2' }, null);
  await changed({ settings: '2' }, 'remote');
  expect(config).toHaveBeenCalledTimes(1);
  await changed({ setup: '2' }, 'remote');
  expect(config).toHaveBeenCalledTimes(2);
});

it('puts the keyboard on the program that another machine’s Settings was opened for', async () => {
  const [mine] = demoDirectory.machines;
  bridge.config.mockImplementation(async (op) =>
    op.op === 'setup.get'
      ? { ok: true, result: { op: 'setup', rev: '1', status: setupStatus() } }
      : op.op === 'settings.get'
        ? { ok: true, result: { op: 'settings', rev: '1', values: DEFAULT_SETTINGS } }
        : { ok: false, error: 'unavailable', message: 'Not here' },
  );
  await mount({
    initialCli: 'codex',
    page: { initialMachineId: 'studio' },
    directory: {
      ...demoDirectory,
      machines: [{ ...mine, id: 'studio', name: 'Studio', online: true }],
    } as typeof demoDirectory,
  });
  expect(document.activeElement?.closest('[data-cli]')?.getAttribute('data-cli')).toBe('codex');
});

it('changes a role on the selected machine’s Agents page, and shows the last read rules offline', async () => {
  const [mine] = demoDirectory.machines;
  const directory = (online: boolean) =>
    ({
      ...demoDirectory,
      machines: [{ ...mine, id: 'studio', name: 'Studio', online }],
    }) as typeof demoDirectory;
  const page = {
    initialMachineId: 'studio',
    initialTab: 'permissions',
    initialPermissionsTab: 'agents',
  } as const;
  const assigned = (profileId: 'observer' | 'worker') => ({
    point: { kind: 'default' as const },
    assignment: { profileId, exceptions: [], onScreenOnly: false },
  });
  const rules = (rev: string, profileId: 'observer' | 'worker'): ConfigReply => ({
    ok: true,
    result: {
      op: 'policy',
      rev,
      policy: { ...policyFixture(), assignments: [assigned(profileId)] },
    },
  });
  bridge.config.mockImplementation(async (op) => {
    if (op.op === 'settings.get')
      return { ok: true, result: { op: 'settings', rev: '1', values: DEFAULT_SETTINGS } };
    if (op.op === 'policy.get') return rules('one', 'observer');
    if (op.op === 'policy.set') return rules('two', 'worker');
    if (op.op === 'sessionRules.get')
      return {
        ok: true,
        result: { op: 'sessionRules', rev: 's', rows: [], spaces: [], controllers: [] },
      };
    return { ok: false, error: 'unavailable', message: 'Not in this test' };
  });
  const saves = () =>
    bridge.config.mock.calls.flatMap(([op]) => (op.op === 'policy.set' ? [op] : []));
  await mount({ directory: directory(true), page });
  expect(host.querySelector('h1')?.textContent).toBe('Permissions on Studio');
  const role = host.querySelector<HTMLButtonElement>('.permissions-agents-list__new button');
  if (!role) throw new Error('Missing default-role field');
  expect(role.textContent).toBe('Observer');
  expect(role.getAttribute('aria-label')).toBe('New agents start with');
  expect(role.disabled).toBe(false);
  role.focus();
  await act(async () => role.click());
  await act(async () =>
    [...document.querySelectorAll<HTMLElement>('.ctxmenu__item')]
      .find((item) => item.textContent === 'Worker')
      ?.click(),
  );
  expect(role.textContent).toBe('Worker');
  expect(saves()).toEqual([]);
  const asked = () => document.querySelector('[role="alertdialog"]')?.textContent ?? '';
  const press = (label: string) =>
    act(async () =>
      [...document.querySelectorAll('button')]
        .findLast((item) => item.textContent === label)
        ?.click(),
    );
  for (const leave of ['Grants', 'General', 'Back to Conduit']) {
    await press(leave);
    expect(asked(), leave).toContain('Discard unsaved changes?');
    await press('Cancel');
  }
  expect(host.querySelector('h1')?.textContent).toBe('Permissions on Studio');
  expect(role.textContent).toBe('Worker');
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
  await act(async () => role.click());
  await act(async () =>
    [...document.querySelectorAll<HTMLElement>('.ctxmenu__item')]
      .find((item) => item.textContent === 'Worker')
      ?.click(),
  );
  await act(async () => button('Review changes')?.click());
  await act(async () => button('Confirm and save')?.click());
  expect(saves()).toEqual([
    {
      op: 'policy.set',
      baseRev: 'one',
      edit: { kind: 'assignment', ...assigned('worker') },
      confirmed: [],
    },
  ]);
  expect(role.textContent).toBe('Worker');
  expect(role.disabled).toBe(false);

  await render({ directory: directory(false), page });
  expect(role.textContent).toBe('Worker');
  expect(role.disabled).toBe(true);
});

it('reviews and saves a controller assignment with the selected machine’s portable token', async () => {
  const portable = { ...policyFixture(), editToken: 'portable-v1' };
  const combined = { ...portable, editToken: JSON.stringify(['portable-v1', 'rules-v2']) };
  const point = { kind: 'peer', machineId: 'controller' } as const;
  const assignment = { profileId: 'observer', exceptions: [], onScreenOnly: false };
  const reviewLocalPolicy = vi.fn().mockResolvedValue({ ok: true });
  const saveAssignment = vi.fn().mockResolvedValue({ ok: true });
  const mcp = {
    portableToken: portable.editToken,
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
  const role = host.querySelector<HTMLButtonElement>('button[aria-label="Role for This computer"]');
  if (!role) throw new Error('Missing controller role');
  await act(async () => role.click());
  await act(async () =>
    [...document.querySelectorAll<HTMLElement>('.ctxmenu__item')]
      .find((item) => item.textContent === 'Observer')
      ?.click(),
  );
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

describe('a session on another machine', () => {
  const near: Session = {
    id: 's1',
    name: 'near',
    agentId: 'cli:claude',
    home: '/p',
    roots: [],
    status: 'running',
    createdAt: 1,
    lastActiveAt: 1,
  };
  const on = (machine: string) => ({ ...near, id: qualify(machine, 's1'), name: 'far' });
  const row: ActivityEntry = {
    v: 1,
    id: 'a1',
    at: '2026-12-01T10:00:00.000Z',
    lane: 'conduit',
    principal: { sessionId: 's1', machineId: null, handle: null },
    cli: 'claude',
    action: 'open_file',
    target: '/p/a.ts',
    summary: null,
    decision: 'deny',
    decidedBy: 'role',
    outcome: 'ok',
    durationMs: null,
    requestId: null,
    count: null,
    trace: {
      v: 1,
      decidedAt: '2026-12-01T09:59:59.000Z',
      facts: {
        v: 1,
        principal: {
          kind: 'session',
          sessionId: 's1',
          launchedCli: null,
          generation: 1,
          projectId: null,
        },
        tool: 'open_file',
        targets: [{ sessionId: null, path: '/p/a.ts', folder: '/p', projectId: null }],
        masterOn: true,
        toYou: false,
        forceAsk: false,
      },
      decision: 'deny',
      reason: { by: 'deny', point: { kind: 'default' } },
      rule: { when: null, reach: null, move: null },
      forcedAsk: false,
      assignment: null,
      runtime: { outcome: 'not-reached', code: null },
      stages: ['floors', 'explicit-deny'],
      withoutWinner: null,
    },
  };
  const asked = () =>
    bridge.config.mock.calls.flatMap(([op]) => (op.op === 'activity.get' ? [op.query] : []));
  const press = (label: string) =>
    act(async () =>
      [...host.querySelectorAll('button')].find((item) => item.textContent === label)?.click(),
    );
  beforeEach(() => {
    bridge.config.mockImplementation(async (op) => {
      switch (op.op) {
        case 'settings.get':
          return { ok: true, result: { op: 'settings', rev: '1', values: DEFAULT_SETTINGS } };
        case 'policy.get':
          return { ok: true, result: { op: 'policy', rev: 'p', policy: policyFixture() } };
        case 'sessionRules.get':
          return {
            ok: true,
            result: {
              op: 'sessionRules',
              rev: 's',
              rows: [
                {
                  sessionId: 's1',
                  assignment: null,
                  inheritedPoint: { kind: 'default' },
                  inheritedProfileId: 'worker',
                },
              ],
              spaces: [],
              controllers: [],
            },
          };
        case 'activity.get':
          return {
            ok: true,
            result: {
              op: 'activity',
              page: { rows: [row], next: null, writable: true, error: null },
            },
          };
        default:
          return { ok: false, error: 'unavailable', message: 'Not in this test' };
      }
    });
  });

  it('has its Activity on its own machine, and an exception from it goes back there', async () => {
    const { workstation } = MACHINES;
    const add = vi.fn();
    const far = on(workstation);
    await mount({
      directory: demoDirectory,
      tab: 'permissions',
      page: {
        initialMachineId: workstation,
        initialPermissionsTab: 'activity',
        permissionSessions: [near, far],
        activityScope: { sessionId: far.id, item: { id: 'a1', at: row.at } },
        onAddActivityException: add,
      },
    });
    expect(asked()).toEqual([{ sessionId: 's1', limit: 50 }]);
    expect(host.querySelector('table')?.textContent).toContain('far');
    expect(host.querySelector('.permissions-activity__why')).not.toBeNull();
    await press('Add exception');
    expect(add).toHaveBeenCalledWith(
      { row, tool: 'open_file', scope: { kind: 'path', path: '/p/a.ts' } },
      workstation,
    );
  });

  it('takes an exception once the rules of its machine are here, and leads on under its own id', async () => {
    const far = on(MACHINES.mac);
    const spent = vi.fn();
    const activity = vi.fn();
    const answer = bridge.config.getMockImplementation();
    const late = Promise.withResolvers<void>();
    bridge.config.mockImplementation(async (op) => {
      if (op.op === 'sessionRules.get') await late.promise;
      return answer?.(op) as Promise<ConfigReply>;
    });
    await mount({
      directory: demoDirectory,
      tab: 'permissions',
      page: {
        initialMachineId: MACHINES.mac,
        initialPermissionsTab: 'agents',
        permissionSessions: [near, far],
        onOpenSessionActivity: activity,
        onActivityExceptionSeedConsumed: spent,
        activityExceptionSeed: {
          sessionId: far.id,
          tool: 'open_file',
          scope: { kind: 'path', path: '/p/a.ts' },
        },
      },
    });
    expect(host.querySelector('h1')?.textContent).toBe('Permissions on Mac');
    expect(spent).not.toHaveBeenCalled();
    await act(async () => late.resolve());
    expect(host.textContent).not.toContain('cannot seed');
    expect(host.textContent).toContain('/p/a.ts');
    expect(spent).toHaveBeenCalledOnce();
    await press('Cancel');
    await press('View Activity');
    expect(activity.mock.calls[0]?.[0]).toBe(far.id);
  });

  it('leaves the filter of this computer’s Activity out of another machine’s', async () => {
    await mount({
      directory: demoDirectory,
      tab: 'permissions',
      page: {
        initialMachineId: MACHINES.workstation,
        initialPermissionsTab: 'activity',
        activityScope: { machineId: 'linked' },
      },
    });
    expect(asked()).toEqual([{ limit: 50 }]);
  });
});

it('takes nothing of a session on another machine into this computer’s own page', async () => {
  const far = qualify(MACHINES.workstation, 's1');
  await mount({
    directory: demoDirectory,
    tab: 'permissions',
    page: { initialPermissionsTab: 'activity', activityScope: { sessionId: far } },
  });
  const session = host.querySelector<HTMLInputElement>('input[aria-label="Session"]');
  expect(session?.value).toBe('');
});

it('offers browser preferences alone when no machine of the person is online', async () => {
  const { installBrowserShell } = await import('../bridge');
  const dispose = installBrowserShell('1');
  try {
    const [mine] = demoDirectory.machines;
    await mount({
      tab: 'general',
      directory: {
        ...demoDirectory,
        machines: [{ ...mine, id: 'studio', name: 'Studio', online: false }],
      } as typeof demoDirectory,
    });
    expect(document.querySelector('[aria-label="Settings machine"]')?.textContent).toBe(
      'Pick a machine',
    );
    expect(navLabels()).not.toContain('Links');
    expect(navLabels()).not.toContain('Permissions');
    for (const title of [
      'Default terminal',
      'Restore sessions on launch',
      'Relaunch unfinished sessions on startup',
      'Track live working directory',
      'Resume automatically after a usage limit',
    ])
      expect(document.body.textContent).not.toContain(title);
    expect(document.body.textContent).toContain('Changes view');
    expect(bridge.agentSetupStatus).not.toHaveBeenCalled();
  } finally {
    dispose();
  }
});
