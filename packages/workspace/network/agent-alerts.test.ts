import type { Directory, SessionEntry } from '@conduit/protocol/network/directory';
import { qualify } from '@conduit/workspace/contracts/machine-id';
import { describe, expect, it } from 'vitest';
import { agentAlertText, createAgentAlerts, myAgents, waitingMachines } from './agent-alerts';

const me = '00000000-0000-4000-8000-000000000001';
const her = '00000000-0000-4000-8000-000000000002';
const here = '00000000-0000-4000-8000-00000000000a';
const mac = '00000000-0000-4000-8000-00000000000b';
const hers = '00000000-0000-4000-8000-00000000000c';

type Row = Partial<SessionEntry> & { machine?: string };
const row = (over: Row = {}): SessionEntry => ({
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
  turns: 0,
  ...over,
});
function directory(sessions: SessionEntry[], offline: string[] = []): Directory {
  const machine = (id: string, owner: string, name: string) => ({
    id,
    owner,
    name,
    system: 'linux' as const,
    access: owner === me ? ('owner' as const) : ('control' as const),
    form: 'full' as const,
    version: '1',
    remoteAccess: true,
    agents: [],
    lastSeen: 1,
    online: !offline.includes(id),
  });
  return {
    me,
    revision: 1,
    people: [],
    networks: [],
    spaces: [],
    connections: [],
    machines: [machine(here, me, 'Desk'), machine(mac, me, 'Mac'), machine(hers, her, 'Laptop')],
    sessions,
  };
}
const started = (...sessions: SessionEntry[]) => {
  const alerts = createAgentAlerts();
  alerts.next(directory(sessions), here);
  return alerts;
};
const next = (alerts: ReturnType<typeof createAgentAlerts>, ...sessions: SessionEntry[]) =>
  alerts.next(directory(sessions), here);
const key = qualify(mac, 'one');
const nothing = { alerts: [], ended: [] };

describe('which agents count', () => {
  it('takes mine and those I control, never view only, nor this computer’s', () => {
    const agents = myAgents(
      directory([
        row(),
        row({ machine: hers, session: 'two', access: 'control' }),
        row({ machine: hers, session: 'three', access: 'view' }),
        row({ machine: here, session: 'four' }),
        row({ session: 'five', state: 'ended' }),
      ]),
      here,
    );
    expect(agents.map(({ session }) => session)).toEqual(['one', 'two']);
  });

  it('leaves out an offline machine', () => {
    expect(myAgents(directory([row()], [mac]), here)).toEqual([]);
  });
});

