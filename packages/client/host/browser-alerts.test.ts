import type { Directory } from '@conduit/protocol/network/directory';
import { qualify } from '@conduit/workspace/contracts/machine-id';
import { expect, it, vi } from 'vitest';
import { watchAgentAlerts } from './browser-alerts';

const me = '00000000-0000-4000-8000-000000000001';
const mac = '00000000-0000-4000-8000-00000000000b';
const directory = (access: 'owner' | 'view', turns: number): Directory => ({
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
  sessions: [
    {
      machine: mac,
      session: 'one',
      title: 'claude-1',
      space: null,
      harness: 'claude',
      state: 'idle',
      openedBy: null,
      controller: null,
      access,
      lastActivity: 1,
      turns,
    },
  ],
});

it.each([
  ['owner', [['claude-1 on Mac finished']]],
  ['view', []],
] as const)('tells a finished turn by the Desktop rule with access %s', (access, told) => {
  let current = directory(access, 0);
  let changed = () => {};
  const show = vi.fn();
  watchAgentAlerts(
    {
      thisMachine: null,
      status: () => 'online',
      directory: () => current,
      subscribe(cb) {
        changed = cb;
        return () => {};
      },
    },
    show,
    vi.fn(),
    vi.fn(),
  );
  current = directory(access, 1);
  changed();
  expect(show.mock.calls.map(([title]) => [title])).toEqual(told);
});

it('opens the bell from the alert of a question waiting on a machine', () => {
  let current = directory('owner', 0);
  let changed = () => {};
  const show = vi.fn((_title: string, onClick?: () => void) => onClick?.());
  const openBell = vi.fn();
  watchAgentAlerts(
    {
      thisMachine: null,
      status: () => 'online',
      directory: () => current,
      subscribe(cb) {
        changed = cb;
        return () => {};
      },
    },
    show,
    openBell,
    vi.fn(),
  );
  current = { ...current, machines: current.machines.map((m) => ({ ...m, asks: 1 })) };
  changed();
  expect(show.mock.calls[0]?.[0]).toBe('A question is waiting on Mac');
  expect(openBell).toHaveBeenCalledOnce();
});

it('opens the agent from its alert, with its question unless it only finished', () => {
  let current = directory('owner', 0);
  let changed = () => {};
  const openAgent = vi.fn();
  watchAgentAlerts(
    {
      thisMachine: null,
      status: () => 'online',
      directory: () => current,
      subscribe(cb) {
        changed = cb;
        return () => {};
      },
    },
    (_title, onClick) => onClick?.(),
    vi.fn(),
    openAgent,
  );
  current = directory('owner', 1);
  changed();
  expect(openAgent).toHaveBeenCalledWith(qualify(mac, 'one'), false);
  current = {
    ...current,
    sessions: current.sessions.map((row) => ({ ...row, state: 'needs_you' as const })),
  };
  changed();
  expect(openAgent).toHaveBeenLastCalledWith(qualify(mac, 'one'), true);
});

it('tells of a need when its snooze ends, with no new directory', () => {
  vi.useFakeTimers({ now: 1_000 });
  try {
    let current = directory('owner', 0);
    let changed = () => {};
    const show = vi.fn();
    const quiet = { sessions: { [qualify(mac, 'one')]: 1_000 + 600_000 }, threads: {} };
    const stop = watchAgentAlerts(
      {
        thisMachine: null,
        status: () => 'online',
        directory: () => current,
        subscribe(cb) {
          changed = cb;
          return () => {};
        },
      },
      show,
      vi.fn(),
      vi.fn(),
      () => quiet,
    );
    current = {
      ...current,
      sessions: current.sessions.map((row) => ({ ...row, state: 'needs_you', asks: 0 })),
    };
    changed();
    expect(show).not.toHaveBeenCalled();
    vi.advanceTimersByTime(600_000);
    expect(show).toHaveBeenCalledOnce();
    stop();
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    vi.useRealTimers();
  }
});
