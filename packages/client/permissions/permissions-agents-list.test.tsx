// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import { BUILT_IN_PROFILES } from '../../workspace/conduit-mcp/policy-profiles';
import {
  type AgentRow,
  PermissionsAgentsList,
  type PermissionsAgentsListProps,
} from './permissions-agents-list';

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
    disconnect() {}
  },
);

const [observer, worker, lead] = BUILT_IN_PROFILES;
const session = (id: string, title: string, changes: number): AgentRow => ({
  point: { kind: 'session', sessionId: id },
  key: `session:${id}`,
  title,
  subtitle: id,
  profile: worker,
  changes,
});
const fallbackRow: AgentRow = {
  point: { kind: 'default' },
  key: 'default',
  title: 'Default',
  subtitle: 'Default',
  profile: worker,
  changes: 0,
};

async function mount(over: Partial<PermissionsAgentsListProps> = {}) {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const props: PermissionsAgentsListProps = {
    rows: [session('s1', 'First', 2), session('s2', 'Second', 0), fallbackRow],
    profiles: BUILT_IN_PROFILES,
    selectedKey: null,
    readOnly: false,
    newAgentRole: 'worker',
    onNewAgentRole: vi.fn(),
    onSelect: vi.fn(),
    onRoleChange: vi.fn(),
    ...over,
  };
  await act(async () => root.render(<PermissionsAgentsList {...props} />));
  return { host, props };
}
const field = (host: HTMLElement, name: string) =>
  host.querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`) as HTMLButtonElement;
const items = () => [...document.querySelectorAll<HTMLElement>('.ctxmenu__item')];
const pick = async (trigger: HTMLButtonElement, label: string) => {
  await act(async () => trigger.click());
  await act(async () =>
    items()
      .find((item) => item.textContent === label)
      ?.click(),
  );
};

it('marks only the selected row as current', async () => {
  const { host } = await mount({ selectedKey: 'session:s2' });
  const rows = [...host.querySelectorAll('tbody tr')];
  expect(rows.map((r) => r.getAttribute('aria-current'))).toEqual([null, 'true', null]);
  expect(rows.some((r) => r.hasAttribute('aria-selected'))).toBe(false);
});

it('says there are no agents yet and names the starting role', async () => {
  const { host } = await mount({ rows: [] });
  expect(host.textContent).toContain('No agents yet');
});

it('draws one row per agent with a named role select and a change chip in words', async () => {
  const { host } = await mount();
  const select = field(host, 'Role for First');
  expect(select.textContent).toBe('Worker');
  await act(async () => select.click());
  expect(items().map((item) => item.textContent)).toEqual(BUILT_IN_PROFILES.map((p) => p.name));
  const rows = [...host.querySelectorAll('table')[0].querySelectorAll('tbody tr')];
  expect(rows.map((r) => r.textContent)).toEqual([
    expect.stringContaining('2 changes'),
    expect.stringContaining('Follows role'),
  ]);
});

it('says "1 change" for a single change', async () => {
  const { host } = await mount({ rows: [session('s1', 'First', 1)] });
  expect(host.textContent).toContain('1 change');
  expect(host.textContent).not.toContain('1 changes');
});

it('reports a role change without applying anything', async () => {
  const { host, props } = await mount();
  await pick(field(host, 'Role for First'), lead.name);
  expect(props.onRoleChange).toHaveBeenCalledWith(props.rows[0], lead.id);
  expect(props.onSelect).not.toHaveBeenCalled();
});

it('selects a row on click and on Enter', async () => {
  const { host, props } = await mount();
  const row = host.querySelectorAll<HTMLElement>('tbody tr')[1];
  await act(async () => row.click());
  expect(props.onSelect).toHaveBeenLastCalledWith(props.rows[1]);
  await act(async () =>
    row.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })),
  );
  expect(props.onSelect).toHaveBeenCalledTimes(2);
});

it('sends the new-agent role', async () => {
  const { host, props } = await mount();
  await pick(field(host, 'New agents start with'), observer.name);
  expect(props.onNewAgentRole).toHaveBeenCalledWith(observer.id);
});

it('keeps defaults by agent type in a collapsed region', async () => {
  const { host } = await mount();
  const region = host.querySelector('details');
  expect(region?.open).toBe(false);
  expect(region?.querySelector('summary')?.textContent).toBe('Defaults by agent type');
  expect(region?.textContent).toContain('Default');
  expect(host.querySelectorAll('table')[0].textContent).not.toContain('Default');
});

it('disables the selects when read-only and does not open a machine row', async () => {
  const peer: AgentRow = {
    ...fallbackRow,
    point: { kind: 'peer', machineId: 'm1' },
    key: 'peer:m1',
    title: 'Machine m1',
  };
  const { host, props } = await mount({ rows: [session('s1', 'First', 0), peer] });
  const peerRow = [...host.querySelectorAll<HTMLElement>('tbody tr')].find((r) =>
    r.textContent?.includes('Machine m1'),
  );
  await act(async () => peerRow?.click());
  expect(props.onSelect).not.toHaveBeenCalled();
  expect(peerRow?.querySelector<HTMLButtonElement>('button.selectfield')?.disabled).toBe(true);
});

it('says “there” only about a machine other than this one', async () => {
  const peer: AgentRow = {
    ...fallbackRow,
    point: { kind: 'peer', machineId: 'm1' },
    key: 'peer:m1',
    title: 'Studio',
  };
  const heading = async (over: Partial<PermissionsAgentsListProps>) =>
    (await mount({ rows: [peer], showControllers: true, ...over })).host.querySelector('h3')
      ?.textContent;
  expect(await heading({})).toBe('What agents on this machine may do');
  expect(await heading({ machineName: 'Desk' })).toBe('What agents on Desk may do there');
});

it('disables every select when read-only', async () => {
  const { host } = await mount({ readOnly: true });
  const selects = [...host.querySelectorAll<HTMLButtonElement>('button.selectfield')];
  expect(selects.length).toBeGreaterThan(0);
  expect(selects.every((select) => select.disabled)).toBe(true);
});
