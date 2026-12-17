// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import type { ConfigReply, RemoteSettings } from '../../src/contracts/machine-config';
import type { HostToWebview, WebviewToHost } from '../../src/protocol';
import { DEFAULT_SETTINGS } from '../../src/settings';
import { SettingsProvider } from '../../webview/settings';
import {
  type SettingsTarget,
  SettingsTargetProvider,
  useSettingsTarget,
  useSettingsTargetDetail,
} from '../../webview/settings-target';

const { request, machine, otherMachine, unreadMachine, listeners } = vi.hoisted(() => ({
  request: vi.fn(),
  machine: { machine_id: 'remote', machine: 'Laptop', state: 'up' },
  otherMachine: { machine_id: 'other', machine: 'Desktop', state: 'up' },
  unreadMachine: { machine_id: 'unread', machine: 'Server', state: 'up' },
  listeners: new Set<(message: HostToWebview) => void>(),
}));
vi.mock('../../webview/host-request', () => ({ requestHost: request }));
vi.mock('../../webview/network-store', () => ({
  useNetworkState: () => ({ machines: [machine, otherMachine, unreadMachine] }),
}));

vi.mock('../../webview/bridge', async (load) => ({
  ...(await load<typeof import('../../webview/bridge')>()),
  subscribe(listener: (message: HostToWebview) => void) {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
}));

let root: Root | undefined;
let target: SettingsTarget;
let detail: ReturnType<typeof useSettingsTargetDetail>;
function Probe() {
  target = useSettingsTarget();
  detail = useSettingsTargetDetail();
  return null;
}

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});
afterEach(async () => {
  if (root) await act(async () => root?.unmount());
  root = undefined;
  document.body.replaceChildren();
  request.mockReset();
  machine.state = 'up';
  unreadMachine.state = 'up';
});

const view = (rev: string, patch: Partial<RemoteSettings> = {}): ConfigReply => ({
  ok: true,
  result: { op: 'settings', rev, values: { ...DEFAULT_SETTINGS, ...patch } },
});
const stale = (rev: string, patch: Partial<RemoteSettings>): ConfigReply => ({
  ok: false,
  error: 'stale',
  message: 'Changed',
  current: { op: 'settings', rev, values: { ...DEFAULT_SETTINGS, ...patch } },
});
const reply = (result: ConfigReply) => ({ type: 'remote:configResult', requestId: 1, result });

async function mount(machineId = 'remote') {
  root ??= createRoot(document.body.appendChild(document.createElement('div')));
  await act(async () =>
    root?.render(
      <SettingsProvider>
        <SettingsTargetProvider machineId={machineId}>
          <Probe />
        </SettingsTargetProvider>
      </SettingsProvider>,
    ),
  );
}

it('loads the selected machine and publishes values returned by a save', async () => {
  request
    .mockResolvedValueOnce(reply(view('one')))
    .mockResolvedValueOnce(reply(view('two', { autoResume: 'off' })));
  await mount();
  expect(target.machine?.name).toBe('Laptop');
  await act(async () => target.set('autoResume', 'off'));
  expect(target.values.autoResume).toBe('off');
  expect(target.status('autoResume')).toBe('idle');
});

it('retries once after a change to a different key', async () => {
  request
    .mockResolvedValueOnce(reply(view('one')))
    .mockResolvedValueOnce(reply(stale('two', { trackCwd: false })))
    .mockResolvedValueOnce(reply(view('three', { trackCwd: false, autoResume: 'off' })));
  await mount();
  await act(async () => target.set('autoResume', 'off'));
  expect(target.values).toMatchObject({ trackCwd: false, autoResume: 'off' });
  const requests = request.mock.calls.map(([create]) => create(1).op);
  expect(requests).toEqual([
    { op: 'settings.get' },
    { op: 'settings.set', baseRev: 'one', patch: { autoResume: 'off' }, confirmed: [] },
    { op: 'settings.set', baseRev: 'two', patch: { autoResume: 'off' }, confirmed: [] },
  ]);
});

it('keeps a conflict on the same key until the user accepts the server value', async () => {
  request
    .mockResolvedValueOnce(reply(view('one')))
    .mockResolvedValueOnce(reply(stale('two', { autoResume: 'ask' })));
  await mount();
  await act(async () => target.set('autoResume', 'off'));
  expect(target.status('autoResume')).toBe('stale');
  expect(target.values.autoResume).toBe('ask');
  await act(async () => target.useTheirs('autoResume'));
  expect(target.status('autoResume')).toBe('idle');
  expect(request).toHaveBeenCalledTimes(2);
});

