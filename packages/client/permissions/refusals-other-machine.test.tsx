// @vitest-environment jsdom
import '../components/loading-dom.testing';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { qualify } from '../../workspace/contracts/machine-id';
import type { HostToWebview } from '../../workspace/protocol';
import { MACHINES } from '../dashboard/network.fake';
import { PermissionsActivity } from './permissions-activity';
import { usePermissionRefusals } from './use-permission-refusals';

const { listeners } = vi.hoisted(() => ({
  listeners: new Set<(message: HostToWebview) => void>(),
}));
vi.mock('../bridge', () => ({
  subscribe: (listener: (message: HostToWebview) => void) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
}));

const at = '2026-12-01T00:00:00.000Z';
const refuse = (machine: string | null) =>
  act(async () => {
    for (const listener of listeners)
      listener({
        type: 'mcp:activityRecorded',
        generation: 1,
        sessionId: qualify(machine, 's1'),
        id: 'row',
        at,
        tool: 'close_session',
        outcome: 'denied',
      });
    await vi.advanceTimersByTimeAsync(300);
  });

let root: Root;
let host: HTMLElement;
beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.useFakeTimers();
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.useRealTimers();
});

it('says a refusal at the session on the machine that refused, and leads to it there', async () => {
  const openActivity = vi.fn();
  const runtime = { generation: 1, spawn: 'live', reportedStatus: null, lastSize: null } as const;
  const sessions = [null, MACHINES.mac].map((machine) => ({
    id: qualify(machine, 's1'),
    name: 'One',
    runtime,
  }));
  function Example() {
    const { refusalsBySession, openRefusal } = usePermissionRefusals(sessions, openActivity);
    return Object.entries(refusalsBySession).map(([id, { latest }]) => (
      <button key={id} type="button" onClick={() => openRefusal(id, latest)}>
        {id}
      </button>
    ));
  }
  await act(async () => root.render(<Example />));
  await refuse(MACHINES.mac);
  const far = qualify(MACHINES.mac, 's1');
  expect([...host.querySelectorAll('button')].map((item) => item.textContent)).toEqual([far]);
  await act(async () => host.querySelector('button')?.click());
  expect(openActivity).toHaveBeenCalledWith({ sessionId: far, item: { id: 'row', at } });
});

it.each([
  ['another machine', MACHINES.mac, MACHINES.mac, 2],
  ['another machine, for one elsewhere', MACHINES.mac, MACHINES.workstation, 1],
  ['another machine, for one here', MACHINES.mac, null, 1],
  ['this computer', undefined, null, 2],
  ['this computer, for one elsewhere', undefined, MACHINES.mac, 1],
])('loads the open Activity of %s again', async (_, runsOn, from, reads) => {
  const getActivity = vi.fn(async () => ({ rows: [], next: null, writable: true, error: null }));
  for (const sessionId of ['s1', undefined]) {
    getActivity.mockClear();
    await act(async () =>
      root.render(
        <PermissionsActivity
          key={sessionId ?? 'all'}
          sessionId={sessionId}
          runsOn={runsOn}
          getActivity={getActivity}
        />,
      ),
    );
    await refuse(from);
    expect(getActivity).toHaveBeenCalledTimes(reads);
  }
});
