// @vitest-environment jsdom
import '../components/loading-dom.testing';
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { BUILT_IN_PROFILES } from '../../workspace/conduit-mcp/policy-profiles';
import type { Assignment, PolicyUiState } from '../../workspace/conduit-mcp/policy-types';
import { emptyPolicyUi } from '../../workspace/conduit-mcp/ui-types';
import type { ConfigOp, ConfigReply } from '../../workspace/contracts/machine-config';
import { qualify } from '../../workspace/contracts/machine-id';
import type { HostToWebview } from '../../workspace/protocol';
import { DEFAULT_SETTINGS } from '../../workspace/settings';
import type { Session } from '../../workspace/types';
import { createFakeNetwork, demoDirectory, MACHINES, withOffline } from '../dashboard/network.fake';
import type { ConduitMcpApi } from '../messages/use-conduit-mcp';
import { loadEverything } from '../on-demand';
import { getToastsSnapshot } from '../overlays/toast-store';
import { canOpenSessionPermissions, sessionPermissionSummary } from '../sessions/session-menu';
import { NetworkStoreContext } from '../shell/seams';
import { type MachinePolicies, ReadMachinePolicies } from './machine-policies';
import { type OpenPermissions, SessionPermissions } from './session-permissions';
import { sessionPolicy, settingsOf } from './session-policy';

// The role field's menu measures itself, which jsdom cannot.
vi.stubGlobal(
  'ResizeObserver',
  class {
    observe() {}
    unobserve() {}
    disconnect() {}
  },
);

const { config, listeners, permissions } = vi.hoisted(() => ({
  permissions: vi.fn(),
  config: vi.fn<(on: string, op: ConfigOp) => Promise<ConfigReply>>(),
  listeners: new Set<(message: HostToWebview, machine: string | null) => void>(),
}));
vi.mock('../bridge', async (load) => ({
  ...(await load<typeof import('../bridge')>()),
  callsOn: (on: string) => ({
    permissions: (op: unknown) => permissions(on, op),
    config: (op: ConfigOp) => config(on, op),
  }),
  subscribe(listener: (message: HostToWebview, machine: string | null) => void) {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
}));

// The same id on two machines: only the machine in front of it tells them apart.
const SAME = 's1';
const session = (machine: string | null, id = SAME): Session => ({
  id: qualify(machine, id),
  name: `on ${machine ?? 'this computer'}`,
  agentId: 'cli:claude',
  home: '/p',
  roots: [],
  status: 'running',
  createdAt: 1,
  lastActiveAt: 1,
});
const own: PolicyUiState = {
  ...emptyPolicyUi(),
  editToken: 'own-token',
  profiles: [...BUILT_IN_PROFILES],
  sessions: {
    [SAME]: {
      profileId: 'worker',
      profileName: 'Worker',
      exceptions: 0,
      source: 'default',
      label: null,
      sourcePoint: { kind: 'default' },
      inheritedPoint: { kind: 'default' },
      inheritedProfileId: 'worker',
      launchedCli: 'claude',
    },
  },
};
const ownApi = {
  state: null,
  saveAssignment: vi.fn(),
  retryPolicy: async () => null,
} as unknown as ConduitMcpApi;

type Machine = { assignment: Assignment | null; rev: string; rows: string[] };
let machines: Record<string, Machine>;
beforeAll(async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  await loadEverything();
});
beforeEach(() => {
  permissions.mockReset().mockResolvedValue({
    ok: true,
    result: { op: 'native', rev: 'n1', sessions: {}, impact: null },
  });
  machines = {
    [MACHINES.workstation]: {
      assignment: {
        profileId: 'observer',
        exceptions: [{ tool: 'open_url', scope: { kind: 'anywhere' }, rule: { decision: 'ask' } }],
        onScreenOnly: false,
      },
      rev: 'w1',
      rows: [SAME],
    },
    [MACHINES.mac]: { assignment: null, rev: 'm1', rows: [SAME] },
  };
  config.mockImplementation(async (on, op) => {
    const machine = machines[on];
    const rules = (): ConfigReply => ({
      ok: true,
      result: {
        op: 'sessionRules',
        rev: machine.rev,
        rows: machine.rows.map((sessionId) => ({
          sessionId,
          assignment: machine.assignment,
          inheritedPoint: { kind: 'cli', cli: 'claude' },
          inheritedProfileId: 'worker',
        })),
        spaces: [],
        controllers: [],
      },
    });
    switch (op.op) {
      case 'settings.get':
        return { ok: true, result: { op: 'settings', rev: '1', values: DEFAULT_SETTINGS } };
      case 'policy.get':
        return {
          ok: true,
          result: {
            op: 'policy',
            rev: `${on}-policy`,
            policy: { ...emptyPolicyUi(), profiles: [...BUILT_IN_PROFILES] },
          },
        };
      case 'sessionRules.get':
        return rules();
      case 'sessionRules.set':
        machine.assignment = op.assignment;
        machine.rev += '+';
        return rules();
      default:
        return { ok: false, error: 'unavailable', message: 'Not in this test' };
    }
  });
});

