import { randomUUID } from 'node:crypto';
import type { Directory, SessionEntry } from '@conduit/protocol/network/directory';
import { formatAddress } from '@conduit/workspace/network/addresses';
import { expect, it, vi } from 'vitest';
import { createSessionWaits, type WaitCondition } from '../../conduit-mcp/session-waits';
import { signedInNetwork } from './network-port';

function setup() {
  const [here, there, person] = [randomUUID(), randomUUID(), randomUUID()];
  const machine: Directory['machines'][number] = {
    id: there,
    owner: person,
    name: 'Tower',
    form: 'full',
    system: 'linux',
    version: '1',
    online: true,
    lastSeen: 1,
    access: 'owner',
    remoteAccess: true,
    agents: [],
  };
  const session: SessionEntry = {
    machine: there,
    session: 'worker',
    title: 'Worker',
    space: null,
    harness: 'claude',
    state: 'working',
    openedBy: null,
    controller: null,
    access: 'owner',
    lastActivity: 1,
  };
  const run = vi.fn(async () => ({ ok: true, value: { ok: true, value: {} } }));
  const directory = { machines: [machine], sessions: [session] };
  const port = signedInNetwork({
    cloud: () => null,
    local: {} as never,
    view: () => ({ machine: here, person, directory: () => directory, calls: { run } as never }),
    onChange: () => () => {},
    sessionOf: (handle) => (handle === 'claude-1' ? 'lead' : null),
    setStatus: async () => {},
    selfName: () => 'Here',
    warn: vi.fn(),
  });
  const address = formatAddress('worker', there);
  const waits = createSessionWaits({
    read(caller, target) {
      const reading = port.waitReading(target.handle, caller);
      if (!reading || reading === 'unreachable')
        return { error: { code: 'peer_unreachable', message: '', retryable: true } };
      return reading;
    },
    setTimer: () => null,
    clearTimer: () => {},
  });
  const wait = (until: WaitCondition) => {
    const done = vi.fn();
    void waits
      .open({
        caller: { sessionId: 'lead', handle: 'claude-1' },
        key: { connId: 1, requestId: 1 },
        targets: [{ sessionId: address, handle: address }],
        until: [until],
        timeoutMs: 1000,
      })
      .then(done);
    return done;
  };
  /** What the directory says next. */
  async function say(next: Partial<SessionEntry> | null) {
    if (next) Object.assign(session, next);
    else directory.sessions = [];
    waits.notify();
    await Promise.resolve();
  }
  return { port, address, machine, machines: directory.machines, wait, say, waits, here, run };
}
const fired = (condition: WaitCondition) =>
  expect.objectContaining({ fired: [expect.objectContaining({ condition })] });

it('notices a turn too short to be seen working, once', async () => {
  const { wait, say } = setup();
  await say({ state: 'idle' });
  const first = wait('turn_end');
  await say({});
  expect(first).not.toHaveBeenCalled();
  await say({ turns: 1 });
  expect(first).toHaveBeenCalledWith(fired('turn_end'));
  const second = wait('turn_end');
  await say({});
  expect(second).not.toHaveBeenCalled();
  await say({ turns: 2 });
  expect(second).toHaveBeenCalledWith(fired('turn_end'));
});

it('takes a smaller count for a new start, not for a finished turn', async () => {
  const { wait, say } = setup();
  await say({ turns: 5 });
  const told = wait('turn_end');
  await say({});
  expect(told).toHaveBeenCalledWith(fired('turn_end'));
  const next = wait('turn_end');
  await say({ turns: 0 });
  await say({ turns: undefined });
  expect(next).not.toHaveBeenCalled();
  await say({ turns: 1 });
  expect(next).toHaveBeenCalledWith(fired('turn_end'));
});

it.each([
  ['needs_you', { state: 'needs_you' }],
  ['exited', { state: 'ended' }],
  ['exited', null],
] as const)('notices %s: %o', async (condition, next) => {
  const { wait, say } = setup();
  const done = wait(condition);
  await say({});
  expect(done).not.toHaveBeenCalled();
  await say(next);
  expect(done).toHaveBeenCalledWith(fired(condition));
});

it('says so when the machine is away, and knows nothing of an unknown one', async () => {
  const { port, address, machine, say } = setup();
  for (const away of [{ online: false }, { online: true, remoteAccess: false }]) {
    Object.assign(machine, away);
    await say(null);
    expect(port.waitReading(address, 'claude-1')).toBe('unreachable');
  }
  expect(port.waitReading('codex-1@m-0123abcd', 'claude-1')).toBeNull();
});

it("a tool is stopped by its caller's own signal", async () => {
  const { port, address, machine, here, run } = setup();
  const { signal } = new AbortController();
  await port.call(machine.id, 'send_input', { session: address, text: 'x' }, 'claude-1', signal);
  const from = { machine: here, session: 'lead' };
  const args = { session: address, text: 'x' };
  expect(run).toHaveBeenCalledExactlyOnceWith(from, machine.id, 'send_input', args, signal);
});

it('gives permission rules the owner’s other machines, offline ones too, and nobody else’s', () => {
  const { port, machine, machines, here } = setup();
  const other = (patch: Partial<typeof machine>) => ({ ...machine, id: randomUUID(), ...patch });
  const offline = other({ name: 'Laptop', online: false });
  machines.push(
    offline,
    other({ name: 'This one', id: here }),
    other({ name: 'A colleague’s', owner: randomUUID(), access: 'control' }),
  );
  expect(port.ownMachines()).toEqual([
    { machineId: machine.id, name: 'Tower' },
    { machineId: offline.id, name: 'Laptop' },
  ]);
});

it('takes an address on this machine for a local one, by id or by name', () => {
  const { port, machine, machines, here } = setup();
  const local = { kind: 'local', handle: 'lead' };
  expect(port.resolve(formatAddress('lead', here))).toEqual(local);
  expect(port.resolve('lead@Laptop')).toBeNull();
  machines.push({ ...machine, id: here, name: 'Laptop' });
  expect(port.resolve('lead@Laptop')).toEqual(local);
  expect(port.resolve(formatAddress('lead', randomUUID()))).toBeNull();
});
