// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import type { ConfigReply, RemoteSettings } from '../../src/contracts/machine-config';
import { DEFAULT_SETTINGS } from '../../src/settings';
import { SettingsProvider } from '../../webview/settings';
import {
  type SettingsTarget,
  SettingsTargetProvider,
  useSettingsTarget,
  useSettingsTargetDetail,
} from '../../webview/settings-target';

const { request, machine } = vi.hoisted(() => ({
  request: vi.fn(),
  machine: { machine_id: 'remote', machine: 'Laptop', state: 'up' },
}));
vi.mock('../../webview/host-request', () => ({ requestHost: request }));
vi.mock('../../webview/network-store', () => ({
  useNetworkState: () => ({ machines: [machine] }),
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

async function mount() {
  root ??= createRoot(document.body.appendChild(document.createElement('div')));
  await act(async () =>
    root?.render(
      <SettingsProvider>
        <SettingsTargetProvider machineId="remote">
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
