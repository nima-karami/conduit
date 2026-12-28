import { randomUUID } from 'node:crypto';
import type { MachineEntry } from '@conduit/protocol/network/directory';
import type { MachineFacts, MachineLoad } from '@conduit/protocol/network/machine-facts';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { signedInNetwork } from './network-port';

type Open = Exclude<MachineEntry, { access: 'locked' }>;
type Answer = { ok: true; value: { machines: MachineFacts[] } } | { ok: false; error: string };
const GB = 1024 ** 3;
const me = randomUUID();
const HERE = randomUUID();
const capacity = { processors: 8, memory: 32 * GB, arch: 'arm64' };
const load = (processor: number, more: Partial<MachineLoad> = {}): MachineLoad => ({
  processor,
  processorRecent: processor,
  memoryUsed: 8 * GB,
  memoryTotal: 32 * GB,
  starting: 0,
  ...more,
});
const agent = (state: 'ready' | 'not_signed_in') => ({
  cli: 'claude',
  state,
  firstMessage: true,
  version: null,
});
const machine = (name: string, more: Partial<Open> = {}): Open => ({
  id: randomUUID(),
  owner: me,
  name,
  form: 'full',
  system: 'linux',
  version: '1',
  online: true,
  lastSeen: 1,
  access: 'owner',
  remoteAccess: true,
  agents: [agent('ready')],
  ...more,
});
const facts = ({ id }: Open, busy: MachineLoad | null, has = true): MachineFacts => ({
  id,
  added: null,
  icon: null,
  capacity: has ? capacity : null,
  load: busy,
});

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

function setup(machines: Open[], ...answers: MachineFacts[][]) {
  const call = vi.fn(
    async (_route: string, _request: { signal: AbortSignal }): Promise<Answer> => ({
      ok: true,
      value: { machines: (answers.length > 1 ? answers.shift() : answers[0]) ?? [] },
    }),
  );
  const local = {
    id: () => HERE,
    agents: vi.fn(() => ['claude']),
    sessions: () => 1,
    capacity: () => capacity,
    load: vi.fn(async (): Promise<MachineLoad | null> => load(90)),
  };
  let signedIn = true;
  const port = signedInNetwork({
    cloud: () => (signedIn ? ({ call } as never) : null),
    local,
    view: () =>
      signedIn
        ? {
            machine: HERE,
            person: me,
            directory: () => ({ machines, sessions: [] }),
            calls: {} as never,
          }
        : null,
    onChange: () => () => {},
    sessionOf: () => null,
    setStatus: async () => {},
    selfName: () => 'Here',
    warn: vi.fn(),
  });
  const stop = new AbortController();
  /** The answer, and after how long it came. */
  async function list(mayOpen = true) {
    const from = Date.now();
    let took = 0;
    const answer = port.measuredMachines({ mayOpen, signal: stop.signal }).then((value) => {
      took = Date.now() - from;
      return value;
    });
    await vi.advanceTimersByTimeAsync(10_000);
    return { ...(await answer), took, left: vi.getTimerCount() };
  }
  return {
    port,
    call,
    local,
    list,
    stop,
    signOut() {
      signedIn = false;
    },
  };
}

it('says what each machine has and how busy it is, at once when every number is there', async () => {
  const tower = machine('Tower');
  const t = setup([tower], [facts(tower, load(10, { processorRecent: 20, starting: 1 }))]);
  expect(await t.list()).toEqual({
    machines: [
      expect.objectContaining({
        machine: 'Tower',
        machine_id: tower.id,
        state: 'up',
        arch: 'arm64',
        processors: 8,
        memory_gb: 32,
        load: {
          processor_percent: 10,
          processor_percent_5min: 20,
          memory_free_gb: 24,
          agents_starting: 1,
        },
      }),
    ],
    this_machine: {
      machine: 'Here',
      machine_id: HERE,
      agents: ['claude'],
      sessions: 1,
      arch: 'arm64',
      processors: 8,
      memory_gb: 32,
      load: expect.objectContaining({ processor_percent: 90 }),
    },
    freest: 'Tower',
    took: 0,
    left: 0,
  });
  expect(t.call).toHaveBeenCalledOnce();
});

it('asks once more after a second for a machine without numbers', async () => {
  const tower = machine('Tower');
  const t = setup([tower], [facts(tower, null)], [facts(tower, load(10))]);
  const { machines, freest, took } = await t.list();
  expect(machines[0].load?.processor_percent).toBe(10);
  expect([freest, took]).toEqual(['Tower', 1000]);
  expect(t.call).toHaveBeenCalledTimes(2);
});

