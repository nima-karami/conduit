// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import { McpSection, type McpSectionProps } from './mcp-section';

const api = vi.hoisted(() => ({
  state: {
    policy: { editToken: 'v1', batchEdits: true, readOnly: false, profiles: [], assignments: [] },
  },
  grantLifecycle: vi.fn(),
  getActivity: vi.fn(),
  getActivityRow: vi.fn(),
  allowOnce: vi.fn(),
}));
const mounts = vi.hoisted(() => ({ activity: 0, registerBack: undefined as unknown }));
vi.mock('../messages/use-conduit-mcp', () => ({ useConduitMcp: () => api }));
vi.mock('../permissions/roles-table', () => ({
  RolesTable: ({ libraryHere }: { libraryHere: boolean }) => (
    <p>roles panel{libraryHere && ' with this computer’s Library'}</p>
  ),
}));
vi.mock('../permissions/permissions-assignments', () => ({
  PermissionsAssignments: () => <p>agents panel</p>,
}));
vi.mock('../permissions/permissions-grants', () => ({
  PermissionsGrants: (p: { policy: { readOnly: boolean }; revokeOnly: boolean }) => (
    <p>
      grants panel readOnly={String(p.policy.readOnly)}
      {p.revokeOnly && ' revoke only'}
    </p>
  ),
}));
vi.mock('../permissions/permissions-activity', async () => {
  const { useEffect } = await import('react');
  return {
    PermissionsActivity: ({
      sessionId,
      machines,
      sessions,
      registerBack,
    }: {
      registerBack?: unknown;
      sessionId?: string;
      machines: Array<{ id: string; name: string }>;
      sessions: Array<{ id: string; name: string }>;
    }) => {
      mounts.registerBack = registerBack;
      useEffect(() => {
        mounts.activity += 1;
      }, []);
      return (
        <p>
          activity panel {sessionId ?? 'none'} {machines.map((m) => m.name).join(',')}{' '}
          {sessions.map((s) => s.name).join(',')}
        </p>
      );
    },
  };
});

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});
let root: Root | null = null;
let host: HTMLElement;
afterEach(async () => {
  const current = root;
  root = null;
  if (current) await act(async () => current.unmount());
  document.body.innerHTML = '';
  mounts.activity = 0;
});

function props(over: Partial<McpSectionProps> = {}): McpSectionProps {
  return {
    tab: 'roles',
    onTabChange: () => {},
    serverConnected: true,
    sessions: [{ id: 's1', name: 'Lane one' } as never],
    activityScope: {},
    activityMachines: [{ id: 'm1', name: 'Box' }],
    onAddActivityException: () => {},
    registerBack: () => {},
    ...over,
  };
}
async function render(p: McpSectionProps) {
  if (!root) {
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
  }
  await act(async () => root?.render(<McpSection {...p} />));
}
const tabs = () => [...host.querySelectorAll<HTMLElement>('[role="tab"]')];

it('renders four tabs in order and selects the given one', async () => {
  await render(props({ tab: 'agents' }));
  expect(tabs().map((t) => t.textContent)).toEqual(['Roles', 'Agents', 'Grants', 'Activity']);
  expect(tabs().map((t) => t.getAttribute('aria-selected'))).toEqual([
    'false',
    'true',
    'false',
    'false',
  ]);
  expect(host.querySelector('[role="tablist"]')?.getAttribute('aria-label')).toBe(
    'Permissions sections',
  );
  expect(host.querySelector('[role="tabpanel"]')?.textContent).toBe('agents panel');
});

it('leaves the page’s heading to the page, and marks the selected underline tab', async () => {
  await render(props({ tab: 'roles' }));
  expect(host.querySelector('h1, h2')).toBeNull();
  const selected = tabs().filter((t) => t.getAttribute('aria-selected') === 'true');
  expect(selected.map((t) => t.textContent)).toEqual(['Roles']);
  expect(selected[0].className).toContain('segmented__option--on');
});

it('ArrowRight, End and Home move the selected tab', async () => {
  const onTabChange = vi.fn();
  await render(props({ tab: 'roles', onTabChange }));
  const key = async (index: number, k: string) =>
    act(async () => {
      tabs()[index].dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true }));
    });
  await key(0, 'ArrowRight');
  expect(onTabChange).toHaveBeenLastCalledWith('agents');
  await key(0, 'End');
  expect(onTabChange).toHaveBeenLastCalledWith('activity');
  await render(props({ tab: 'activity', onTabChange }));
  await key(3, 'Home');
  expect(onTabChange).toHaveBeenLastCalledWith('roles');
});

