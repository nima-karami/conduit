// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MachineActionResult, MachineError } from '../../src/contracts/machines';
import type { NetworkLinkView, NetworkState } from '../../src/contracts/network-state';
import type { HostToWebview, WebviewToHost } from '../../src/protocol';

const h = vi.hoisted(() => ({
  posted: [] as WebviewToHost[],
  listeners: new Set<(m: HostToWebview) => void>(),
}));

vi.mock('../../webview/bridge', () => ({
  post: (m: WebviewToHost) => h.posted.push(m),
  subscribe: (cb: (m: HostToWebview) => void) => {
    h.listeners.add(cb);
    return () => h.listeners.delete(cb);
  },
}));

import { LinkPage } from '../../webview/components/link-page';
import {
  connectMachine,
  disconnectMachine,
  openSetupPane,
  probeAgents,
  removeMachine,
  renameMachine,
  setMachineMode,
  useMachineErrors,
} from '../../webview/machines-store';

const emit = (m: HostToWebview) => {
  for (const l of [...h.listeners]) l(m);
};

const lastRequestId = (): number => {
  const m = h.posted[h.posted.length - 1];
  if (!m || !('requestId' in m) || typeof m.requestId !== 'number') {
    throw new Error('no numbered request posted');
  }
  return m.requestId;
};

const failure = (code: MachineError['code']): MachineError => ({
  code,
  detail: { reason: 'x' },
});

const TIMED_OUT: MachineActionResult = {
  ok: false,
  error: { code: 'ssh_unreachable', detail: { reason: 'timeout' } },
};

let errors: ReadonlyMap<string, MachineError> = new Map();
function Probe() {
  errors = useMachineErrors();
  return null;
}

let root: Root | null = null;
beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});
beforeEach(async () => {
  h.posted.length = 0;
  root = createRoot(document.body.appendChild(document.createElement('div')));
  await act(async () => root?.render(createElement(Probe)));
});
afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  document.body.innerHTML = '';
});

