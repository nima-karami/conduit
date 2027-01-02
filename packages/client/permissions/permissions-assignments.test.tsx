// @vitest-environment jsdom
import '../components/loading-dom.testing';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import { BUILT_IN_PROFILES } from '../../workspace/conduit-mcp/policy-profiles';
import type {
  Assignment,
  AssignmentPoint,
  LocalPolicyEdit,
  PolicyUiState,
} from '../../workspace/conduit-mcp/policy-types';
import type { Session } from '../../workspace/types';
import type { BackHandler } from '../agent-setup/mcp-section';
import type { ConduitMcpApi, PolicySaveResult } from '../messages/use-conduit-mcp';
import { type AgentStage, inheritedAt, PermissionsAssignments } from './permissions-assignments';

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});
afterEach(() => {
  document.body.innerHTML = '';
});

// The role field's menu measures itself, which jsdom cannot.
vi.stubGlobal(
  'ResizeObserver',
  class {
    observe() {}
    unobserve() {}
    disconnect() {}
  },
);

const session = (id: string, name: string): Session => ({
  id,
  name,
  agentId: 'agent',
  home: '/work',
  roots: [],
  status: 'running',
  createdAt: 0,
  lastActiveAt: 0,
});
const sessionRow = (id: string, point: AssignmentPoint) => ({
  profileId: 'worker' as const,
  profileName: 'Worker',
  exceptions: 0,
  source: 'default' as const,
  label: null,
  sourcePoint: point,
  inheritedPoint: { kind: 'default' } as AssignmentPoint,
  inheritedProfileId: 'worker' as const,
  launchedCli: null,
  id,
});
function policyWith(
  assignments: PolicyUiState['assignments'] = [],
  sessionIds: string[] = [],
): PolicyUiState {
  return {
    editToken: 'v1',
    saveError: null,
    backupWarning: null,
    profiles: [...BUILT_IN_PROFILES],
    assignments,
    sessions: Object.fromEntries(
      sessionIds.map((id) => [id, sessionRow(id, { kind: 'default' })]),
    ) as PolicyUiState['sessions'],
    grants: [],
    legacy: { global: {}, byCli: {}, sessions: {} },
    readOnly: false,
  };
}

