import type { Directory, SessionEntry } from '@conduit/protocol/network/directory';
import type { NetworkPeer } from '@conduit/protocol/network/peer';
import { qualify } from '@conduit/workspace/contracts/machine-id';
import { describe, expect, it, vi } from 'vitest';
import { createDesktopAgentAlerts, watchDirectory } from './agent-alerts';

const me = '00000000-0000-4000-8000-000000000001';
const mac = '00000000-0000-4000-8000-00000000000b';
const directory = (...sessions: Partial<SessionEntry>[]): Directory => ({
  me,
  revision: 1,
  people: [],
  networks: [],
  spaces: [],
  connections: [],
  machines: [
    {
      id: mac,
      owner: me,
      name: 'Mac',
      system: 'darwin',
      access: 'owner',
      form: 'full',
      version: '1',
      remoteAccess: true,
      agents: [],
      lastSeen: 1,
      online: true,
    },
  ],
  sessions: sessions.map((over) => ({
    machine: mac,
    session: 'one',
    title: 'claude-1',
    space: null,
    harness: 'claude',
    state: 'working',
    openedBy: null,
    controller: null,
    access: 'owner',
    lastActivity: 1,
    ...over,
  })),
});

function setup(state = { enabled: true, focused: false }) {
  const clicks: (() => void)[] = [];
  const close = vi.fn();
  const deps = {
    enabled: () => state.enabled,
    focused: () => state.focused,
    show: vi.fn((_body: string, onClick: () => void) => {
      clicks.push(onClick);
      return close;
    }),
    alert: vi.fn(),
    open: vi.fn(),
    openAsk: vi.fn(),
    counts: vi.fn(),
  };
  const alerts = createDesktopAgentAlerts(deps);
  alerts.directory(directory({}), null);
  const ask = () => alerts.directory(directory({ state: 'needs_you' }), null);
  return { alerts, deps, clicks, close, ask };
}

describe('desktop alerts for other machines', () => {
  it('raises one notification, counts the agent and opens it on a click', () => {
    const { deps, clicks, ask } = setup();
    ask();
    ask();
    expect(deps.show.mock.calls.map(([body]) => body)).toEqual(['claude-1 on Mac is waiting']);
    expect(deps.alert).toHaveBeenCalledOnce();
    expect(deps.counts).toHaveBeenLastCalledWith(
      [expect.objectContaining({ machine: mac, session: 'one' })],
      0,
    );
    clicks[0]();
    expect(deps.open).toHaveBeenCalledWith(qualify(mac, 'one'), true);
  });

  it('takes the notification and the count away when answered elsewhere', () => {
    const { alerts, deps, close, ask } = setup();
    ask();
    alerts.directory(directory({}), null);
    expect(close).toHaveBeenCalledOnce();
    expect(deps.counts).toHaveBeenLastCalledWith([], 0);
  });

  it.each([
    ['the setting is off', { enabled: false, focused: false }],
    ['a window is focused', { enabled: true, focused: true }],
  ])('stays silent but counts while %s', (_, state) => {
    const { deps, ask } = setup(state);
    ask();
    expect(deps.show).not.toHaveBeenCalled();
    expect(deps.counts).toHaveBeenLastCalledWith([expect.objectContaining({ session: 'one' })], 0);
  });

  it('opens nothing once access is gone', () => {
    const { alerts, deps, clicks, ask } = setup();
    ask();
    alerts.directory(directory(), null);
    clicks[0]();
    expect(deps.open).not.toHaveBeenCalled();
  });

  it('closes everything at sign-out and alerts nothing at the next sign-in', () => {
    const { alerts, deps, close, ask } = setup();
    ask();
    alerts.closed();
    expect(close).toHaveBeenCalledOnce();
    expect(deps.counts).toHaveBeenLastCalledWith([], 0);
    ask();
    expect(deps.show).toHaveBeenCalledOnce();
  });
});