describe('machines-store', () => {
  it('a connect error is kept per machine until a successful connect', async () => {
    const first = connectMachine('bee');
    await act(async () =>
      emit({
        type: 'machines:result',
        requestId: lastRequestId(),
        result: { ok: false, error: failure('ssh_needs_person') },
      }),
    );
    await first;
    expect(errors.get('bee')?.code).toBe('ssh_needs_person');

    const other = connectMachine('cee');
    await act(async () =>
      emit({
        type: 'machines:result',
        requestId: lastRequestId(),
        result: { ok: false, error: failure('ssh_unreachable') },
      }),
    );
    await other;
    expect(errors.get('cee')?.code).toBe('ssh_unreachable');
    expect(errors.get('bee')?.code).toBe('ssh_needs_person');

    const retry = connectMachine('bee');
    await act(async () =>
      emit({
        type: 'machines:result',
        requestId: lastRequestId(),
        result: { ok: true, value: null },
      }),
    );
    await retry;
    expect(errors.has('bee')).toBe(false);
    expect(errors.get('cee')?.code).toBe('ssh_unreachable');
  });

  it('a machine that comes up clears its kept error', async () => {
    const pending = connectMachine('bee');
    await act(async () =>
      emit({
        type: 'machines:result',
        requestId: lastRequestId(),
        result: { ok: false, error: failure('ssh_unreachable') },
      }),
    );
    await pending;
    expect(errors.has('bee')).toBe(true);

    const state: NetworkState = {
      machineId: 'm-00000001',
      selfName: 'this',
      listening: [],
      links: [],
      pairing: null,
      pendingInvite: null,
      machines: [
        {
          machine: 'bee',
          machine_id: 'm-0000000b',
          target: 'bee.example',
          state: 'up',
          mode: 'full',
          os: 'linux',
          arch: 'x64',
          conduit_version: '1',
          agents: [],
          sessions: 0,
          last_seen: null,
          survives_logout: null,
        },
      ],
    };
    await act(async () => emit({ type: 'network:state', state }));
    expect(errors.has('bee')).toBe(false);
  });

  it('every timed-out machine action answers ssh_unreachable with reason timeout', async () => {
    vi.useFakeTimers();
    try {
      const connect = connectMachine('bee');
      await act(async () => {
        vi.advanceTimersByTime(135_000);
      });
      expect(await connect).toEqual(TIMED_OUT);
      expect(errors.get('bee')).toEqual(TIMED_OUT.error);

      const rename = renameMachine('m-0000000b', 'x');
      await act(async () => {
        vi.advanceTimersByTime(15_000);
      });
      expect(await rename).toEqual(TIMED_OUT);

      const remove = removeMachine('m-0000000b');
      await act(async () => {
        vi.advanceTimersByTime(15_000);
      });
      expect(await remove).toEqual(TIMED_OUT);

      const disconnect = disconnectMachine('bee');
      await act(async () => {
        vi.advanceTimersByTime(15_000);
      });
      expect(await disconnect).toEqual(TIMED_OUT);
      // Only connect records its error; the other actions leave the kept error alone.
      expect(errors.get('bee')).toEqual(TIMED_OUT.error);
    } finally {
      vi.useRealTimers();
    }
  });
  it('the agent-setup calls post their requests, reply, and time out', async () => {
    vi.useFakeTimers();
    try {
      const mode = setMachineMode('m-0000000b', 'light');
      expect(h.posted[h.posted.length - 1]).toMatchObject({
        type: 'machines:setMode',
        machineId: 'm-0000000b',
        mode: 'light',
      });
      await act(async () =>
        emit({
          type: 'machines:result',
          requestId: lastRequestId(),
          result: { ok: true, value: null },
        }),
      );
      expect(await mode).toEqual({ ok: true, value: null });

      const pane = openSetupPane('m-0000000b', 'codex', 'install');
      expect(h.posted[h.posted.length - 1]).toMatchObject({
        type: 'machines:openSetupPane',
        machineId: 'm-0000000b',
        cli: 'codex',
        step: 'install',
      });
      await act(async () =>
        emit({
          type: 'machines:paneOpened',
          requestId: lastRequestId(),
          sessionId: 's-1',
          error: null,
        }),
      );
      expect(await pane).toEqual({ sessionId: 's-1', error: null });

      const probe = probeAgents('m-0000000b');
      expect(h.posted[h.posted.length - 1]).toMatchObject({
        type: 'machines:probeAgents',
        machineId: 'm-0000000b',
      });
      await act(async () =>
        emit({
          type: 'machines:agents',
          requestId: lastRequestId(),
          agents: ['claude'],
          error: null,
        }),
      );
      expect(await probe).toEqual({ agents: ['claude'], error: null });

      const timedOutMode = setMachineMode('m-0000000b', 'full');
      await act(async () => {
        vi.advanceTimersByTime(15_000);
      });
      expect(await timedOutMode).toEqual(TIMED_OUT);

      const timedOutPane = openSetupPane('m-0000000b', 'claude', 'login');
      await act(async () => {
        vi.advanceTimersByTime(15_000);
      });
      expect(await timedOutPane).toEqual({ sessionId: null, error: 'timeout' });

      const timedOutProbe = probeAgents('m-0000000b');
      await act(async () => {
        vi.advanceTimersByTime(64_999);
      });
      await act(async () => {
        vi.advanceTimersByTime(1);
      });
      expect(await timedOutProbe).toEqual({ agents: null, error: 'timeout' });
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('machine alerts switch', () => {
  type Props = Parameters<typeof LinkPage>[0];
  const link: Extract<NetworkLinkView, { trust: 'own' }> = {
    trust: 'own',
    transport: 'ssh',
    machineId: 'bee',
    linkId: 'bee-link',
    name: 'Bee',
    state: 'down',
    since: '',
    revokedBy: null,
    editToken: '',
    addresses: [],
    capabilities: { messaging: true, monitor: true, drive: true },
    peerCapabilities: null,
    unsupported: [],
    fingerprint: '',
    lastActivity: null,
    snapshot: null,
    alertsMuted: true,
  };
  const machine: Props['connection'] = {
    kind: 'machine',
    id: 'bee',
    name: 'Bee',
    machine: {
      machine: 'Bee',
      machine_id: 'bee',
      target: 'bee',
      state: 'down',
      mode: null,
      os: null,
      arch: null,
      conduit_version: null,
      agents: [],
      sessions: 0,
      last_seen: null,
      survives_logout: null,
    },
  };
  const props: Omit<Props, 'connection'> = {
    sessions: [],
    spaces: [],
    spaceSort: 'name',
    mcp: null,
    remoteRows: [],
    menuItems: [],
    accessPending: false,
    onAccessChange: async () => ({ ok: false, message: 'failed' }),
    onConfirm: vi.fn(),
    onMachineAction: vi.fn(),
    onOpenRemote: vi.fn(),
    onMessage: vi.fn(),
    onPermissions: vi.fn(),
    requestCount: 0,
    onRequest: vi.fn(),
    onRemove: vi.fn(),
    renaming: false,
    onRename: vi.fn(),
  };
  const toggle = () =>
    document.querySelector<HTMLButtonElement>('button[aria-label="Mute alerts"]');

  it('shows the stored value offline, sends its opposite, and restores it on failure', async () => {
    await act(async () =>
      root?.render(createElement(LinkPage, { ...props, connection: machine, ownLink: link })),
    );
    expect(toggle()?.getAttribute('role')).toBe('switch');
    expect(toggle()?.getAttribute('aria-checked')).toBe('true');
    await act(async () => toggle()?.click());
    const requestId = lastRequestId();
    expect(h.posted.at(-1)).toEqual({
      type: 'network:setAlertsMuted',
      requestId,
      machineId: 'bee',
      muted: false,
    });
    expect(toggle()?.getAttribute('aria-checked')).toBe('false');
    await act(async () => emit({ type: 'network:alertsMutedResult', requestId, ok: false }));
    expect(toggle()?.getAttribute('aria-checked')).toBe('true');
    expect(document.querySelector('[role="alert"]')?.textContent).toBe(
      "Couldn't change alerts. Try again.",
    );
  });

  it('keeps a successful change while waiting for the stored value to update', async () => {
    const render = (ownLink: typeof link) =>
      act(async () =>
        root?.render(createElement(LinkPage, { ...props, connection: machine, ownLink })),
      );
    await render(link);
    expect(toggle()?.getAttribute('aria-checked')).toBe('true');
    await act(async () => toggle()?.click());
    await act(async () =>
      emit({
        type: 'network:alertsMutedResult',
        requestId: lastRequestId(),
        ok: true,
      }),
    );
    expect(toggle()?.getAttribute('aria-checked')).toBe('false');
    const { alertsMuted: _muted, ...unmuted } = link;
    await render(unmuted);
    expect(toggle()?.disabled).toBe(false);
    expect(toggle()?.getAttribute('aria-checked')).toBe('false');
  });

  it('settles on the next stored update even if another window changed it back', async () => {
    const render = (ownLink: typeof link) =>
      act(async () =>
        root?.render(createElement(LinkPage, { ...props, connection: machine, ownLink })),
      );
    await render(link);
    await act(async () => toggle()?.click());
    expect(toggle()?.disabled).toBe(true);
    await act(async () =>
      emit({ type: 'network:alertsMutedResult', requestId: lastRequestId(), ok: true }),
    );
    expect(toggle()?.disabled).toBe(true);
    await render({ ...link });
    expect(toggle()?.disabled).toBe(false);
    expect(toggle()?.getAttribute('aria-checked')).toBe('true');
  });

  it('asks for the canonical value after success when a state update came before the reply', async () => {
    const render = (ownLink: typeof link) =>
      act(async () =>
        root?.render(createElement(LinkPage, { ...props, connection: machine, ownLink })),
      );
    await render(link);
    await act(async () => toggle()?.click());
    const requestId = lastRequestId();
    const { alertsMuted: _muted, ...unmuted } = link;
    await render(unmuted);
    expect(toggle()?.disabled).toBe(true);
    await act(async () => emit({ type: 'network:alertsMutedResult', requestId, ok: true }));
    expect(h.posted.at(-1)).toEqual({ type: 'network:get' });
    expect(toggle()?.disabled).toBe(true);
    await render({ ...link });
    expect(toggle()?.disabled).toBe(false);
    expect(toggle()?.getAttribute('aria-checked')).toBe('true');
  });

  it('omits the switch for a guest page and when there is no dialed machine link', async () => {
    const { alertsMuted: _muted, ...base } = link;
    const guest: Props['connection'] = {
      kind: 'person',
      name: 'Guest',
      id: 'guest',
      link: {
        ...base,
        trust: 'guest',
        transport: 'tls',
        access: null,
        guestDirectory: [],
        fingerprintWords: ['alpha', 'bravo', 'charlie'],
      },
    };
    await act(async () => root?.render(createElement(LinkPage, { ...props, connection: guest })));
    expect(toggle()).toBeNull();
    await act(async () => root?.render(createElement(LinkPage, { ...props, connection: machine })));
    expect(toggle()).toBeNull();
  });
});