let root: Root | null = null;
let host: HTMLElement;
let policies: MachinePolicies = new Map();
afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  document.body.replaceChildren();
  config.mockReset();
  policies = new Map();
});

const opened = { activity: vi.fn(), settings: vi.fn(), relaunch: vi.fn(async () => {}) };
let show: (sessionId: string | null) => void = () => {};
let shown: OpenPermissions | null = null;
function App({ sessions, open: first }: { sessions: Session[]; open: string | null }) {
  const [read, setRead] = useState<MachinePolicies>(new Map());
  const [open, setOpen] = useState<OpenPermissions | null>(
    first === null ? null : { sessionId: first, revision: 1 },
  );
  shown = open;
  show = (sessionId) =>
    setOpen((now) =>
      sessionId === null ? null : { sessionId, revision: (now?.revision ?? 0) + 1 },
    );
  policies = read;
  return (
    <>
      <ReadMachinePolicies sessions={sessions} onRead={setRead} />
      <SessionPermissions
        open={open}
        sessions={sessions}
        policy={own}
        mcp={ownApi}
        serverConnected
        onClose={() => setOpen(null)}
        onOpenInSettings={opened.settings}
        onOpenActivity={opened.activity}
        onRelaunch={opened.relaunch}
      />
    </>
  );
}
async function mount(sessions: Session[], open: string | null = null, directory = demoDirectory) {
  if (!root) {
    host = document.body.appendChild(document.createElement('div'));
    root = createRoot(host);
  }
  const { store } = createFakeNetwork({ directory, thisMachine: MACHINES.laptop });
  await act(async () =>
    root?.render(
      <NetworkStoreContext value={store}>
        <App sessions={sessions} open={open} />
      </NetworkStoreContext>,
    ),
  );
}
const press = (label: string) =>
  act(async () =>
    [...host.querySelectorAll('button')].find((item) => item.textContent === label)?.click(),
  );

async function pickRole(field: Element | null | undefined, role: string) {
  if (!(field instanceof HTMLButtonElement)) throw new Error('Missing role field');
  await act(async () => field.click());
  await act(async () =>
    [...document.querySelectorAll<HTMLElement>('.ctxmenu__item')]
      .find((item) => item.textContent === role)
      ?.click(),
  );
}

it('knows the role of each session from its own machine', async () => {
  const sessions = [session(null), session(MACHINES.workstation), session(MACHINES.mac)];
  await mount(sessions);
  const roles = sessions.map(({ id }) => {
    const policy = sessionPolicy(id, own, policies);
    expect(canOpenSessionPermissions(id, sessions, policy?.sessions)).toBe(true);
    const summary = sessionPermissionSummary(policy, id);
    return [summary?.profileId, summary?.changes];
  });
  expect(roles).toEqual([
    ['worker', 0],
    ['observer', 1],
    ['worker', 0],
  ]);
});

it('asks only the person’s own machines that have a session here', async () => {
  await mount([session(null), session(MACHINES.mac)]);
  expect(new Set(config.mock.calls.map(([on]) => on))).toEqual(new Set([MACHINES.mac]));
});

it('shows a session that started later once its machine says so', async () => {
  await mount([session(MACHINES.mac)]);
  machines[MACHINES.mac].rows.push('s2');
  const later = session(MACHINES.mac, 's2');
  await act(async () => {
    const changed: HostToWebview = { type: 'config:changed', revs: { sessionRules: 'm2' } };
    for (const listener of listeners) listener(changed, MACHINES.mac);
  });
  await mount([session(MACHINES.mac), later]);
  expect(sessionPolicy(later.id, own, policies)?.sessions[later.id]).toBeDefined();
});