it('leaves the numbers out of a machine that never says them, and doesn’t pick it', async () => {
  const old = machine('Old');
  const t = setup([old], [facts(old, null, false)]);
  const { machines, freest } = await t.list();
  expect(machines[0]).toMatchObject({ arch: null, processors: null, memory_gb: null, load: null });
  expect(freest).toBe('Here');
  expect(t.call).toHaveBeenCalledTimes(2);
});

it('doesn’t wait for a machine that is off or has remote access off, and shows what it has', async () => {
  const off = machine('Off', { online: false });
  const closed = machine('Closed', { remoteAccess: false });
  const t = setup([off, closed], [facts(off, null), facts(closed, null)]);
  const { machines, freest, took } = await t.list();
  expect(machines[0]).toMatchObject({ state: 'down', processors: 8, memory_gb: 32, load: null });
  expect([freest, took]).toEqual(['Here', 0]);
});

it.each<[string, (call: ReturnType<typeof setup>['call']) => void, number]>([
  [
    'can’t be reached',
    (call) => call.mockResolvedValue({ ok: false, error: 'cloud_unreachable' }),
    0,
  ],
  ['fails', (call) => call.mockRejectedValue(new Error('no')), 0],
  ['never answers', (call) => call.mockReturnValue(new Promise(() => {})), 2000],
])('gives the machines without numbers when the Cloud %s', async (_, break_, waits) => {
  const tower = machine('Tower');
  const t = setup([tower]);
  break_(t.call);
  const { machines, this_machine, freest, took } = await t.list();
  expect(machines).toEqual([expect.objectContaining({ machine: 'Tower', load: null })]);
  expect(this_machine.load).not.toBeNull();
  expect([freest, took]).toEqual(['Here', waits]);
});

it('keeps the first numbers when the second answer is lost, and waits 2 seconds at most', async () => {
  const [tower, old] = [machine('Tower'), machine('Old')];
  const t = setup([tower, old]);
  t.call
    .mockResolvedValueOnce({
      ok: true,
      value: { machines: [facts(tower, load(10)), facts(old, null)] },
    })
    .mockReturnValueOnce(new Promise(() => {}));
  const { freest, took } = await t.list();
  expect([freest, took]).toEqual(['Tower', 2000]);
  expect(t.call.mock.calls[1][1].signal.reason.name).toBe('TimeoutError');
});

it('stops waiting when the caller cancels', async () => {
  const tower = machine('Tower');
  const t = setup([tower]);
  t.call.mockReturnValue(new Promise(() => {}));
  t.local.load.mockReturnValue(new Promise(() => {}));
  setTimeout(() => t.stop.abort(), 300);
  const { took, this_machine, left } = await t.list();
  expect([took, this_machine.load, left]).toEqual([300, null, 0]);
});

it('measures this machine without the Cloud, also when signed out', async () => {
  const t = setup([machine('Tower')]);
  t.signOut();
  const { machines, this_machine, freest } = await t.list();
  expect(machines).toEqual([]);
  expect(this_machine.load?.processor_percent).toBe(90);
  expect(freest).toBe('Here');
  expect(t.call).not.toHaveBeenCalled();
});

it('picks this machine when it has the most left', async () => {
  const tower = machine('Tower');
  const t = setup([tower], [facts(tower, load(95))]);
  expect((await t.list()).freest).toBe('Here');
});

it('picks none when no machine can start an agent, or this agent may not', async () => {
  const tower = machine('Tower', { agents: [agent('not_signed_in')] });
  const t = setup([tower], [facts(tower, load(1))]);
  t.local.agents.mockReturnValue([]);
  expect((await t.list()).freest).toBeNull();
  t.local.agents.mockReturnValue(['claude']);
  expect((await t.list(false)).freest).toBeNull();
  expect((await t.list()).freest).toBe('Here');
});

it.each<[string, Partial<Open>, boolean, string]>([
  ['shared to start agents, with agents too', { access: 'control-start' }, true, 'Theirs'],
  ['shared to start agents, but not with agents', { access: 'control-start' }, false, 'Here'],
  ['shared to control only', { access: 'control' }, true, 'Here'],
])('of a machine that is %s', async (_, more, listed, freest) => {
  const theirs = machine('Theirs', { owner: randomUUID(), ...more });
  const t = setup([theirs], listed ? [facts(theirs, load(1))] : []);
  expect((await t.list()).freest).toBe(freest);
});

it('names the pick by its id when another machine has the same name', async () => {
  const [a, b] = [machine('Tower'), machine('Tower')];
  const t = setup([a, b], [facts(a, load(50)), facts(b, load(10))]);
  expect((await t.list()).freest).toBe(b.id);
});

it('never names this machine by a name that leads to another', async () => {
  const twin = machine('Here');
  const busy = setup([twin], [facts(twin, load(95))]);
  expect((await busy.list()).freest).toBe(HERE);
  const idle = setup([twin], [facts(twin, load(1))]);
  expect((await idle.list()).freest).toBe(twin.id);
});