it('Activity panel passes the scope and remounts when it changes', async () => {
  await render(props({ tab: 'activity', activityScope: { sessionId: 's1' } }));
  expect(host.textContent).toContain('activity panel s1 Box Lane one');
  expect(mounts.activity).toBe(1);
  await render(props({ tab: 'activity', activityScope: { sessionId: 's1' } }));
  expect(mounts.activity).toBe(1);
  await render(props({ tab: 'activity', activityScope: { sessionId: 's2' } }));
  expect(mounts.activity).toBe(2);
});

it('Grants gets a read-only policy when the server is disconnected', async () => {
  await render(props({ tab: 'grants', serverConnected: false }));
  expect(host.textContent).toContain('readOnly=true');
  await render(props({ tab: 'grants', serverConnected: true }));
  expect(host.textContent).toContain('readOnly=false');
});

it('registerBack is called with null on unmount', async () => {
  const registerBack = vi.fn();
  await render(props({ registerBack }));
  registerBack.mockClear();
  const current = root;
  root = null;
  await act(async () => current?.unmount());
  expect(registerBack).toHaveBeenCalledWith(null);
});

it('the Activity tab hands registerBack to PermissionsActivity', async () => {
  const registerBack = vi.fn();
  await render(props({ tab: 'activity', registerBack }));
  expect(mounts.registerBack).toBeTypeOf('function');
});

it('leaves this computer’s Library out of the roles of another machine', async () => {
  await render(props({ tab: 'roles' }));
  expect(host.textContent).toContain('with this computer’s Library');
  await render(
    props({ tab: 'roles', mcp: api as never, machineName: 'Studio', machineId: 'studio' }),
  );
  expect(host.textContent).toContain('roles panel');
  expect(host.textContent).not.toContain('with this computer’s Library');
});

it.each(['roles', 'agents', 'grants'] as const)(
  'says on %s that the rules couldn’t be read again, with a way to try',
  async (tab) => {
    const again = vi.fn();
    const remote = { mcp: api as never, machineName: 'Studio', machineId: 'studio' };
    await render(
      props({ tab, ...remote, policyProblem: 'No access any more.', onReloadPolicy: again }),
    );
    expect(host.querySelector('[role="alert"]')?.textContent).toBe('No access any more.');
    expect(host.textContent).toContain(`${tab} panel`);
    await act(async () =>
      [...host.querySelectorAll('button')].find((b) => b.textContent === 'Try again')?.click(),
    );
    expect(again).toHaveBeenCalledTimes(1);
  },
);

it.each([
  ['a failed save', { saveError: 'Not saved.', backupWarning: 'Not saved.' }, ['Not saved.'], true],
  [
    'two different warnings',
    { saveError: 'Not saved.', backupWarning: 'No backup.' },
    ['Not saved.', 'No backup.'],
    true,
  ],
  [
    'rules that can’t be read',
    { saveError: 'Unreadable.', readOnly: true },
    ['Unreadable.'],
    false,
  ],
])('says %s once, with Retry only where it can help', async (_, patch, warnings, retry) => {
  const policy = { ...api.state.policy, ...patch };
  const mcp = { ...api, state: { policy } } as never;
  await render(props({ tab: 'grants', mcp, machineName: 'Studio', machineId: 'studio' }));
  expect(
    [...host.querySelectorAll('[role="alert"], [role="status"]')].map((item) => item.textContent),
  ).toEqual(warnings);
  expect(host.textContent?.includes('Retry saving')).toBe(retry);
});

it('offers the same grant actions on the owner’s other machine', async () => {
  await render(props({ tab: 'grants' }));
  expect(host.textContent).not.toContain('revoke only');
  await render(
    props({ tab: 'grants', mcp: api as never, machineName: 'Studio', machineId: 'studio' }),
  );
  expect(host.textContent).not.toContain('revoke only');
});

it('offers to open a machine that does not support batch editing', async () => {
  const onOpenMachine = vi.fn();
  const mcp = {
    ...api,
    state: { policy: { ...api.state.policy, batchEdits: undefined } },
  } as never;
  await render(props({ mcp, machineName: 'Studio', machineId: 'studio', onOpenMachine }));
  expect(tabs()).toHaveLength(0);
  expect(host.textContent).toContain('Update Conduit on Studio');
  await act(async () => host.querySelector('button')?.click());
  expect(onOpenMachine).toHaveBeenCalledOnce();
});