it('forgets a machine that is gone, and keeps one that is offline without letting it change', async () => {
  const far = session(MACHINES.mac);
  await mount([far]);
  await mount([far], null, withOffline(demoDirectory, MACHINES.mac));
  expect(sessionPolicy(far.id, own, policies)).toMatchObject({ readOnly: true });
  await mount([far], null, {
    ...demoDirectory,
    machines: demoDirectory.machines.filter(({ id }) => id !== MACHINES.mac),
  });
  expect(sessionPolicy(far.id, own, policies)).toBeUndefined();
});

it('changes the role on the session’s machine, with that machine’s revision', async () => {
  const far = session(MACHINES.workstation);
  await mount([session(null), far, session(MACHINES.mac)], far.id);
  expect(host.querySelector('.permissions-drawer__title')?.textContent).toBe(far.name);
  expect(host.textContent).toContain('Workstation');
  const role = host.querySelector('.workspace-permissions__side button.selectfield');
  expect(role?.textContent).toBe('Observer');
  await pickRole(role, 'Lead');
  await press('Review');
  await press('Confirm and save');
  expect(shown).toBeNull();
  const saves = config.mock.calls.filter(([, op]) => op.op === 'sessionRules.set');
  expect(saves).toEqual([
    [
      MACHINES.workstation,
      expect.objectContaining({
        sessionId: SAME,
        baseRev: 'w1',
        assignment: expect.objectContaining({ profileId: 'lead' }),
      }),
    ],
  ]);
  expect(ownApi.saveAssignment).not.toHaveBeenCalled();
});

it('names the session as this app knows it when it leads elsewhere', async () => {
  const far = session(MACHINES.workstation);
  await mount([far], far.id);
  const activity = [...host.querySelectorAll('button')].find((item) =>
    item.textContent?.includes('ctivity'),
  );
  await act(async () => activity?.click());
  expect(opened.activity.mock.calls[0]?.[0]).toBe(far.id);
});

it('lets nothing be changed while the newest rules can’t be read', async () => {
  const far = session(MACHINES.mac);
  await mount([far]);
  expect(sessionPolicy(far.id, own, policies)?.readOnly).toBe(false);
  config.mockResolvedValue({ ok: false, error: 'unavailable', message: 'Busy' });
  await act(async () => {
    const changed: HostToWebview = { type: 'config:changed', revs: { sessionRules: 'm2' } };
    for (const listener of listeners) listener(changed, MACHINES.mac);
  });
  expect(sessionPolicy(far.id, own, policies)?.readOnly).toBe(true);
});

describe('a save that is still running when another session is opened', () => {
  const far = session(MACHINES.workstation);
  const next = session(MACHINES.mac);
  let answer: (reply: ConfigReply) => void = () => {};
  const drawer = () =>
    host.querySelector<HTMLElement>('.workspace-permissions__content:not([hidden])');
  const chooseRole = async (role: string) => {
    await pickRole(
      drawer()?.querySelector('.workspace-permissions__side button.selectfield'),
      role,
    );
  };
  beforeEach(async () => {
    const answers = config.getMockImplementation();
    config.mockImplementation((on, op) =>
      op.op === 'sessionRules.set' && !op.confirmed.length
        ? new Promise((resolve) => {
            answer = resolve;
          })
        : (answers?.(on, op) ?? Promise.reject(new Error('No answers'))),
    );
    await mount([session(null), far, next], far.id);
    await chooseRole('Lead');
    await press('Review');
    await press('Confirm and save');
    await act(async () => show(next.id));
    await chooseRole('Observer');
  });
  const title = () => drawer()?.querySelector('.permissions-drawer__title')?.textContent;
  const draft = () => drawer()?.querySelector('button.selectfield')?.textContent;

  it('leaves the other drawer and its draft alone', async () => {
    await act(async () =>
      answer({
        ok: true,
        result: { op: 'sessionRules', rev: 'w2', rows: [], spaces: [], controllers: [] },
      }),
    );
    expect([title(), draft()]).toEqual([next.name, 'Observer']);
    expect(host.querySelectorAll('.workspace-permissions__content')).toHaveLength(1);
  });

  it('still asks its question, and saves after a yes', async () => {
    await act(async () =>
      answer({
        ok: false,
        error: 'needs_confirmation',
        message: 'Sure?',
        consequences: ['agents_lose_access'],
      }),
    );
    const dialog = document.querySelector('[role="alertdialog"]');
    expect(dialog).not.toBeNull();
    await act(async () => [...(dialog?.querySelectorAll('button') ?? [])].at(-1)?.click());
    expect(machines[MACHINES.workstation].assignment?.profileId).toBe('lead');
    expect([title(), draft()]).toEqual([next.name, 'Observer']);
  });

  it('says so when it failed, also after every drawer was closed', async () => {
    await act(async () => show(null));
    expect(drawer()).toBeNull();
    await act(async () => answer({ ok: false, error: 'invalid_value', message: 'No' }));
    expect(getToastsSnapshot().at(-1)).toMatchObject({
      message: `Permissions of ${far.name} weren’t saved.`,
      variant: 'error',
    });
    expect(host.querySelector('.workspace-permissions__content')).toBeNull();
  });
});