describe('alerts', () => {
  it('says nothing about what already waited at the start', () => {
    const alerts = createAgentAlerts();
    expect(next(alerts, row({ state: 'needs_you', turns: 3 }))).toEqual(nothing);
    expect(next(alerts, row({ state: 'needs_you', turns: 3 }))).toEqual(nothing);
  });

  it('tells once when an agent starts to need me', () => {
    const alerts = started(row());
    expect(next(alerts, row({ state: 'needs_you' })).alerts).toEqual([
      { key, machine: mac, session: 'one', title: 'claude-1', machineName: 'Mac', finished: false },
    ]);
    expect(next(alerts, row({ state: 'needs_you' }))).toEqual(nothing);
  });

  it('tells when a turn finishes, also with nothing waiting', () => {
    const alerts = started(row());
    expect(next(alerts, row({ state: 'idle', turns: 1 })).alerts).toMatchObject([
      { key, finished: true },
    ]);
  });

  it('does not take a restarted count for a finished turn', () => {
    const alerts = started(row({ turns: 4 }));
    expect(next(alerts, row({ state: 'idle', turns: 0 }))).toEqual(nothing);
  });

  it('says nothing about a view-only agent', () => {
    const view = { machine: hers, access: 'view' as const };
    const alerts = started(row(view));
    expect(next(alerts, row({ ...view, state: 'needs_you', turns: 1 }))).toEqual(nothing);
  });

  it('takes what waits after a reconnect as known', () => {
    const alerts = started(row());
    alerts.next(null, here);
    expect(next(alerts, row({ state: 'needs_you' }))).toEqual(nothing);
  });

  it('says nothing about an old question of a machine that comes back', () => {
    const alerts = started(row({ state: 'needs_you' }));
    alerts.next(directory([row({ state: 'needs_you' })], [mac]), here);
    expect(next(alerts, row({ state: 'needs_you' }))).toEqual(nothing);
  });

  it('tells about a new agent of mine that asks at once, but not one just shared with me', () => {
    const alerts = started(row());
    const answer = next(
      alerts,
      row(),
      row({ session: 'new', state: 'needs_you' }),
      row({ machine: hers, session: 'shared', access: 'control', state: 'needs_you' }),
    );
    expect(answer.alerts.map(({ session }) => session)).toEqual(['new']);
  });

  it.each([
    ['answered elsewhere', [row()]],
    ['gone', []],
    ['no longer mine to control', [row({ access: 'view', state: 'needs_you' })]],
  ])('ends an alert when the question is %s', (_, sessions) => {
    const alerts = started(row());
    next(alerts, row({ state: 'needs_you' }));
    expect(next(alerts, ...sessions).ended).toEqual([key]);
    expect(next(alerts, ...sessions).ended).toEqual([]);
  });

  it('ends an alert whose machine goes offline', () => {
    const alerts = started(row());
    next(alerts, row({ state: 'needs_you' }));
    expect(alerts.next(directory([row({ state: 'needs_you' })], [mac]), here).ended).toEqual([key]);
  });

  it('keeps an alert over a lost connection and ends it after, if answered meanwhile', () => {
    const alerts = started(row());
    next(alerts, row({ state: 'needs_you' }));
    expect(alerts.next(null, here)).toEqual(nothing);
    expect(next(alerts, row()).ended).toEqual([key]);
  });

  it('keeps a finished alert until the agent works again', () => {
    const alerts = started(row());
    next(alerts, row({ state: 'idle', turns: 1 }));
    expect(next(alerts, row({ state: 'idle', turns: 1 }))).toEqual(nothing);
    expect(next(alerts, row({ turns: 1 })).ended).toEqual([key]);
  });

  it('names the agent and its machine', () => {
    const alert = { title: 'claude-1', machineName: 'Mac', session: 'one' };
    expect(agentAlertText({ ...alert, finished: false })).toBe('claude-1 on Mac is waiting');
    expect(agentAlertText({ ...alert, finished: true })).toBe('claude-1 on Mac finished');
  });
});

describe('questions of other machines’ agents that wait on a machine', () => {
  const asked = (asks: number, on = mac, offline: string[] = []): Directory => {
    const base = directory([], offline);
    return {
      ...base,
      machines: base.machines.map((m) =>
        m.id === on && m.access !== 'locked' ? { ...m, asks } : m,
      ),
    };
  };
  const question = `machine:${mac}`;

  it('counts them on my other machines that answer', () => {
    expect(waitingMachines(asked(2), here)).toEqual([
      { machine: mac, machineName: 'Mac', questions: 2 },
    ]);
    expect(waitingMachines(asked(2, here), here)).toEqual([]);
    expect(waitingMachines(asked(2, hers), here)).toEqual([]);
    expect(waitingMachines(asked(2, mac, [mac]), here)).toEqual([]);
  });

  it('alerts when more wait, and takes the alert back when none does', () => {
    const alerts = createAgentAlerts();
    expect(alerts.next(asked(0), here)).toEqual(nothing);
    const first = alerts.next(asked(1), here);
    expect(first.alerts).toMatchObject([{ key: question, session: null, machineName: 'Mac' }]);
    expect(first.alerts.map(agentAlertText)).toEqual(['A question is waiting on Mac']);
    expect(alerts.next(asked(1), here)).toEqual(nothing);
    expect(alerts.next(asked(2), here).alerts).toHaveLength(1);
    expect(alerts.next(asked(1), here)).toEqual(nothing);
    expect(alerts.next(asked(0), here)).toEqual({ alerts: [], ended: [question] });
  });

  it('says nothing of what waited before the machine was watched', () => {
    const alerts = createAgentAlerts();
    expect(alerts.next(asked(1), here)).toEqual(nothing);
    expect(alerts.next(asked(1, mac, [mac]), here)).toEqual(nothing);
    expect(alerts.next(asked(1), here)).toEqual(nothing);
  });
});

it('carries how many questions an agent has open', () => {
  expect(myAgents(directory([row({ state: 'needs_you', asks: 3 })]), here)).toMatchObject([
    { questions: 3 },
  ]);
});