describe('questions that wait on another machine', () => {
  const waiting = (asks: number): Directory => {
    const base = directory();
    return { ...base, machines: base.machines.map((m) => ({ ...m, asks })) };
  };

  it('raises one notification, counts them and opens the bell on a click', () => {
    const { alerts, deps, clicks, close } = setup();
    alerts.directory(waiting(2), null);
    expect(deps.show.mock.calls.map(([body]) => body)).toEqual(['A question is waiting on Mac']);
    expect(deps.counts).toHaveBeenLastCalledWith([], 2);
    clicks[0]();
    expect(deps.openAsk).toHaveBeenCalledWith();
    alerts.directory(waiting(0), null);
    expect(close).toHaveBeenCalledOnce();
    expect(deps.counts).toHaveBeenLastCalledWith([], 0);
    clicks[0]();
    expect(deps.openAsk).toHaveBeenCalledOnce();
  });
});

describe('questions agents of other machines ask here', () => {
  const ask = { id: 'r_1', handle: 'one', machineId: mac };

  it('alerts once by name and machine, opens the bell row, and closes once it ends', () => {
    const { alerts, deps, clicks, close } = setup();
    alerts.asks([]);
    alerts.asks([ask]);
    alerts.asks([ask]);
    expect(deps.show.mock.calls.map(([body]) => body)).toEqual([
      'claude-1 on Mac needs your approval',
    ]);
    clicks[0]();
    expect(deps.openAsk).toHaveBeenCalledWith('r_1');
    alerts.asks([]);
    expect(close).toHaveBeenCalledOnce();
    clicks[0]();
    expect(deps.openAsk).toHaveBeenCalledOnce();
  });

  it('says nothing about one that waited before this app heard of it', () => {
    const { alerts, deps } = setup();
    alerts.asks([ask]);
    alerts.asks(null);
    alerts.asks([ask]);
    expect(deps.show).not.toHaveBeenCalled();
  });

  it('names nobody it cannot name', () => {
    const { alerts, deps } = setup();
    alerts.asks([]);
    alerts.asks([{ id: 'r_2', handle: '6c1e', machineId: 'gone' }]);
    expect(deps.show.mock.calls[0]?.[0]).toBe('An agent on another machine needs your approval');
  });
});

describe('the directory main watches', () => {
  function watched() {
    let online = true;
    const states = new Set<() => void>();
    const events = new Set<(event: { t: 'access'; revision: number }) => void>();
    const peer = {
      state: () => (online ? 'online' : 'offline'),
      onState: (cb: () => void) => {
        states.add(cb);
        return () => states.delete(cb);
      },
      onEvent: (cb: (event: { t: 'access'; revision: number }) => void) => {
        events.add(cb);
        return () => events.delete(cb);
      },
    } as unknown as NetworkPeer;
    const reads: ((value: Directory) => void)[] = [];
    const cloud = {
      call: () => new Promise((resolve) => reads.push((value) => resolve({ ok: true, value }))),
    } as unknown as Parameters<typeof watchDirectory>[1];
    const publish = vi.fn();
    const stop = watchDirectory(peer, cloud, publish);
    return {
      publish,
      reads,
      stop,
      event: () => {
        for (const cb of events) cb({ t: 'access', revision: 1 });
      },
      line(up: boolean) {
        online = up;
        for (const cb of states) cb();
      },
    };
  }
  const settled = () => new Promise((resolve) => setImmediate(resolve));

  it('reads again after news that came during a read', async () => {
    const w = watched();
    w.event();
    w.event();
    expect(w.reads).toHaveLength(1);
    w.reads[0](directory());
    await settled();
    expect(w.reads).toHaveLength(2);
    w.stop();
  });

  it('says it cannot read while offline and drops the read that was on its way', async () => {
    const w = watched();
    w.line(false);
    expect(w.publish.mock.calls).toEqual([[null]]);
    w.reads[0](directory());
    await settled();
    expect(w.publish).toHaveBeenCalledOnce();
    w.line(true);
    w.reads[1](directory());
    await settled();
    expect(w.publish).toHaveBeenLastCalledWith(expect.objectContaining({ me }));
    w.stop();
  });
});

it('wakes by itself to tell of a need whose snooze ended', () => {
  vi.useFakeTimers({ now: 1_000 });
  try {
    const { alerts, deps } = setup();
    alerts.quietThere({ [qualify(mac, 'one')]: 1_000 + 600_000 });
    alerts.directory(directory({ state: 'needs_you', asks: 0 }), null);
    vi.advanceTimersByTime(599_000);
    expect(deps.show).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1_000);
    expect(deps.show).toHaveBeenCalledOnce();
    alerts.closed();
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    vi.useRealTimers();
  }
});
