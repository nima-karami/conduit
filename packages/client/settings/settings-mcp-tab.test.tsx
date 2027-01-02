// @vitest-environment jsdom

import '../components/loading-dom.testing';
import type { Directory } from '@conduit/protocol/network/directory';
import { act, type ComponentProps } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ActivityEntry } from '../../workspace/conduit-mcp/activity-log';
import type { AgentCli, McpInstallStatus } from '../../workspace/conduit-mcp/install-types';
import { BUILT_IN_PROFILES } from '../../workspace/conduit-mcp/policy-profiles';
import type { PolicyUiState } from '../../workspace/conduit-mcp/policy-types';
import type { SetupPlan, SetupStatus } from '../../workspace/conduit-mcp/setup-types';
import type { ConfigReply } from '../../workspace/contracts/machine-config';
import { qualify } from '../../workspace/contracts/machine-id';
import type { HostToWebview } from '../../workspace/protocol';
import { type AppSettings, DEFAULT_SETTINGS } from '../../workspace/settings';
import type { Session } from '../../workspace/types';
import { RemoteAgentSetup } from '../agent-setup/agent-setup-group';
import { AGENT_SETUP_STR as A } from '../agent-setup/agent-setup-strings';
import { pickOption, selectField } from '../components/select-field.testing';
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
    project: project ? { entries: [] } : null,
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
  agentSetupStatus: vi.fn<() => Promise<SetupStatus>>(),
  agentSetupPlan: vi.fn<() => Promise<SetupPlan>>(),
  agentSetupApply: vi.fn(),
  config: vi.fn<SettingsTarget['config']>(),
}));
type Heard = (event: HostToWebview, from: string | null) => void;
const heard = vi.hoisted(() => new Set<Heard>());
const seed = vi.hoisted(() => ({
  settings: undefined as AppSettings | undefined,
  policy: undefined as PolicyUiState | undefined,
}));
const policyFixture = (): PolicyUiState => ({
  editToken: 'v1',
  batchEdits: true,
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
    state: {
      requests: { open: [] },
      sessions: {},
      native: {},
      policy: seed.policy ?? policyFixture(),
    },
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
  seed.policy = undefined;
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

const toolsSwitch = () =>
  document.body.querySelector<HTMLButtonElement>('.settings-tools [role="switch"]');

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
    expect(toolsSwitch()?.getAttribute('aria-label')).toBe('Turn off Conduit tools for agents?');
    const confirm = document.querySelector<HTMLButtonElement>('.permission-tools-armed');
    expect(confirm?.textContent).toBe('Turn off?');
    await act(async () => confirm?.click());
    expect(toolsSwitch()?.getAttribute('aria-checked')).toBe('false');
    await act(async () => toolsSwitch()?.click());
    expect(toolsSwitch()?.getAttribute('aria-checked')).toBe('true');
  });

  it('opens Permissions on Roles, or on the tab it was asked for', async () => {
    await mount({ tab: 'permissions' });
    expect(selectedMcpTab()).toBe('Roles');
    expect(document.body.querySelector('.permissions-role-list__row')).not.toBeNull();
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
    await act(async () =>
      document.body.querySelector<HTMLElement>('.permissions-role-list__row')?.click(),
    );
    expect(document.body.querySelector('.permission-role-page')).not.toBeNull();
    await render({ ...permissions, page: { navSeq: 4, initialPermissionsTab: 'roles' } });
    expect(document.body.querySelector('.permission-role-page')).not.toBeNull();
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
    await act(async () =>
      document.body.querySelector<HTMLElement>('.permissions-role-list__row')?.click(),
    );
    expect(document.body.querySelector('.permission-role-page')).not.toBeNull();
    await esc();
    expect(document.body.querySelector('.permission-role-page')).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
    await esc();
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('four rows in fixed order Claude Code, Codex, Cursor, OpenCode', async () => {
    await mount();
    const names = [...document.body.querySelectorAll('[data-cli] .item-row__what')].map(
      (n) => n.textContent,
    );
    expect(names).toEqual(['Claude Code', 'Codex', 'OpenCode', 'Cursor']);
    expect(bridge.agentSetupStatus).toHaveBeenCalled();
  });

  it.each([null, 'studio'])(
    'reviews the project file before removing its entry on %s',
    async (machine) => {
      const [mine] = demoDirectory.machines;
      const request = {
        action: 'remove',
        cli: 'claude',
        path: '/work/app',
        entryScope: 'project',
      } as const;
      const file = '/work/app/.mcp.json';
      let projectReads = 0;
      bridge.config.mockImplementation(async (op) => {
        if (op.op === 'settings.get')
          return { ok: true, result: { op: 'settings', rev: '1', values: DEFAULT_SETTINGS } };
        if (op.op === 'projectSetup.get') {
          projectReads += 1;
          if (machine && projectReads === 1)
            return { ok: false, error: 'peer_unreachable', message: 'The machine is offline' };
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
                      project: {
                        entries: [{ scope: 'project', state: 'ours', path: file }],
                      },
                    },
                  ],
                },
              ],
            },
          };
        }
        if (op.op === 'projectSetup.plan')
          return {
            ok: true,
            result: { op: 'projectSetupPlan', plan: { id: 'one', request, file } },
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
      const button = `button[aria-label="${S.removeAria('claude', 'project')} from ${request.path}"]`;
      if (machine) {
        expect(document.body.querySelector(button)).toBeNull();
        await act(async () => vi.advanceTimersByTimeAsync(1000));
        expect(projectReads).toBe(2);
      }
      await click(button);
      expect(bridge.config).toHaveBeenCalledWith({ op: 'projectSetup.plan', request });
      const dialog = document.querySelector('[role="alertdialog"]');
      // Each file by name; the whole path only on hover.
      const named = [...(dialog?.querySelectorAll('.named-path') ?? [])];
      expect(named.map((row) => row.getAttribute('title'))).toEqual([file]);
      expect(named[0]?.firstChild?.textContent).toBe(file.split(/[\\/]/).pop());
      await click('[role="alertdialog"] button');
      expect(bridge.config).not.toHaveBeenCalledWith({ op: 'projectSetup.apply', planId: 'one' });
      await click(button);
      await click('[role="alertdialog"] button:last-child');
      expect(bridge.config).toHaveBeenCalledWith({ op: 'projectSetup.apply', planId: 'one' });
    },
  );

  it('initialCli opens the program’s details', async () => {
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

  it('shows problems and check marks for healthy details in the program panel', async () => {
    const initial = setupStatus();
    const codex = initial.clis.find((row) => row.cli === 'codex');
    if (!codex) throw new Error('Missing Codex');
    codex.items.mcp.state = 'unreadable';
    codex.items.hook.state = 'current';
    bridge.agentSetupStatus.mockResolvedValue(initial);
    await mount();
    expect(document.body.textContent).not.toContain(A.state.unreadable);
    const row = document.querySelector<HTMLButtonElement>('[data-cli="codex"] .item-row__what');
    await act(async () => row?.click());
    const panel = document.querySelector('.agent-setup-details');
    expect(panel?.textContent).toContain(A.labels.mcp);
    expect(panel?.textContent).toContain(A.state.unreadable);
    const hook = panel?.querySelector(`[data-setting="${A.labels.hook}"]`);
    expect(hook?.querySelector(`[role="img"][aria-label="${A.state.current}"]`)).toBeTruthy();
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
      '',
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
  expect(document.activeElement?.matches('.agent-setup-details h3')).toBe(true);
  expect(document.activeElement?.textContent).toBe('Codex');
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
  let saved = false;
  bridge.config.mockImplementation(async (op) => {
    if (op.op === 'settings.get')
      return { ok: true, result: { op: 'settings', rev: '1', values: DEFAULT_SETTINGS } };
    if (op.op === 'policy.get') return saved ? rules('two', 'worker') : rules('one', 'observer');
    if (op.op === 'policy.batch.review')
      return {
        ok: true,
        result: {
          op: 'policyBatchReview',
          requestId: op.requestId,
          editToken: 's',
          digest: 'reviewed',
          before: { profiles: [], assignments: [assigned('observer')] },
          after: { profiles: [], assignments: [assigned('worker')] },
          consequences: [],
          accessLosses: [],
          nativeChanges: [],
          comparison: { ok: false, error: 'unavailable' },
        },
      };
    if (op.op === 'policy.batch.save') {
      saved = true;
      return rules('two', 'worker');
    }
    if (op.op === 'sessionRules.get')
      return {
        ok: true,
        result: { op: 'sessionRules', rev: 's', rows: [], spaces: [], controllers: [] },
      };
    return { ok: false, error: 'unavailable', message: 'Not in this test' };
  });
  const saves = () =>
    bridge.config.mock.calls.flatMap(([op]) => (op.op === 'policy.batch.save' ? [op] : []));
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
  await press('Grants');
  expect(asked()).toBe('');
  expect(host.querySelector('.permission-stage-bar')?.textContent).toContain('1 change');
  await press('Agents');
  for (const leave of ['General', 'Back to Conduit']) {
    await press(leave);
    expect(asked(), leave).toContain('Discard unsaved changes?');
    await press('Cancel');
  }
  expect(host.querySelector('h1')?.textContent).toBe('Permissions on Studio');
  const currentRole = () =>
    host.querySelector<HTMLButtonElement>('.permissions-agents-list__new button');
  expect(currentRole()?.textContent).toBe('Worker');
  await press('Review');
  const review = document.querySelector('[role="dialog"]');
  expect(review?.textContent).toContain('Observer → Worker');
  expect(saves()).toHaveLength(0);
  await press('Apply');
  expect(saves()).toEqual([
    {
      op: 'policy.batch.save',
      requestId: expect.any(String),
      edits: [{ kind: 'assignment', ...assigned('worker') }],
      editToken: 's',
      digest: 'reviewed',
      confirmed: [],
    },
  ]);
  expect(currentRole()?.textContent).toBe('Worker');
  expect(currentRole()?.disabled).toBe(false);

  await render({ directory: directory(false), page });
  expect(currentRole()?.textContent).toBe('Worker');
  expect(currentRole()?.disabled).toBe(true);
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

  it.each(['Grants', 'General'])(
    'asks before leaving an assignment draft for %s',
    async (target) => {
      const far = on(MACHINES.workstation);
      await mount({
        directory: demoDirectory,
        tab: 'permissions',
        page: {
          initialMachineId: MACHINES.workstation,
          initialPermissionsTab: 'agents',
          permissionSessions: [far],
          activityExceptionSeed: {
            sessionId: far.id,
            tool: 'open_file',
            scope: { kind: 'path', path: '/p/a.ts' },
          },
        },
      });
      expect(host.querySelector('aside')?.textContent).toContain('Edit assignment');
      await press(target);
      const dialog = document.querySelector('[role="alertdialog"]');
      expect(dialog?.textContent).toContain('Discard unsaved changes?');
      await act(async () =>
        dialog?.querySelector<HTMLButtonElement>('button[data-modal-default]')?.click(),
      );
      expect(document.querySelector('[role="alertdialog"]')).toBeNull();
      expect(host.querySelector('aside')?.textContent).toContain('Edit assignment');
      await press(target);
      const discard = [
        ...document.querySelectorAll<HTMLButtonElement>('[role="alertdialog"] button'),
      ].find((item) => item.textContent === 'Discard changes');
      expect(discard).toBeDefined();
      await act(async () => discard?.click());
      expect(host.querySelector('aside')?.textContent ?? '').not.toContain('Edit assignment');
    },
  );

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
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Filters"]')?.click());
  const session = document.querySelector<HTMLButtonElement>('button[aria-label="Agent"]');
  expect(session?.textContent).toBe('All agents');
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
      'New agents use',
      'Sessions come back',
      'Relaunch unfinished agents',
      'Files follow the terminal’s folder',
      'After a usage limit',
    ])
      expect(document.body.textContent).not.toContain(title);
    expect(document.body.textContent).toContain('Auto save');
    expect(document.body.textContent).not.toContain('Changes view');
    expect(bridge.agentSetupStatus).not.toHaveBeenCalled();
  } finally {
    dispose();
  }
});

