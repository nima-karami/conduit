// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { qualify } from '../../workspace/contracts/machine-id';
import type { HostToWebview, WebviewToHost } from '../../workspace/protocol';
import { MACHINES } from '../dashboard/network.fake';
import { machineStatus } from '../host/machine-store';
import { ApprovalCard } from './approval-card';

const bridge = vi.hoisted(() => ({
  listeners: new Set<(message: HostToWebview, machine?: string | null) => void>(),
  post: vi.fn<(message: WebviewToHost) => void>(),
}));
vi.mock('../bridge', async (original) => ({
  ...(await original<typeof import('../bridge')>()),
  subscribe: (listener: (message: HostToWebview) => void) => {
    bridge.listeners.add(listener);
    return () => bridge.listeners.delete(listener);
  },
  post: bridge.post,
}));

const machine = MACHINES.mac;
const askId = qualify(machine, 'ask-1');
const emit = (message: HostToWebview) =>
  act(async () => {
    for (const listener of bridge.listeners) listener(message, machine);
  });
const ask = (id = askId, grantable = true) =>
  emit({
    type: 'mcp:ask',
    askId: id,
    callerSessionId: qualify(machine, 'one'),
    callerHandle: 'claude-1',
    tool: 'focus_session',
    summary: { tool: 'focus_session', target: 'claude-2' },
    args: {},
    source: 'session',
    grantable,
  });
const labels = () =>
  [...document.querySelectorAll<HTMLButtonElement>('.askcard__actions button')].map(
    (button) => button.textContent,
  );
const press = (label: string) =>
  act(async () =>
    [...document.querySelectorAll<HTMLButtonElement>('.askcard__actions button')]
      .find((button) => button.textContent === label)
      ?.click(),
  );
const answers = () =>
  bridge.post.mock.calls.map(([message]) => message).filter(({ type }) => type === 'mcp:askAnswer');

let root: Root;
beforeEach(async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.useFakeTimers();
  bridge.post.mockClear();
  root = createRoot(document.body.appendChild(document.createElement('div')));
  await act(async () => root.render(<ApprovalCard announce={() => {}} />));
});
afterEach(async () => {
  await emit({ type: 'mcp:asksSnapshot', asks: [] });
  await act(async () => root.unmount());
  document.body.innerHTML = '';
  vi.useRealTimers();
});

it.each([
  ['Allow once', 'approve'],
  ['Deny', 'deny'],
  ['Always for this session', 'always'],
])('answers a question of another machine with %s', async (label, answer) => {
  await ask();
  expect(labels()).toEqual(['Deny', 'Allow once', 'Always for this session']);
  expect(document.querySelector('.askcard')?.textContent).not.toMatch(/permission options/);
  await press(label);
  expect(answers()).toEqual([{ type: 'mcp:askAnswer', askId, answer }]);
  expect(document.querySelector('.askcard')).toBeNull();
});

it('offers no Always where the machine takes none', async () => {
  await ask(askId, false);
  expect(labels()).toEqual(['Deny', 'Allow once']);
});

it('can be answered only while its machine is reachable', async () => {
  await ask();
  await act(async () => machineStatus(machine, 'offline'));
  await press('Allow once');
  expect(answers()).toEqual([]);
  const buttons = [...document.querySelectorAll<HTMLButtonElement>('.askcard__actions button')];
  expect(buttons.map((button) => button.disabled)).toEqual([true, true, true]);
});

it('ignores a press meant for the question that just left', async () => {
  const second = qualify(machine, 'ask-2');
  await ask();
  await ask(second);
  await press('Allow once');
  await press('Allow once');
  expect(answers()).toHaveLength(1);
  await act(async () => vi.advanceTimersByTimeAsync(400));
  await press('Allow once');
  expect(answers()).toHaveLength(2);
});

it('gives focus back after the last answer, and keeps it on the card before that', async () => {
  const before = document.body.appendChild(document.createElement('button'));
  before.focus();
  await ask();
  await ask(qualify(machine, 'ask-2'));
  const { requestAskFocus } = await import('./mcp-ask-store');
  await act(async () => requestAskFocus());
  await press('Deny');
  expect(document.activeElement).toBe(document.querySelector('.askcard'));
  await act(async () => vi.advanceTimersByTimeAsync(400));
  await press('Deny');
  expect(document.activeElement).toBe(before);
});