it('leaves the previous value when the confirmation is canceled', async () => {
  const needsConfirmation = reply({
    ok: false,
    error: 'needs_confirmation',
    message: 'Confirm',
    consequences: ['agents_lose_access'],
  });
  request.mockResolvedValueOnce(reply(view('one', { conduitMcp: true })));
  request.mockResolvedValueOnce(needsConfirmation);
  await mount();
  await act(async () => target.set('conduitMcp', false));
  expect(document.querySelector('[role="alertdialog"]')?.textContent).toContain('Laptop');
  const button = [...document.querySelectorAll('button')].find(
    (item) => item.textContent === 'Cancel',
  );
  await act(async () => button?.click());
  expect(target.values.conduitMcp).toBe(true);
  expect(target.status('conduitMcp')).toBe('idle');
  expect(request).toHaveBeenCalledTimes(2);
});

it('re-reads after a failed write and detects that it already landed', async () => {
  request
    .mockResolvedValueOnce(reply(view('one')))
    .mockResolvedValueOnce(reply({ ok: false, error: 'no_answer', message: 'Timed out' }))
    .mockResolvedValueOnce(reply(view('two', { autoResume: 'off' })));
  await mount();
  await act(async () => target.set('autoResume', 'off'));
  expect(target.status('autoResume')).toBe('failed');
  expect(detail.error('autoResume')).toBe('Timed out');
  await act(async () => target.retry('autoResume'));
  expect(target.status('autoResume')).toBe('idle');
  expect(target.values.autoResume).toBe('off');
  expect(request).toHaveBeenCalledTimes(3);
});

it('keeps the last value read-only when the current link drops', async () => {
  request.mockResolvedValueOnce(reply(view('one', { autoResume: 'ask' })));
  await mount();
  machine.state = 'down';
  await mount();
  expect(target.state.kind).toBe('readonly');
  expect(target.values.autoResume).toBe('ask');
  await act(async () => target.set('autoResume', 'off'));
  expect(request).toHaveBeenCalledTimes(1);
});

function delayed() {
  let resolve!: (value: ReturnType<typeof reply>) => void;
  const pending = new Promise<ReturnType<typeof reply>>((settle) => {
    resolve = settle;
  });
  return { pending, resolve };
}

function changed(rev: string) {
  for (const listener of listeners)
    listener({ type: 'remote:configChanged', machineId: 'remote', revs: { settings: rev } });
}

it('ignores an old machine’s late read without adding it to the offline cache', async () => {
  const slow = delayed();
  request.mockReturnValueOnce(slow.pending);
  request.mockResolvedValueOnce(reply(view('desktop-rev')));
  await mount('unread');
  await mount('other');
  await act(async () => slow.resolve(reply(view('late-server', { autoResume: 'off' }))));
  expect(target.machine?.name).toBe('Desktop');
  unreadMachine.state = 'down';
  await mount('unread');
  expect(target.state.kind).toBe('readonly');
  expect(detail.hasValues).toBe(false);
});

it('keeps a late save from the previous machine out of this machine’s values and revision', async () => {
  const slow = delayed();
  request.mockImplementation((send: (requestId: number) => WebviewToHost) => {
    const message = send(1);
    if (message.type !== 'remote:config') throw new Error('Unexpected request');
    if (message.machineId === 'remote' && message.op.op === 'settings.set') return slow.pending;
    const result =
      message.machineId === 'remote'
        ? view('laptop-rev')
        : view('desktop-rev', { autoResume: 'ask' });
    return Promise.resolve(reply(result));
  });
  await mount();
  await act(async () => target.set('autoResume', 'off'));
  await mount('other');
  await act(async () => slow.resolve(reply(view('laptop-saved', { autoResume: 'off' }))));
  expect(target.machine?.name).toBe('Desktop');
  expect(target.values.autoResume).toBe('ask');
  request.mockResolvedValueOnce(reply(view('desktop-saved')));
  await act(async () => target.set('autoResume', 'on'));
  expect(request.mock.calls.at(-1)?.[0](7)).toMatchObject({
    machineId: 'other',
    op: { op: 'settings.set', baseRev: 'desktop-rev', patch: { autoResume: 'on' } },
  });
});

it('discards an earlier refresh and defers new change reads until the save settles', async () => {
  const read = delayed();
  const save = delayed();
  request.mockResolvedValueOnce(reply(view('one')));
  request.mockReturnValueOnce(read.pending);
  request.mockReturnValueOnce(save.pending);
  request.mockResolvedValueOnce(reply(view('three', { autoResume: 'off', trackCwd: false })));
  await mount();
  await act(async () => changed('old-refresh'));
  expect(request).toHaveBeenCalledTimes(2);
  await act(async () => target.set('autoResume', 'off'));
  await act(async () => changed('three'));
  await act(async () => read.resolve(reply(view('old-refresh', { autoResume: 'ask' }))));
  expect(request).toHaveBeenCalledTimes(3);
  expect(target.values.autoResume).toBe('on');
  expect(target.status('autoResume')).toBe('saving');
  await act(async () => save.resolve(reply(view('two', { autoResume: 'off' }))));
  expect(request).toHaveBeenCalledTimes(4);
  expect(target.values).toMatchObject({ autoResume: 'off', trackCwd: false });
  expect(target.status('autoResume')).toBe('idle');
});