it.each([
  { error: 'not_found', editToken: 'v1' },
  { error: 'invalid_value', editToken: 'v2' },
] as const)(
  'refreshes the policy after $error and reviews the surviving change',
  async ({ error, editToken }) => {
    const custom = {
      ...BUILT_IN_PROFILES[0],
      id: 'p-review',
      name: 'Reviewer',
      builtIn: false,
    } as const;
    const session: Session = {
      id: 's1',
      name: 'First',
      agentId: 'cli:claude',
      home: '/p',
      roots: [],
      status: 'running',
      createdAt: 1,
      lastActiveAt: 1,
    };
    const current = { ...policyFixture(), editToken };
    seed.policy = {
      ...policyFixture(),
      profiles: [...BUILT_IN_PROFILES, custom],
      sessions: {
        s1: {
          profileId: 'worker',
          sourcePoint: { kind: 'default' },
          inheritedPoint: { kind: 'default' },
          inheritedProfileId: 'worker',
          launchedCli: 'claude',
          profileName: 'Worker',
          exceptions: 0,
          source: 'default',
          label: null,
        },
      },
    };
    const liveSession = { ...session, id: 's2', name: 'Second' };
    const page = {
      initialPermissionsTab: error === 'invalid_value' ? ('roles' as const) : ('agents' as const),
      permissionSessions: [session, liveSession],
    };
    let reviews = 0;
    bridge.config.mockImplementation(async (op) => {
      if (op.op === 'policy.get')
        return { ok: true, result: { op: 'policy', rev: editToken, policy: current } };
      if (op.op === 'sessionRules.get')
        return {
          ok: true,
          result: { op: 'sessionRules', rev: 'v2', rows: [], spaces: [], controllers: [] },
        };
      if (op.op !== 'policy.batch.review') throw new Error(`Unexpected ${op.op}`);
      if (reviews++ === 0) return { ok: false, error, message: 'Outdated change' };
      return {
        ok: true,
        result: {
          op: 'policyBatchReview',
          requestId: op.requestId,
          editToken,
          digest: 'reviewed',
          before: current,
          after: current,
          nativeChanges: [],
          consequences: [],
          accessLosses: [],
          comparison: { ok: false, error: 'unavailable' },
        },
      };
    });
    const clickText = async (text: string, selector = 'button') => {
      const control = [...document.querySelectorAll<HTMLElement>(selector)].find(
        (item) => item.textContent?.trim() === text,
      );
      expect(control, text).toBeDefined();
      await act(async () => control?.click());
    };
    const pick = async (label: string, value: string) => {
      const control = host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
      expect(control, label).toBeDefined();
      await act(async () => control?.click());
      await clickText(value, '[role="menuitem"]');
    };
    const pendingReview = () => clickText('Review', '.permission-stage-bar button');

    await mount({ tab: 'permissions', page });
    if (error === 'invalid_value') {
      const row = [...host.querySelectorAll<HTMLElement>('tbody tr')].find((item) =>
        item.textContent?.startsWith('Reviewer'),
      );
      expect(row).toBeDefined();
      await act(async () => row?.click());
      await clickText('Delete');
      await clickText('Review', '[role="dialog"] button');
      await clickText('Agents', '[role="tab"]');
    } else {
      await pick('Role for First', 'Lead');
    }
    await pick('New agents start with', 'Observer');
    expect(host.querySelector('.permission-stage-bar')?.textContent).toContain('2 changes');
    await pendingReview();
    expect(bridge.config).toHaveBeenCalledWith({ op: 'policy.get' });
    expect(host.querySelector('.permission-stage-bar')?.textContent).toContain('1 change');
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('no longer applies');
    if (error === 'not_found') {
      expect(host.querySelector('[aria-label="Role for First"]')).toBeNull();
      const endedSession = seed.policy.sessions.s1;
      seed.policy = { ...current, sessions: { s2: endedSession } };
      await render({ tab: 'permissions', page });
      expect(selectField(host, 'Role for Second').textContent).toBe('Observer');
    }
    await pendingReview();
    expect(
      bridge.config.mock.calls.filter(([op]) => op.op === 'policy.batch.review').at(-1)?.[0],
    ).toMatchObject({
      edits: [
        { kind: 'assignment', point: { kind: 'default' }, assignment: { profileId: 'observer' } },
      ],
    });
    expect(document.querySelector('[role="dialog"]')).not.toBeNull();
  },
);

