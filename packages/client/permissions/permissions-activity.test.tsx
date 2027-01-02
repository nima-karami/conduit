// @vitest-environment jsdom

import '../components/loading-dom.testing';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import {
  expectNoMachineAddresses,
  remoteHandle,
  remoteMachine,
} from '../../../test/helpers/displayed-handles';
import type { ActivityEntry } from '../../workspace/conduit-mcp/activity-log';
import type { BackHandler } from '../agent-setup/mcp-section';
import { PermissionsActivity } from './permissions-activity';

it('queries the scoped activity and opens recorded facts by keyboard', async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const row: ActivityEntry = {
    v: 1,
    id: '1',
    at: '2026-11-17T00:00:00.000Z',
    lane: 'observed',
    principal: { handle: remoteHandle, sessionId: 's1', machineId: remoteMachine },
    cli: 'claude',
    action: 'open_file',
    target: '/a',
    summary: null,
    decision: null,
    decidedBy: 'cli',
    outcome: 'ok',
    durationMs: 4,
    requestId: null,
    count: null,
  };
  const getActivity = vi.fn(async () => ({
    rows: [row, { ...row, id: '2' }],
    next: 'cursor',
    writable: true,
    error: null,
  }));
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  await act(async () =>
    root.render(
      <PermissionsActivity
        sessionId="s1"
        sessions={[{ id: 's1', name: 'Session One' }]}
        machines={[{ id: remoteMachine, name: 'Tower' }]}
        getActivity={getActivity}
      />,
    ),
  );
  expect(host.querySelector('section[aria-label="Permissions Activity"]')).not.toBeNull();
  expect(host.querySelector('main')).toBeNull();
  expect(getActivity).toHaveBeenCalledWith(expect.objectContaining({ sessionId: 's1', limit: 50 }));
  expect(host.textContent).toContain('Session One');
  expect(host.textContent).toContain('reader-7 · Tower');
  expectNoMachineAddresses(host);
  const buttons = [...host.querySelectorAll<HTMLButtonElement>('tbody button')];
  await act(async () => {
    buttons[0].focus();
    buttons[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
  });
  expect(document.activeElement).toBe(buttons[1]);
  await act(async () => buttons[1].click());
  const details = host.querySelector('aside');
  expect(details?.textContent).toContain('observed CLI action');
  expectNoMachineAddresses(host);
  expect(details?.textContent).toContain('open_file');
  expect(details?.textContent).toContain('/a');
  expect(details?.textContent).toContain('Observed');
  expect(details?.textContent).toContain('4 ms');
  expect(details?.textContent).not.toContain('How Conduit decided');
  expect(document.activeElement).toBe(details?.querySelector('h2'));
  await act(async () => details?.querySelector('button')?.click());
  expect(document.activeElement).toBe(buttons[1]);
  const more = [...host.querySelectorAll('button')].find((b) => b.textContent === 'Load more');
  await act(async () => more?.click());
  expect(getActivity).toHaveBeenLastCalledWith(expect.objectContaining({ before: 'cursor' }));
  await act(async () => root.unmount());
  host.remove();
});

it('a registered back handler closes the Why panel and reports the step consumed, then reports nothing left', async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const row: ActivityEntry = {
    v: 1,
    id: '1',
    at: '2026-11-17T00:00:00.000Z',
    lane: 'observed',
    principal: { handle: 'agent', sessionId: 's1', machineId: null },
    cli: 'claude',
    action: 'open_file',
    target: '/a',
    summary: null,
    decision: null,
    decidedBy: 'cli',
    outcome: 'ok',
    durationMs: 4,
    requestId: null,
    count: null,
  };
  const getActivity = vi.fn(async () => ({ rows: [row], next: null, writable: true, error: null }));
  let handler: BackHandler | null = null;
  const registerBack = (next: BackHandler | null) => {
    handler = next;
  };
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  await act(async () =>
    root.render(<PermissionsActivity getActivity={getActivity} registerBack={registerBack} />),
  );
  await act(async () => host.querySelector<HTMLButtonElement>('tbody button')?.click());
  expect(host.querySelector('aside')).not.toBeNull();
  let first: boolean | undefined;
  await act(async () => {
    first = (handler as BackHandler | null)?.();
  });
  expect(first).toBe(true);
  expect(host.querySelector('aside')).toBeNull();
  expect((handler as BackHandler | null)?.() ?? false).toBe(false);
  await act(async () => root.unmount());
  expect(handler).toBeNull();
  host.remove();
});
