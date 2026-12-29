import { randomUUID } from 'node:crypto';
import { accessSnapshot } from '@conduit/protocol/network/access';
import { createCloudCaller, requestAdmission } from '@conduit/protocol/network/cloud-caller';
import { directory } from '@conduit/protocol/network/directory';
import type { DeviceKeys } from '@conduit/protocol/network/identity';
import { createTestCloud } from '@conduit/test-support/network/test-cloud';
import { decodeJwt } from 'jose';
import { expect, it, onTestFinished } from 'vitest';
import { createFixture } from './network-fixture';

const machineName = 'Aster';
const sessionId = 'shared-session';
const heartbeat = () => ({
  report: randomUUID(),
  last: true,
  machine: {
    name: machineName,
    form: 'full' as const,
    version: '1',
    remoteAccess: true,
    agents: [],
  },
  sessions: [sessionId, 'private-session'].map((session) => ({
    session,
    title: session,
    harness: 'claude',
    state: 'idle' as const,
    space: null,
    openedBy: null,
    controller: null,
    lastActivity: 1,
  })),
  connections: [],
});

type Grant = { level: 'view' | 'control'; agentsToo: boolean };
const grant = (network: string, machine: string, recipient: string, level: Grant) => ({
  network,
  to: recipient,
  on: { kind: 'session', machine, session: sessionId } as const,
  ...level,
});

async function production() {
  const { a, b, invite, network } = await createFixture();
  await invite(b, 'Member');
  expect((await a.engine('POST heartbeat', heartbeat())).ok).toBe(true);
  return {
    machine: a.machine,
    directory: () => b.engine('GET directory'),
    give: (access: Grant) => a.call('PUT grants', grant(network, a.machine, b.id, access)),
    remove: (id: string) => a.call(`DELETE grants/${id}`),
  };
}

async function fixture() {
  const cloud = await createTestCloud();
  onTestFinished(() => cloud.close());
  const a = cloud.person('Alice');
  const b = cloud.person('Sam');
  cloud.addMember(a.network, b.id);
  const engine = await cloud.device(a.id, 'engine', machineName);
  const guestEngine = await cloud.device(b.id, 'engine', 'Guest');
  const client = await cloud.device(a.id, 'client', 'Browser');
  const open = createCloudCaller({ origin: cloud.origin, token: async () => null });
  async function as(keys: DeviceKeys) {
    const admission = await requestAdmission(open, cloud.origin, keys);
    if (!admission.ok) throw Error(admission.error);
    const { token } = admission.value;
    return createCloudCaller({ origin: cloud.origin, token: async () => token });
  }
  const [own, guest, engineApi] = await Promise.all([
    as(client.keys),
    as(guestEngine.keys),
    as(engine.keys),
  ]);
  expect((await engineApi.call('POST heartbeat', { body: heartbeat() })).ok).toBe(true);
  return {
    machine: engine.id,
    directory: () => guest.call('GET directory'),
    give: (access: Grant) =>
      own.call('PUT grants', { body: grant(a.network, engine.id, b.id, access) }),
    remove: (id: string) => own.call('DELETE grants/:id', { params: { id } }),
  };
}

it.each([
  ['Cloud', production],
  ['test Cloud', fixture],
] as const)(
  '%s exposes only the session agents may reach and their current grant level',
  async (_name, setup) => {
    const cloud = await setup();
    const read = async () => {
      const answer = await cloud.directory();
      if (!answer.ok) throw Error(answer.error);
      return directory.parse(answer.value);
    };
    expect((await read()).sessions).toEqual([]);

    const plain = await cloud.give({ level: 'control', agentsToo: false });
    if (!plain.ok) throw Error(plain.error);
    const initial = await read();
    expect(initial.sessions).toMatchObject([{ session: sessionId, access: 'control' }]);
    expect(initial.sessions[0]).not.toHaveProperty('agents');
    expect(initial.machines.filter((machine) => machine.access !== 'locked')).not.toContainEqual(
      expect.objectContaining({ id: cloud.machine }),
    );

    for (const level of ['view', 'control'] as const) {
      expect((await cloud.give({ level, agentsToo: true })).ok).toBe(true);
      expect((await read()).sessions).toMatchObject([
        { machine: cloud.machine, machineName, session: sessionId, agents: level },
      ]);
    }

    expect((await cloud.remove(plain.value.id)).ok).toBe(true);
    expect((await read()).sessions).toEqual([]);
  },
);

it('tells only its owner how many questions wait on a machine, and no viewer those of a session', async () => {
  const { a, b, invite, network } = await createFixture();
  await invite(b, 'Member');
  const report = heartbeat();
  report.sessions = report.sessions.map((row) => ({ ...row, asks: 2 }));
  expect(
    (await a.engine('POST heartbeat', { ...report, machine: { ...report.machine, asks: 3 } })).ok,
  ).toBe(true);
  const read = async (who: typeof a) => {
    const answer = await who.engine('GET directory');
    if (!answer.ok) throw Error(answer.error);
    return directory.parse(answer.value);
  };
  const machineRow = async (who: typeof a) =>
    (await read(who)).machines.find(({ id }) => id === a.machine);
  const sessionRow = async () => (await read(b)).sessions.find((row) => row.session === sessionId);
  const give = (level: 'view' | 'control') =>
    a.call('PUT grants', {
      network,
      to: b.id,
      on: { kind: 'machine', id: a.machine } as const,
      level,
      agentsToo: false,
    });

  expect(await machineRow(a)).toMatchObject({ asks: 3 });
  expect((await give('view')).ok).toBe(true);
  expect(await machineRow(b)).not.toHaveProperty('asks');
  expect(await sessionRow()).not.toHaveProperty('asks');
  expect((await give('control')).ok).toBe(true);
  expect(await machineRow(b)).not.toHaveProperty('asks');
  expect(await sessionRow()).toMatchObject({ asks: 2 });
  // A zero says that nothing is asked of the owner, so it is passed on as it is.
  const quiet = report.sessions.map((row) => ({ ...row, asks: 0 }));
  expect((await a.engine('POST heartbeat', { ...report, sessions: quiet })).ok).toBe(true);
  expect(await sessionRow()).toMatchObject({ asks: 0 });
});

it("a machine's report reads only the shares that can concern it", async () => {
  const { a, b, c, invite, network, ctx } = await createFixture();
  await invite(b, 'Member');
  await invite(c, 'Member');
  const { value: space } = await c.call('POST spaces', { network, name: 'shop' });
  await c.call(`PUT spaces/${space.id}/people`, { people: [a.id, b.id] });
  const session = { machine: a.machine, session: sessionId };
  await a.call(`PUT spaces/${space.id}/sessions`, { ...session, in: true, people: [b.id, c.id] });
  await a.call(
    'PUT grants',
    grant(network, a.machine, b.id, { level: 'control', agentsToo: false }),
  );
  await b.call('PUT grants', grant(network, b.machine, c.id, { level: 'view', agentsToo: false }));
  // Someone else's share that nobody can read must not stop this machine.
  ctx.db.prepare("UPDATE grants SET level='unreadable' WHERE author=?").run(b.id);
  const answer = await a.engine('POST heartbeat', heartbeat());
  expect(answer.ok).toBe(true);
  const { grants } = accessSnapshot.parse(decodeJwt(answer.value.snapshot));
  expect(grants.map(({ by, to, on }) => [by, to, on.kind]).sort()).toEqual(
    [
      [a.id, b.id, 'session'],
      [c.id, a.id, 'space'],
      [c.id, b.id, 'space'],
    ].sort(),
  );
});