it.each([false, true])(
  'reviews the final Claude default when saving or resetting an agent rule (reset: %s)',
  async (reset) => {
    const session: Session = {
      id: 's1',
      name: 'First',
      agentId: 'cli:claude',
      home: '/p',
      roots: [],
      status: 'running',
      createdAt: 1,
      lastActiveAt: 1,
    };
    const point = { kind: 'session', sessionId: 's1' } as const;
    const policy: PolicyUiState = {
      ...policyFixture(),
      assignments: reset
        ? [{ point, assignment: { profileId: 'worker', exceptions: [], onScreenOnly: false } }]
        : [],
      sessions: {
        s1: {
          profileId: 'worker',
          sourcePoint: reset ? point : { kind: 'default' },
          inheritedPoint: { kind: 'default' },
          inheritedProfileId: 'worker',
          launchedCli: 'claude',
          profileName: 'Worker',
          exceptions: 0,
          source: reset ? 'session' : 'default',
          label: null,
        },
      },
    };
    seed.policy = policy;
    bridge.config.mockImplementation(async (op) => {
      if (op.op === 'sessionRules.get')
        return {
          ok: true,
          result: { op: 'sessionRules', rev: 'v1', rows: [], spaces: [], controllers: [] },
        };
      if (op.op !== 'policy.batch.review') throw new Error(`Unexpected ${op.op}`);
      return {
        ok: true,
        result: {
          op: 'policyBatchReview',
          requestId: op.requestId,
          editToken: 'v1',
          digest: 'reviewed',
          before: policy,
          after: {
            profiles: policy.profiles,
            assignments: op.edits.flatMap((edit) =>
              edit.kind === 'assignment' && edit.assignment
                ? [{ point: edit.point, assignment: edit.assignment }]
                : [],
            ),
          },
          nativeChanges: [],
          consequences: [],
          accessLosses: [],
          comparison: { ok: false, error: 'unavailable' },
        },
      };
    });
    const clickText = async (text: string, selector: string) => {
      const control = [...host.querySelectorAll<HTMLElement>(selector)].find(
        (item) => item.textContent?.trim() === text,
      );
      expect(control, text).toBeDefined();
      await act(async () => control?.click());
    };
    await mount({
      tab: 'permissions',
      page: { initialPermissionsTab: 'agents', permissionSessions: [session] },
    });
    await clickText('Defaults by agent type', 'summary');
    await pickOption(selectField(host, 'Role for claude sessions'), 'Lead');
    await clickText('First', 'th');
    if (reset) {
      await clickText('Advanced settings', 'aside summary');
      await clickText('Edit assignment', 'aside button');
      await clickText('Review reset', 'aside button');
    } else {
      expect(selectField(host, 'Role for First').textContent).toBe('Lead');
      const toggle = host.querySelector<HTMLButtonElement>(
        'aside button[aria-label="On-screen only"]',
      );
      expect(toggle).not.toBeNull();
      await act(async () => toggle?.click());
    }
    await clickText('Review', '.permission-stage-bar button');
    const draft = bridge.config.mock.calls.find(([op]) => op.op === 'policy.batch.review')?.[0];
    expect(draft).toMatchObject({
      edits: expect.arrayContaining([
        {
          kind: 'assignment',
          point,
          assignment: reset
            ? null
            : expect.objectContaining({ profileId: 'lead', onScreenOnly: true }),
        },
      ]),
    });
    const rows = [...document.querySelectorAll('.permission-review__change')].map(
      (item) => item.textContent,
    );
    expect(rows).toContainEqual(expect.stringMatching(/First · role.*Worker → Lead/));
  },
);
