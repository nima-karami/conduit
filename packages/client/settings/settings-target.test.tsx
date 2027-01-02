// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import { emptyPolicyUi } from '../../workspace/conduit-mcp/ui-types';
import type {
  ConfigOp,
  ConfigReply,
  RemoteSettings,
} from '../../workspace/contracts/machine-config';
import type { PermissionReply } from '../../workspace/contracts/machine-permissions';
import type { HostToWebview } from '../../workspace/protocol';
import { DEFAULT_SETTINGS } from '../../workspace/settings';
import { demoDirectory } from '../dashboard/network.fake';
import { NetworkStoreContext } from '../shell/seams';
import { createSignedOutNetwork } from '../shell/signed-out-network';
import { SettingsProvider } from './settings';
import {
  type SettingsTarget,
  SettingsTargetProvider,
  useSettingsTarget,
  useSettingsTargetDetail,
} from './settings-target';

const { request, listeners, permissions } = vi.hoisted(() => ({
  request: vi.fn(),
  permissions: vi.fn(
    async (_on: string, _op: unknown): Promise<PermissionReply> => ({
      ok: true,
      result: { op: 'native', sessions: {}, rev: 'n1' },
    }),
  ),
  listeners: new Set<(message: HostToWebview, machine: string | null) => void>(),
}));
const machine = { id: 'remote', name: 'Laptop', online: true };
const otherMachine = { id: 'other', name: 'Desktop', online: true };
const unreadMachine = { id: 'unread', name: 'Server', online: true };