type Mount = {
  host: HTMLElement;
  root: Root;
  reviewLocalPolicy: ReturnType<typeof vi.fn>;
  saveAssignment: ReturnType<typeof vi.fn>;
  back: () => BackHandler | null;
  render(over?: {
    policy?: PolicyUiState;
    sessions?: Session[];
    focusAgentKey?: string;
  }): Promise<void>;
};
async function mount(initial: {
  policy?: PolicyUiState;
  sessions?: Session[];
  focusAgentKey?: string;
  focusAgentStage?: AgentStage;
  onFocusAgentSpent?: () => void;
  onOpenActivity?: (sessionId: string) => void;
  reviewResult?: unknown;
  machineName?: string;
  controllers?: { machineId: string; name: string }[];
  portableToken?: string;
  saveResult?: PolicySaveResult;
}): Promise<Mount> {
  const reviewLocalPolicy = vi.fn(
    async (_edit: LocalPolicyEdit, _token: string) =>
      initial.reviewResult ?? { ok: true as const, requiresNativeReview: false as const },
  );
  const saveAssignment = vi.fn(async () => initial.saveResult ?? { ok: true as const });
  const mcp = {
    portableToken: initial.portableToken,
    reviewLocalPolicy,
    saveAssignment,
    getActivity: async () => ({ rows: [], next: null, writable: true, error: null }),
  } as unknown as ConduitMcpApi;
  let handler: BackHandler | null = null;
  const registerBack = (next: BackHandler | null) => {
    handler = next;
  };
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const render = async (
    over: { policy?: PolicyUiState; sessions?: Session[]; focusAgentKey?: string } = {},
  ) =>
    act(async () =>
      root.render(
        <PermissionsAssignments
          policy={over.policy ?? initial.policy ?? policyWith()}
          sessions={over.sessions ?? initial.sessions ?? []}
          mcp={mcp}
          serverConnected
          machineName={initial.machineName}
          controllers={initial.controllers}
          focusAgentKey={'focusAgentKey' in over ? over.focusAgentKey : initial.focusAgentKey}
          focusAgentStage={initial.focusAgentStage}
          onFocusAgentSpent={initial.onFocusAgentSpent}
          onOpenActivity={initial.onOpenActivity}
          registerBack={registerBack}
        />,
      ),
    );
  await render();
  return { host, root, reviewLocalPolicy, saveAssignment, back: () => handler, render };
}
function deferred() {
  let resolve: (value: unknown) => void = () => {};
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
const button = (host: HTMLElement, text: string) =>
  [...host.querySelectorAll('button')].find((item) => item.textContent === text);
const click = async (host: HTMLElement, text: string) => {
  const target = button(host, text);
  if (!target) throw new Error(`no button ${text}`);
  await act(async () => target.click());
};
const rowOf = (host: HTMLElement, text: string) => {
  const found = [...host.querySelectorAll<HTMLElement>('tbody tr')].find((tr) =>
    tr.querySelector('th')?.textContent?.startsWith(text),
  );
  if (!found) throw new Error(`no row ${text}`);
  return found;
};
const drawer = (host: HTMLElement) => host.querySelector('aside.permissions-drawer');

const claudeAssignment: Assignment = {
  profileId: 'lead',
  onScreenOnly: false,
  exceptions: [
    { tool: 'close_session', scope: { kind: 'anywhere' }, rule: { decision: 'allow' } },
    { tool: 'open_file', scope: { kind: 'anywhere' }, rule: { decision: 'deny' } },
  ],
};

const pickRole = async (host: HTMLElement, field: string, role: string) => {
  await act(async () =>
    host.querySelector<HTMLButtonElement>(`button[aria-label="${field}"]`)?.click(),
  );
  await act(async () =>
    [...document.querySelectorAll<HTMLElement>('.ctxmenu__item')]
      .find((item) => item.textContent === role)
      ?.click(),
  );
};

it('draws the agents list instead of the old assignment point select and tables', async () => {
  const { host } = await mount({
    sessions: [session('s1', 'First')],
    policy: policyWith([], ['s1']),
  });
  expect(host.textContent).not.toContain('Assignment point');
  expect(host.textContent).not.toContain('Who gets which profile');
  expect(host.querySelector('h3')?.textContent).toBe('Agents');
  expect(rowOf(host, 'First').textContent).toContain('First');
  expect(drawer(host)).toBeNull();
});

it('opens the drawer for the selected row and closes it again', async () => {
  const { host } = await mount({
    sessions: [session('s1', 'First')],
    policy: policyWith([], ['s1']),
  });
  await act(async () => rowOf(host, 'First').click());
  expect(drawer(host)?.querySelector('.permissions-drawer__title')?.textContent).toBe('First');
  await act(async () => host.querySelector<HTMLElement>('[aria-label="Close"]')?.click());
  expect(drawer(host)).toBeNull();
});

it('reviews and saves the frozen assignment with the token and native digest', async () => {
  const { host, reviewLocalPolicy, saveAssignment } = await mount({
    reviewResult: { ok: true, requiresNativeReview: true, digest: 'digest' },
  });
  await act(async () => rowOf(host, 'Default').click());
  await click(host, 'Edit assignment');
  const native = [...host.querySelectorAll('input')].find((input) =>
    input.parentElement?.textContent?.includes('native modes'),
  );
  await act(async () => native?.click());
  await click(host, 'Review changes');
  expect(reviewLocalPolicy).toHaveBeenCalledOnce();
  expect(saveAssignment).not.toHaveBeenCalled();
  expect(host.textContent).toContain('Before');
  expect(host.textContent).toContain('After');
  // In words, as rows: no tool ids and no field names.
  expect(host.querySelector('dt')).not.toBeNull();
  expect(host.textContent).toContain('List the sessions');
  expect(host.textContent).not.toMatch(/list_sessions|decision:/);
  const candidate = reviewLocalPolicy.mock.calls[0][0] as LocalPolicyEdit;
  expect(candidate).toMatchObject({
    kind: 'assignment',
    point: { kind: 'default' },
    assignment: { applyNative: true },
  });
  await click(host, 'Confirm and save');
  expect(saveAssignment).toHaveBeenCalledWith(
    { kind: 'default' },
    candidate.kind === 'assignment' ? candidate.assignment : null,
    'v1',
    'digest',
  );
  expect(drawer(host)?.textContent).not.toContain('Review assignment');
});

it('shows exceptions as a count in the row and offers the reset review inside the drawer', async () => {
  const { host, reviewLocalPolicy, saveAssignment } = await mount({
    policy: policyWith([{ point: { kind: 'cli', cli: 'claude' }, assignment: claudeAssignment }]),
  });
  const row = rowOf(host, 'claude sessions');
  expect(row.textContent).toContain('2 changes');
  expect(row.textContent).not.toContain('close_session');
  await act(async () => row.click());
  await click(host, 'Edit assignment');
  await click(host, 'Review reset');
  expect(reviewLocalPolicy).toHaveBeenCalledWith(
    { kind: 'assignment', point: { kind: 'cli', cli: 'claude' }, assignment: null },
    'v1',
  );
  expect(saveAssignment).not.toHaveBeenCalled();
  expect(host.textContent).toContain('Before');
});

it('opens the drawer of the focused agent on mount', async () => {
  const { host } = await mount({
    sessions: [session('s1', 'First'), session('s2', 'Second')],
    policy: policyWith([], ['s1', 's2']),
    focusAgentKey: 'session:s2',
  });
  expect(drawer(host)?.querySelector('.permissions-drawer__title')?.textContent).toBe('Second');
});

it('the spent callback fires once the drawer is opened from the key', async () => {
  const onFocusAgentSpent = vi.fn();
  const { host } = await mount({
    sessions: [session('s1', 'First')],
    policy: policyWith([], ['s1']),
    focusAgentKey: 'session:s1',
    onFocusAgentSpent,
  });
  expect(drawer(host)).not.toBeNull();
  expect(onFocusAgentSpent).toHaveBeenCalledOnce();
});

it('a deep link for the same agent reopens its drawer after it was closed', async () => {
  const onFocusAgentSpent = vi.fn();
  const m = await mount({
    sessions: [session('s1', 'First')],
    policy: policyWith([], ['s1']),
    focusAgentKey: 'session:s1',
    onFocusAgentSpent,
  });
  await act(async () => m.host.querySelector<HTMLElement>('[aria-label="Close"]')?.click());
  expect(drawer(m.host)).toBeNull();
  await m.render({ focusAgentKey: undefined });
  await m.render({ focusAgentKey: 'session:s1' });
  expect(drawer(m.host)?.querySelector('.permissions-drawer__title')?.textContent).toBe('First');
  expect(onFocusAgentSpent).toHaveBeenCalledTimes(2);
});

it('opens the agent of a focus key that changes after mount', async () => {
  const m = await mount({
    sessions: [session('s1', 'First'), session('s2', 'Second')],
    policy: policyWith([], ['s1', 's2']),
  });
  expect(drawer(m.host)).toBeNull();
  await m.render({ focusAgentKey: 'session:s2' });
  expect(drawer(m.host)?.querySelector('.permissions-drawer__title')?.textContent).toBe('Second');
});

it('moves focus to the drawer heading when a row is selected', async () => {
  const { host } = await mount({
    sessions: [session('s1', 'First')],
    policy: policyWith([], ['s1']),
  });
  await act(async () => rowOf(host, 'First').click());
  expect(document.activeElement).toBe(drawer(host)?.querySelector('.permissions-drawer__title'));
});

it('read-only policy disables every drawer control', async () => {
  const { host } = await mount({
    policy: {
      ...policyWith([{ point: { kind: 'cli', cli: 'claude' }, assignment: claudeAssignment }]),
      readOnly: true,
    },
  });
  await act(async () => rowOf(host, 'claude sessions').click());
  const scope = drawer(host) as HTMLElement;
  expect(button(scope, 'Edit assignment')?.disabled).toBe(true);
  expect(button(scope, 'Reset all to role')?.disabled).toBe(true);
  expect(scope.querySelector<HTMLButtonElement>('button[aria-label="Role"]')?.disabled).toBe(true);
});

it('closes the drawer when its agent disappears', async () => {
  const policy = policyWith([], ['s1']);
  const m = await mount({ sessions: [session('s1', 'First')], policy });
  await act(async () => rowOf(m.host, 'First').click());
  expect(drawer(m.host)).not.toBeNull();
  await m.render({ sessions: [], policy: policyWith([], []) });
  expect(drawer(m.host)).toBeNull();
});

it('steps back review, edit, drawer, closed, then reports nothing to consume', async () => {
  const m = await mount({ sessions: [session('s1', 'First')], policy: policyWith([], ['s1']) });
  expect(m.back()?.()).toBe(false);
  await act(async () => rowOf(m.host, 'First').click());
  await click(m.host, 'Edit assignment');
  await click(m.host, 'Review changes');
  expect(m.host.textContent).toContain('Review assignment');
  await act(async () => void m.back()?.());
  expect(m.host.textContent).toContain('Edit assignment · Session s1');
  expect(m.host.textContent).not.toContain('Review assignment');
  await act(async () => void m.back()?.());
  expect(m.host.textContent).not.toContain('Edit assignment · Session s1');
  expect(drawer(m.host)).not.toBeNull();
  expect(m.back()?.()).toBe(true);
  await act(async () => void m.back()?.());
  expect(drawer(m.host)).toBeNull();
  expect(m.back()?.()).toBe(false);
});

it('consumes a back step without acting while a review request is pending', async () => {
  const gate = deferred();
  const m = await mount({ sessions: [session('s1', 'First')], policy: policyWith([], ['s1']) });
  m.reviewLocalPolicy.mockImplementation(() => gate.promise);
  await act(async () => rowOf(m.host, 'First').click());
  await click(m.host, 'Edit assignment');
  await click(m.host, 'Review changes');
  let consumed: boolean | undefined;
  await act(async () => {
    consumed = m.back()?.();
  });
  expect(consumed).toBe(true);
  expect(m.host.textContent).toContain('Edit assignment · Session s1');
  await act(async () => gate.resolve({ ok: true, requiresNativeReview: false }));
});

it('drops a review result that arrives after the user stepped back to the list', async () => {
  const gate = deferred();
  const m = await mount({ sessions: [session('s1', 'First')], policy: policyWith([], ['s1']) });
  m.reviewLocalPolicy.mockImplementation(() => gate.promise);
  await act(async () => rowOf(m.host, 'First').click());
  await click(m.host, 'Edit assignment');
  await click(m.host, 'Review changes');
  await act(async () => m.host.querySelector<HTMLElement>('[aria-label="Close"]')?.click());
  await act(async () => gate.resolve({ ok: true, requiresNativeReview: false }));
  expect(m.back()?.()).toBe(false);
});

it('stages a role picked in the list and applies nothing until Review, then Apply', async () => {
  const { host, reviewLocalPolicy, saveAssignment } = await mount({
    sessions: [session('s1', 'First')],
    policy: policyWith([], ['s1']),
  });
  await pickRole(host, 'Role for First', 'Lead');
  expect(drawer(host)?.querySelector('.permissions-drawer__title')?.textContent).toBe('First');
  expect(host.textContent).toContain('Edit assignment');
  expect(host.querySelector('aside .selectfield')?.textContent).toBe('Lead');
  expect(reviewLocalPolicy).not.toHaveBeenCalled();
  expect(saveAssignment).not.toHaveBeenCalled();
  await click(host, 'Review changes');
  expect(reviewLocalPolicy).toHaveBeenCalledWith(
    {
      kind: 'assignment',
      point: { kind: 'session', sessionId: 's1' },
      assignment: expect.objectContaining({ profileId: 'lead' }),
    },
    'v1',
  );
  expect(saveAssignment).not.toHaveBeenCalled();
  await click(host, 'Confirm and save');
  expect(saveAssignment).toHaveBeenCalledOnce();
  expect(saveAssignment).toHaveBeenCalledWith(
    { kind: 'session', sessionId: 's1' },
    expect.objectContaining({ profileId: 'lead' }),
    'v1',
    undefined,
  );
});

it('stages the new-agent role on the default assignment', async () => {
  const { host, saveAssignment, reviewLocalPolicy } = await mount({});
  await pickRole(host, 'New agents start with', 'Observer');
  await click(host, 'Review changes');
  expect(reviewLocalPolicy).toHaveBeenCalledWith(
    {
      kind: 'assignment',
      point: { kind: 'default' },
      assignment: expect.objectContaining({ profileId: 'observer' }),
    },
    'v1',
  );
  expect(saveAssignment).not.toHaveBeenCalled();
});

const sessionWithChanges = (): Assignment => ({
  profileId: 'worker',
  onScreenOnly: false,
  exceptions: [
    { tool: 'close_session', scope: { kind: 'anywhere' }, rule: { decision: 'allow' } },
    { tool: 'open_file', scope: { kind: 'anywhere' }, rule: { decision: 'deny' } },
  ],
});
const word = { allow: 'Allow', ask: 'Ask', deny: 'Deny' } as const;
const workerRules = BUILT_IN_PROFILES.find((p) => p.id === 'worker')?.rules;

async function openWithChanges() {
  const m = await mount({
    sessions: [session('s1', 'First')],
    policy: policyWith(
      [{ point: { kind: 'session', sessionId: 's1' }, assignment: sessionWithChanges() }],
      ['s1'],
    ),
  });
  await act(async () => rowOf(m.host, 'First').click());
  return m;
}

it('lists each change as what the role says and what this agent does', async () => {
  const { host } = await openWithChanges();
  const lines = [
    ...(drawer(host)?.querySelectorAll('.permissions-agents-drawer__change > div') ?? []),
  ].map((row) => row.textContent);
  expect(lines).toContain(
    `close_sessionWorker says ${word[workerRules?.close_session.decision ?? 'ask']} → this agent: Allow`,
  );
  expect(lines).toContain(
    `open_fileWorker says ${word[workerRules?.open_file.decision ?? 'ask']} → this agent: Deny`,
  );
  expect(drawer(host)?.textContent).toContain('2 changes from Worker');
});

it('names a machine’s agents, not one agent, in the rule about a machine', async () => {
  const m = await mount({
    controllers: [{ machineId: 'm1', name: 'Studio' }],
    policy: policyWith(
      [{ point: { kind: 'peer', machineId: 'm1' }, assignment: sessionWithChanges() }],
      [],
    ),
  });
  await act(async () => rowOf(m.host, 'Studio').click());
  expect(drawer(m.host)?.textContent).toContain('→ agents from Studio: Allow');
  expect(drawer(m.host)?.textContent).toContain('What agents from Studio can do');
  expect(drawer(m.host)?.textContent).not.toContain('this agent');
});

it('says Follows role in the drawer when there are no changes', async () => {
  const m = await mount({ sessions: [session('s1', 'First')], policy: policyWith([], ['s1']) });
  await act(async () => rowOf(m.host, 'First').click());
  expect(drawer(m.host)?.textContent).toContain('Follows role');
  expect(button(m.host, 'Reset all to role')).toBeUndefined();
});

it('enters the existing exceptions editor from Edit assignment', async () => {
  const { host } = await openWithChanges();
  const advanced = [...host.querySelectorAll('summary')].find(
    (item) => item.textContent === 'Advanced settings',
  )?.parentElement as HTMLDetailsElement | undefined;
  expect(advanced?.open).toBe(false);
  await act(async () => advanced?.querySelector('summary')?.click());
  expect(advanced?.open).toBe(true);
  await click(host, 'Edit assignment');
  expect(host.textContent).toContain('Edit assignment');
});

it('stages a reset of every change and goes to Review without saving', async () => {
  const { host, reviewLocalPolicy, saveAssignment } = await openWithChanges();
  await click(host, 'Reset all to role');
  expect(reviewLocalPolicy).toHaveBeenCalledWith(
    {
      kind: 'assignment',
      point: { kind: 'session', sessionId: 's1' },
      assignment: expect.objectContaining({ profileId: 'worker', exceptions: [] }),
    },
    'v1',
  );
  expect(host.textContent).toContain('Review assignment');
  expect(saveAssignment).not.toHaveBeenCalled();
});

it('stages a role picked inside the drawer', async () => {
  const { host, reviewLocalPolicy } = await openWithChanges();
  await pickRole(host, 'Role', 'Lead');
  expect(reviewLocalPolicy).not.toHaveBeenCalled();
  await click(host, 'Review changes');
  expect(reviewLocalPolicy).toHaveBeenCalledWith(
    expect.objectContaining({ assignment: expect.objectContaining({ profileId: 'lead' }) }),
    'v1',
  );
});

it('summarises what the agent can do per group with a worded pill', async () => {
  const { host } = await openWithChanges();
  const groups = [
    ...(drawer(host)?.querySelectorAll('.permissions-drawer__groups > details') ?? []),
  ];
  expect(groups.length).toBeGreaterThan(0);
  expect(groups[0].closest('section')?.textContent).toContain('What this agent can do');
  for (const group of groups)
    expect(group.querySelector('.permissions-pill')?.textContent).toMatch(/Allowed|Mixed|Denied/);
});

const withChanges = (stage?: AgentStage, extra: Partial<Parameters<typeof mount>[0]> = {}) =>
  mount({
    sessions: [session('s1', 'First')],
    policy: policyWith(
      [{ point: { kind: 'session', sessionId: 's1' }, assignment: sessionWithChanges() }],
      ['s1'],
    ),
    focusAgentKey: 'session:s1',
    focusAgentStage: stage,
    ...extra,
  });

it('opens the focused agent at Review with the role the row menu picked (E1)', async () => {
  const { host, reviewLocalPolicy, saveAssignment } = await withChanges({
    kind: 'role',
    profileId: 'lead',
  });
  expect(drawer(host)?.querySelector('.permissions-drawer__title')?.textContent).toBe('First');
  expect(reviewLocalPolicy).toHaveBeenCalledWith(
    {
      kind: 'assignment',
      point: { kind: 'session', sessionId: 's1' },
      assignment: expect.objectContaining({ profileId: 'lead' }),
    },
    'v1',
  );
  expect(host.textContent).toContain('Review assignment');
  expect(button(host, 'Confirm and save')).toBeDefined();
  expect(saveAssignment).not.toHaveBeenCalled();
});

it('opens the focused agent at a reset Review when the row menu picked Reset to role', async () => {
  const { reviewLocalPolicy, saveAssignment } = await withChanges({ kind: 'reset' });
  expect(reviewLocalPolicy).toHaveBeenCalledWith(
    expect.objectContaining({ assignment: expect.objectContaining({ exceptions: [] }) }),
    'v1',
  );
  expect(saveAssignment).not.toHaveBeenCalled();
});

it('resets one change from its own row and reviews only that', async () => {
  const { host, reviewLocalPolicy } = await withChanges();
  const reset = host.querySelector<HTMLButtonElement>('[aria-label="Reset close_session to role"]');
  if (!reset) throw new Error('no per-change reset');
  await act(async () => reset.click());
  expect(reviewLocalPolicy).toHaveBeenCalledWith(
    expect.objectContaining({
      assignment: expect.objectContaining({
        exceptions: [expect.objectContaining({ tool: 'open_file' })],
      }),
    }),
    'v1',
  );
});

it('pins the staged actions in the drawer footer and scrolls only the body', async () => {
  const { host } = await withChanges();
  const aside = drawer(host);
  expect(aside?.querySelector('.permissions-drawer__foot')).toBeNull();
  await click(host, 'Edit assignment');
  const children = [...(drawer(host)?.children ?? [])].map((el) => el.className);
  expect(children).toEqual([
    'permissions-drawer__head',
    'permissions-drawer__body',
    'permissions-drawer__foot',
  ]);
  const foot = drawer(host)?.querySelector('.permissions-drawer__foot');
  expect([...(foot?.querySelectorAll('button') ?? [])].map((b) => b.textContent)).toEqual([
    'Review reset',
    'Cancel',
    'Review changes',
  ]);
});

it('offers activity and grants in the session drawer', async () => {
  const onOpenActivity = vi.fn();
  const { host } = await withChanges(undefined, { onOpenActivity });
  expect(drawer(host)?.querySelector('[aria-label="Active grants"]')).not.toBeNull();
  await click(host, 'View Activity');
  expect(onOpenActivity).toHaveBeenCalledWith('s1');
  await act(async () => rowOf(host, 'Default').click());
  expect(button(host, 'View Activity')).toBeUndefined();
});

it('returns focus to the row when the drawer closes', async () => {
  const m = await mount({ sessions: [session('s1', 'First')], policy: policyWith([], ['s1']) });
  const row = rowOf(m.host, 'First');
  row.focus();
  await act(async () => row.click());
  expect(document.activeElement).toBe(drawer(m.host)?.querySelector('.permissions-drawer__title'));
  const close = drawer(m.host)?.querySelector<HTMLButtonElement>('[aria-label="Close"]');
  await act(async () => {
    close?.focus();
    close?.click();
  });
  expect(drawer(m.host)).toBeNull();
  expect(document.activeElement).toBe(rowOf(m.host, 'First'));
});

it.each([
  ['Default', false],
  ['First', true],
] as const)('updates the %s review only when its revision changes', async (row, stale) => {
  const portable = policyWith([], ['s1']);
  const policyAt = (rev: string) => ({
    ...portable,
    editToken: JSON.stringify([portable.editToken, rev]),
  });
  const { host, root, render } = await mount({
    machineName: 'Laptop',
    portableToken: portable.editToken,
    policy: policyAt('sessions-v1'),
    sessions: [session('s1', 'First')],
  });
  try {
    await act(async () => rowOf(host, row).click());
    await click(host, 'Edit assignment');
    await click(host, 'Review changes');
    expect(button(host, 'Confirm and save')?.disabled).toBe(false);
    expect(host.textContent).toContain('Check a request');
    await render({ policy: policyAt('sessions-v2') });
    expect(button(host, 'Confirm and save')?.disabled).toBe(stale);
    expect(Boolean(button(host, 'Apply mine'))).toBe(stale);
  } finally {
    await act(async () => root.unmount());
  }
});

it.each([
  ['canceled', null],
  ['save-failed', 'Could not save permissions (save-failed).'],
] as const)('keeps the review open when a save is %s', async (error, message) => {
  const m = await mount({ saveResult: { ok: false, error }, policy: policyWith() });
  await act(async () => rowOf(m.host, 'Default').click());
  await click(m.host, 'Edit assignment');
  await click(m.host, 'Review changes');
  await click(m.host, 'Confirm and save');
  expect(m.host.querySelector('[role="alert"]')?.textContent ?? null).toBe(message);
  expect(button(m.host, 'Confirm and save')?.disabled).toBe(false);
});

it('uses the staged program default when an agent inherits or resets its rule', () => {
  const policy = policyWith(
    [
      {
        point: { kind: 'default' },
        assignment: { profileId: 'worker', exceptions: [], onScreenOnly: false },
      },
      {
        point: { kind: 'cli', cli: 'claude' },
        assignment: { profileId: 'lead', exceptions: [], onScreenOnly: false },
      },
    ],
    ['s1'],
  );
  policy.sessions.s1 = { ...policy.sessions.s1, launchedCli: 'claude' };
  expect(inheritedAt(policy, { kind: 'session', sessionId: 's1' })).toMatchObject({
    profileId: 'lead',
  });
});