describe('a machine that does not answer', () => {
  const far = session(MACHINES.mac);
  const lost: ConfigReply = { ok: false, error: 'no_answer', message: 'No answer' };
  it('is asked again after growing pauses, and its sessions keep their place meanwhile', async () => {
    vi.useFakeTimers();
    try {
      const answers = config.getMockImplementation();
      config.mockResolvedValue(lost);
      const id = MACHINES.mac.replace(/.$/, 'f');
      machines[id] = { assignment: null, rev: 'n1', rows: [SAME] };
      const newer = session(id);
      const [mac] = demoDirectory.machines.filter((machine) => machine.id === MACHINES.mac);
      await mount([newer], null, {
        ...demoDirectory,
        machines: [...demoDirectory.machines, { ...mac, id, name: 'New' }],
      });
      expect(policies.get(id)).toBeNull();
      const reads = () => config.mock.calls.filter(([, op]) => op.op === 'policy.get').length;
      const seen: number[] = [];
      for (const pause of [1000, 1000, 2000, 4000]) {
        await act(async () => vi.advanceTimersByTimeAsync(pause));
        seen.push(reads());
      }
      expect(seen).toEqual([2, 2, 3, 4]);
      if (answers) config.mockImplementation(answers);
      await act(async () => vi.advanceTimersByTimeAsync(8000));
      expect(sessionPolicy(newer.id, own, policies)?.readOnly).toBe(false);
      const settled = reads();
      await act(async () => vi.advanceTimersByTimeAsync(120_000));
      expect(reads()).toBe(settled);
    } finally {
      vi.useRealTimers();
    }
  });

  it('is said to be offline, with nothing to retry', async () => {
    await mount([far]);
    await mount([far], null, withOffline(demoDirectory, MACHINES.mac));
    await act(async () => show(far.id));
    expect(host.querySelector('.workspace-permissions__content')?.textContent).toContain(
      'is offline.',
    );
    expect(host.textContent).not.toMatch(/store is read-only|Retry saving/);
  });
});

it('leads to the Agents page and the Activity of the session’s own machine', async () => {
  const far = session(MACHINES.workstation);
  await mount([far], far.id);
  await act(async () => host.querySelector<HTMLElement>('.permissions-drawer__link')?.click());
  expect(opened.settings).toHaveBeenCalledWith(expect.objectContaining({ sessionId: far.id }));
});

it('finds the settings of a session on the machine it runs on', () => {
  const agentKey = `session:${SAME}`;
  expect(settingsOf(qualify(MACHINES.mac, SAME))).toEqual({ machineId: MACHINES.mac, agentKey });
  expect(settingsOf(SAME)).toEqual({ machineId: undefined, agentKey });
});

it('applies the reviewed native mode and relaunches only the matching generation on the other machine', async () => {
  const far = session(MACHINES.workstation);
  const next = {
    status: 'available',
    intent: { family: 'claude', optedIn: false, requested: null },
  };
  permissions.mockResolvedValue({
    ok: true,
    result: {
      op: 'native',
      rev: 'n1',
      sessions: { [SAME]: { generation: 7, atLaunch: null, next } },
      impact: null,
    },
  });
  await mount([session(null), far], far.id);
  const toggle = [...host.querySelectorAll('input')].find((el) =>
    el.parentElement?.textContent?.includes('Apply the role'),
  );
  expect(toggle).toBeDefined();
  await act(async () => toggle?.click());
  await press('Review');
  await press('Apply and relaunch');
  expect(opened.relaunch).toHaveBeenCalledWith(far.id, 7);
  expect(machines[MACHINES.workstation].assignment?.applyNative).toBe(true);
});