vi.mock('../bridge', async (load) => ({
  ...(await load<typeof import('../bridge')>()),
  callsOn: (on: string) => ({
    permissions: (op: unknown) => permissions(on, op),
    config: (op: ConfigOp) => request(on, op),
  }),
  subscribe(listener: (message: HostToWebview, machine: string | null) => void) {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
}));

let gone = false;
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
  vi.useRealTimers();
  root = undefined;
  document.body.replaceChildren();
  request.mockReset();
  permissions.mockClear();
  gone = false;
  machine.online = true;
  unreadMachine.online = true;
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
const reply = (result: ConfigReply) => result;
const unreachable = {
  ok: false,
  error: 'peer_unreachable',
  message: 'The machine is offline',
} as const;

async function mount(machineId = 'remote', loadMcp = false) {
  const [mine] = demoDirectory.machines;
  const directory = {
    ...demoDirectory,
    machines: (gone ? [otherMachine] : [machine, otherMachine, unreadMachine]).map((entry) => ({
      ...mine,
      ...entry,
    })),
  } as typeof demoDirectory;
  root ??= createRoot(document.body.appendChild(document.createElement('div')));
  await act(async () =>
    root?.render(
      <NetworkStoreContext value={{ ...createSignedOutNetwork(), directory: () => directory }}>
        <SettingsProvider>
          <SettingsTargetProvider loadMcp={loadMcp} machineId={machineId}>
            <Probe />
          </SettingsTargetProvider>
        </SettingsProvider>
      </NetworkStoreContext>,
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
  const requests = request.mock.calls.map(([, op]) => op);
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
  machine.online = false;
  await mount();
  expect(target.state.kind).toBe('readonly');
  expect(target.values.autoResume).toBe('ask');
  await act(async () => target.set('autoResume', 'off'));
  expect(request).toHaveBeenCalledTimes(1);
});

it('retries settings when directory presence returns before the route can open', async () => {
  vi.useFakeTimers();
  request
    .mockResolvedValueOnce(view('one', { autoResume: 'ask' }))
    .mockResolvedValueOnce(unreachable)
    .mockResolvedValueOnce(view('two', { autoResume: 'off' }));
  await mount();
  machine.online = false;
  await mount();
  machine.online = true;
  await mount();

  expect(target.state.kind).toBe('loading');
  expect(target.values.autoResume).toBe('ask');
  await act(async () => target.set('autoResume', 'off'));
  expect(request).toHaveBeenCalledTimes(2);

  await act(async () => vi.advanceTimersByTimeAsync(1000));
  expect(target.state.kind).toBe('ready');
  expect(target.values.autoResume).toBe('off');
  expect(request).toHaveBeenCalledTimes(3);
  expect(request).toHaveBeenLastCalledWith('remote', { op: 'settings.get' });
});

it.each(['Try again', 'when presence returns'])(
  'starts a new settings read series after the retries run out %s',
  async (restart) => {
    vi.useFakeTimers();
    request.mockResolvedValue(unreachable);
    await mount();
    await act(async () => vi.advanceTimersByTimeAsync(30_000));
    expect(target.state.kind).toBe('failed');
    expect(request).toHaveBeenCalledTimes(6);

    request.mockResolvedValueOnce(unreachable).mockResolvedValue(view('recovered'));
    if (restart === 'Try again') await act(async () => target.reload());
    else {
      machine.online = false;
      await mount();
      machine.online = true;
      await mount();
    }
    expect(target.state.kind).toBe('loading');
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    expect(target.state.kind).toBe('ready');
    expect(request).toHaveBeenCalledTimes(8);
  },
);

it('stops retrying after leaving Settings', async () => {
  vi.useFakeTimers();
  request.mockResolvedValue(unreachable);
  await mount();
  expect(target.state.kind).toBe('loading');
  await act(async () => root?.unmount());
  root = undefined;
  await act(async () => vi.advanceTimersByTimeAsync(30_000));
  expect(request).toHaveBeenCalledTimes(1);
});

function delayed() {
  let resolve!: (value: ReturnType<typeof reply>) => void;
  const pending = new Promise<ReturnType<typeof reply>>((settle) => {
    resolve = settle;
  });
  return { pending, resolve };
}

it('ignores an old machine’s reply from a retry after switching machines', async () => {
  vi.useFakeTimers();
  const late = delayed();
  request
    .mockResolvedValueOnce(unreachable)
    .mockReturnValueOnce(late.pending)
    .mockResolvedValueOnce(view('desktop', { autoResume: 'on' }));
  await mount();
  await act(async () => vi.advanceTimersByTimeAsync(1000));
  expect(request).toHaveBeenCalledTimes(2);
  await mount('other');
  await act(async () => late.resolve(view('late', { autoResume: 'off' })));
  expect(target.machine?.name).toBe('Desktop');
  expect(target.values.autoResume).toBe('on');
});

function changed(rev: string) {
  for (const listener of listeners)
    listener({ type: 'config:changed', revs: { settings: rev } }, 'remote');
}

it('another machine’s change is not this one’s', async () => {
  request.mockResolvedValue(reply(view('one')));
  await mount();
  for (const listener of listeners)
    listener({ type: 'config:changed', revs: { settings: 'two' } }, 'other');
  expect(request).toHaveBeenCalledTimes(1);
  await act(async () => changed('two'));
  expect(request).toHaveBeenCalledTimes(2);
});

it('ignores an old machine’s late read without adding it to the offline cache', async () => {
  const slow = delayed();
  request.mockReturnValueOnce(slow.pending);
  request.mockResolvedValueOnce(reply(view('desktop-rev')));
  await mount('unread');
  await mount('other');
  await act(async () => slow.resolve(reply(view('late-server', { autoResume: 'off' }))));
  expect(target.machine?.name).toBe('Desktop');
  unreadMachine.online = false;
  await mount('unread');
  expect(target.state.kind).toBe('readonly');
  expect(detail.hasValues).toBe(false);
});

it('keeps a late save from the previous machine out of this machine’s values and revision', async () => {
  const slow = delayed();
  request.mockImplementation((on: string, op: ConfigOp) => {
    if (on === 'remote' && op.op === 'settings.set') return slow.pending;
    const result =
      on === 'remote' ? view('laptop-rev') : view('desktop-rev', { autoResume: 'ask' });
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
  expect(request.mock.calls.at(-1)).toEqual([
    'other',
    expect.objectContaining({
      op: 'settings.set',
      baseRev: 'desktop-rev',
      patch: { autoResume: 'on' },
    }),
  ]);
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

function rulesHost() {
  const box = { rev: 'rules-1', answer: null as ConfigReply | null };
  request.mockImplementation(async (_, op: ConfigOp): Promise<ConfigReply> => {
    if (op.op === 'settings.get') return view('one');
    if (op.op === 'policy.get' || op.op === 'policy.set')
      return (
        box.answer ?? { ok: true, result: { op: 'policy', rev: box.rev, policy: emptyPolicyUi() } }
      );
    if (op.op === 'sessionRules.get')
      return {
        ok: true,
        result: { op: 'sessionRules', rev: 'sessions-1', rows: [], spaces: [], controllers: [] },
      };
    return { ok: false, error: 'unavailable', message: 'Not here' };
  });
  return box;
}
const policyChanged = (from: string) => {
  for (const listener of listeners)
    listener({ type: 'config:changed', revs: { policy: 'new' } }, from);
};

it('recovers policy and native permissions reads after the route briefly refuses them', async () => {
  vi.useFakeTimers();
  const box = rulesHost();
  box.rev = 'recovered';
  request.mockResolvedValueOnce(view('one')).mockResolvedValueOnce(unreachable);
  permissions.mockResolvedValueOnce(unreachable);
  await mount('remote', true);
  expect(permissions).toHaveBeenCalledTimes(1);
  await act(async () => vi.advanceTimersByTimeAsync(1000));
  expect(permissions).toHaveBeenCalledTimes(2);
  expect(request.mock.calls.filter(([, op]) => op.op === 'policy.get')).toHaveLength(2);
  expect(target.mcp.portableToken).toBe('recovered');
});

it('reads the permissions again when that machine changes them, and keeps the last ones offline', async () => {
  const box = rulesHost();
  await mount('remote', true);
  expect(target.mcp.portableToken).toBe('rules-1');
  box.rev = 'rules-2';
  await act(async () => policyChanged('other'));
  expect(target.mcp.portableToken).toBe('rules-1');
  await act(async () => policyChanged('remote'));
  expect(target.mcp.portableToken).toBe('rules-2');
  expect(target.mcp.state?.policy.readOnly).toBe(false);

  await act(async () => root?.unmount());
  root = undefined;
  machine.online = false;
  await mount('remote', true);
  expect(target.mcp.portableToken).toBe('rules-2');
  expect(target.mcp.state?.policy.readOnly).toBe(true);
});

it('keeps the newest permissions when an earlier read answers last', async () => {
  const box = rulesHost();
  await mount('remote', true);
  const slow = delayed();
  const answer = request.getMockImplementation();
  request.mockImplementation((on: string, op: ConfigOp) =>
    op.op === 'policy.get' && box.rev === 'rules-1' ? slow.pending : answer?.(on, op),
  );
  await act(async () => policyChanged('remote'));
  box.rev = 'rules-3';
  await act(async () => policyChanged('remote'));
  const old = { op: 'policy', rev: 'rules-2', policy: emptyPolicyUi() } as const;
  await act(async () => slow.resolve({ ok: true, result: old }));
  expect(target.mcp.portableToken).toBe('rules-3');
});

it('says why there are no permissions to show', async () => {
  const box = rulesHost();
  box.answer = { ok: false, error: 'unavailable', message: 'Configuration is unavailable.' };
  await mount('unread', true);
  expect(target.mcp.state).toBeNull();
  expect(detail.rulesProblem).toBe('Configuration is unavailable.');
});

it.each([
  ['Take access', true],
  ['Cancel', false],
] as const)('asks before running agents lose access: %s', async (label, saved) => {
  const box = rulesHost();
  await mount('remote', true);
  box.answer = {
    ok: false,
    error: 'needs_confirmation',
    message: 'Confirm',
    consequences: ['agents_lose_access'],
  };
  let result: unknown;
  await act(async () => {
    void target.mcp
      .saveAssignment({ kind: 'default' }, null, 'rules-1')
      .then((value) => (result = value));
  });
  expect(document.body.textContent).toContain('Agents running on Laptop can do less from now on.');
  box.answer = null;
  const button = [...document.querySelectorAll('button')].find((b) => b.textContent === label);
  await act(async () => button?.click());
  expect(result).toEqual(saved ? { ok: true } : { ok: false, error: 'canceled' });
  const sent = request.mock.calls.filter(([, op]) => op.op === 'policy.set');
  expect(sent.map(([, op]) => op.confirmed)).toEqual(saved ? [[], ['agents_lose_access']] : [[]]);
});

it('drops an open question and saves nothing once the machine is no longer there', async () => {
  request.mockResolvedValueOnce(reply(view('one', { conduitMcp: true }))).mockResolvedValue({
    ok: false,
    error: 'needs_confirmation',
    message: 'Confirm',
    consequences: ['agents_lose_access'],
  });
  await mount();
  await act(async () => target.set('conduitMcp', false));
  expect(document.querySelector('[role="alertdialog"]')).not.toBeNull();
  const asked = request.mock.calls.length;
  gone = true;
  await mount();
  expect(document.querySelector('[role="alertdialog"]')).toBeNull();
  expect(target.machine).toMatchObject({ machineId: 'remote', name: 'Laptop', state: 'revoked' });
  await act(async () => target.set('conduitMcp', false));
  await act(async () => target.reload());
  expect(await target.mcp.saveAssignment({ kind: 'default' }, null, 'one')).toEqual({
    ok: false,
    error: 'read-only',
  });
  expect(request).toHaveBeenCalledTimes(asked);
});

it.each(['policy', 'sessionRules'] as const)(
  'makes the rules read-only when %s can’t be read again, until it can',
  async (area) => {
    const box = rulesHost();
    await mount('remote', true);
    expect(detail.rulesProblem).toBeNull();
    const answer = request.getMockImplementation();
    let refused = true;
    request.mockImplementation((on: string, op: ConfigOp) =>
      refused && op.op === `${area}.get`
        ? Promise.resolve({ ok: false, error: 'refused', message: 'No access any more.' })
        : answer?.(on, op),
    );
    await act(async () => {
      for (const listener of listeners)
        listener({ type: 'config:changed', revs: { [area]: 'new' } }, 'remote');
    });
    expect(detail.rulesProblem).toBe('No access any more.');
    expect(target.mcp.state?.policy.readOnly).toBe(true);
    refused = false;
    box.rev = 'rules-2';
    await act(async () => detail.reloadRules?.());
    expect(detail.rulesProblem).toBeNull();
    expect(target.mcp.state?.policy.readOnly).toBe(false);
  },
);

it('doesn’t take a late save for the last read rules once the machine is away', async () => {
  rulesHost();
  await mount('remote', true);
  const slow = delayed();
  const answer = request.getMockImplementation();
  request.mockImplementation((on: string, op: ConfigOp) =>
    op.op === 'policy.set' ? slow.pending : answer?.(on, op),
  );
  await act(async () => {
    void target.mcp.saveAssignment({ kind: 'default' }, null, 'rules-1');
  });
  machine.online = false;
  await mount('remote', true);
  const late = { op: 'policy', rev: 'late', policy: emptyPolicyUi() } as const;
  await act(async () => slow.resolve({ ok: true, result: late }));
  expect(target.mcp.portableToken).toBe('rules-1');
});

it('asks nothing about a machine that went away before it answered', async () => {
  const slow = delayed();
  request
    .mockResolvedValueOnce(reply(view('one', { conduitMcp: true })))
    .mockReturnValueOnce(slow.pending);
  await mount();
  await act(async () => target.set('conduitMcp', false));
  gone = true;
  await mount();
  await act(async () =>
    slow.resolve({
      ok: false,
      error: 'needs_confirmation',
      message: 'Confirm',
      consequences: ['agents_lose_access'],
    }),
  );
  expect(document.querySelector('[role="alertdialog"]')).toBeNull();
  expect(request).toHaveBeenCalledTimes(2);
});

it('reads native modes only from the selected machine and refreshes when they change', async () => {
  rulesHost();
  await mount('remote', true);
  expect(permissions).toHaveBeenCalledExactlyOnceWith('remote', { op: 'native.get' });
  const changed = (from: string) => {
    for (const listener of listeners)
      listener({ type: 'permissions:changed', revs: { native: 'n2' } }, from);
  };
  await act(async () => changed('other'));
  expect(permissions).toHaveBeenCalledTimes(1);
  await act(async () => changed('remote'));
  expect(permissions).toHaveBeenCalledTimes(2);
});
