import { randomUUID } from 'node:crypto';
import { mkdtemp, readdir, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type CloudRoute, cloudRoutes } from '@conduit/protocol/network/cloud-api';
import { createCloudCaller, requestAdmission } from '@conduit/protocol/network/cloud-caller';
import { directory, type NetworkEvent, networkEvent } from '@conduit/protocol/network/directory';
import type { DeviceKeys } from '@conduit/protocol/network/identity';
import { relayTopics } from '@conduit/protocol/network/relay';
import { createTestCloud } from '@conduit/test-support/network/test-cloud';
import { connectAsync } from 'mqtt';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { hash, secret } from '../../../apps/cloud/identity/sessions';
import { startCloud } from '../../../apps/cloud/main';
import { restoreBackup } from '../../../apps/cloud/operations/backup';
import { createFixture } from './network-fixture';

type Args = { id?: string; body?: unknown };
type Call = (
  route: CloudRoute,
  args?: Args,
) => Promise<{ ok: boolean; error?: string; value?: unknown }>;
type Cloud = {
  machine: string;
  network: string;
  otherId: string;
  owner: Call;
  /** A member of the owner's network. */
  other: Call;
  stranger: Call;
  engine: Call;
  /** Another machine of the owner, and one of the member's. */
  second: { id: string; call: Call };
  theirs: { id: string; call: Call };
  advance(ms: number): void;
  /** How often the machine has been sent `load-wanted`, whether or not it does anything about it. */
  asked(): Promise<number>;
  /** Connects the owner's browser. Gives every event it has been sent since. */
  watch(): Promise<() => NetworkEvent[]>;
};

const load = {
  processor: 37,
  processorRecent: 12,
  memoryUsed: 123_456_789,
  memoryTotal: 987_654_321,
  starting: 2,
};
const capacity = { processors: 12, memory: 34_359_738_368, arch: 'x64' };
const path = (route: CloudRoute, id = '') => route.replace(':id', id);

async function production(): Promise<Cloud> {
  const sent: { device: string; event: NetworkEvent }[] = [];
  const f = await createFixture({ notify: (device, event) => sent.push({ device, event }) });
  const { a, b, c, invite, network } = f;
  await invite(b, 'Admin');
  // The fixture gives each person one machine; the owner needs a second.
  const another = await f.addDevice(a.id, 'Alice desktop');
  const as =
    (call: (key: string, body?: unknown) => ReturnType<Call>): Call =>
    (route, args) =>
      call(path(route, args?.id), args?.body);
  return {
    machine: a.machine,
    network,
    otherId: b.id,
    owner: as(a.call),
    other: as(b.call),
    stranger: as(c.call),
    engine: as(a.engine),
    second: { id: another.machine, call: as(another.call) },
    theirs: { id: b.machine, call: as(b.engine) },
    advance: f.advance,
    asked: async () =>
      sent.filter((s) => s.device === a.machine && s.event.t === 'load-wanted').length,
    async watch() {
      const epoch = randomUUID();
      const proof = await (await f.connection(a.device, epoch))();
      const client = await connectAsync(`${f.url.replace('http:', 'ws:')}/v2/relay`, {
        clientId: a.device,
        username: `${proof}:${epoch}`,
        password: Buffer.from(a.token),
        protocolVersion: 4,
        reconnectPeriod: 0,
        wsOptions: { headers: { Host: 'cloud.test' } },
      });
      onTestFinished(async () => void (await client.endAsync(true)));
      await client.subscribeAsync(relayTopics.inbox(a.device), { qos: 1 });
      // The Cloud compares later changes with what this device last read.
      await a.call('GET directory');
      const from = sent.length;
      return () =>
        sent
          .slice(from)
          .filter((s) => s.device === a.device)
          .map((s) => s.event);
    },
  };
}

async function testCloud(): Promise<Cloud> {
  const cloud = await createTestCloud();
  onTestFinished(() => cloud.close());
  const [a, b, c] = ['Alice', 'Bob', 'Chris'].map((name) => cloud.person(name));
  cloud.addMember(a.network, b.id);
  const machine = await cloud.device(a.id, 'engine', 'Aster');
  const open = createCloudCaller({ origin: cloud.origin, token: async () => null });
  async function as(keys: DeviceKeys): Promise<Call> {
    const admission = await requestAdmission(open, cloud.origin, keys);
    if (!admission.ok) throw Error(admission.error);
    const { token } = admission.value;
    return async (route, args) => {
      const [method, url] = path(route, args?.id).split(' ');
      const response = await fetch(`${cloud.origin}/v2/${url}`, {
        method,
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: args?.body ? JSON.stringify(args.body) : undefined,
      });
      return response.json();
    };
  }
  const browser = async (person: string) => {
    const device = await cloud.device(person, 'client', 'Browser');
    return { device, call: await as(device.keys) };
  };
  const [own, other, stranger] = await Promise.all([a.id, b.id, c.id].map(browser));
  const engine = await as(machine.keys);
  const anotherMachine = async (person: string, name: string) => {
    const device = await cloud.device(person, 'engine', name);
    return { id: device.id, call: await as(device.keys) };
  };
  const second = await anotherMachine(a.id, 'Birch');
  const theirs = await anotherMachine(b.id, 'Cedar');
  const roles = await own.call('GET networks/:id/roles', { id: a.network });
  const admin = cloudRoutes['GET networks/:id/roles'].result
    .parse(roles.value)
    .find((role) => role.name === 'Admin');
  const promoted = await own.call(
    `PATCH networks/${a.network}/people/${b.id}` as 'PATCH networks/:id/people/:person',
    { body: { role: admin?.id } },
  );
  if (!promoted.ok) throw Error(promoted.error);

  const heard: NetworkEvent[] = [];
  const peer = cloud.connect(machine);
  peer.onEvent((event) => heard.push(event));
  await vi.waitFor(() => expect(peer.state()).toBe('online'));
  let marks = 1_000_000;
  return {
    machine: machine.id,
    network: a.network,
    otherId: b.id,
    owner: own.call,
    other: other.call,
    stranger: stranger.call,
    engine,
    second,
    theirs,
    advance: (ms) => cloud.advance(ms),
    async asked() {
      // Events arrive in order, so once this one is here every earlier one is.
      const revision = ++marks;
      cloud.notify(machine.id, { t: 'access', revision });
      await vi.waitFor(() => expect(heard).toContainEqual({ t: 'access', revision }));
      return heard.filter((event) => event.t === 'load-wanted').length;
    },
    async watch() {
      const events: NetworkEvent[] = [];
      const client = cloud.connect(own.device);
      client.onEvent((event) => events.push(event));
      await vi.waitFor(() => expect(client.state()).toBe('online'));
      return () => events;
    },
  };
}

const session = (title: string) => ({
  session: 'one',
  title,
  harness: 'claude',
  state: 'idle' as const,
  space: null,
  openedBy: null,
  controller: null,
  lastActivity: 1,
});

async function beat(cloud: Cloud, remoteAccess = true, title?: string) {
  const answer = await cloud.engine('POST heartbeat', {
    body: {
      report: randomUUID(),
      last: true,
      machine: { name: 'Aster', form: 'full', version: '1', remoteAccess, agents: [] },
      sessions: title ? [session(title)] : [],
      connections: [],
    },
  });
  expect(answer).toMatchObject({ ok: true });
}

async function list(who: Call) {
  const answer = await who('GET machines');
  if (!answer.ok) throw Error(answer.error);
  return cloudRoutes['GET machines'].result.parse(answer.value).machines;
}
async function facts(cloud: Cloud, who: Call = cloud.owner) {
  return (await list(who)).find((entry) => entry.id === cloud.machine);
}
const listed = async (who: Call) => (await list(who)).map((entry) => entry.id).sort();
async function report(cloud: Cloud) {
  const answer = await cloud.engine('POST engine-load', { body: load });
  if (!answer.ok) throw Error(answer.error);
  return cloudRoutes['POST engine-load'].result.parse(answer.value).wanted;
}
const setIcon = (cloud: Cloud, who: Call, icon = 'rocket', id = cloud.machine) =>
  who('PUT machines/:id/icon', { id, body: { icon } });
const refused = (error: string) => ({ ok: false, error });

describe.each([
  ['Cloud', production],
  ['test Cloud', testCloud],
] as const)('%s', (_name, setup) => {
  it('leaves the directory and every event as released clients read them', async () => {
    const cloud = await setup();
    await beat(cloud, true, 'before');
    const heard = await cloud.watch();
    expect((await setIcon(cloud, cloud.owner)).ok).toBe(true);
    await facts(cloud);
    await report(cloud);
    expect(await facts(cloud)).toEqual({
      id: cloud.machine,
      added: expect.any(Number),
      icon: 'rocket',
      capacity: null,
      load,
    });
    await beat(cloud, true, 'after');
    await vi.waitFor(() => expect(heard().some((event) => event.t === 'directory')).toBe(true));
    const events = heard();
    const answer = await cloud.owner('GET directory');
    const read = directory.parse(answer.value);
    for (const event of events) networkEvent.parse(event);
    expect(JSON.stringify([read, events])).not.toMatch(
      /"added"|"icon"|"load"|"capacity"|rocket|processor|memoryUsed|987654321/,
    );
  });

  it('keeps a machine that ignores the event listed and online, and asks it once in 10 seconds', async () => {
    const cloud = await setup();
    await beat(cloud);
    await setIcon(cloud, cloud.owner);
    const unmeasured = {
      id: cloud.machine,
      added: expect.any(Number),
      icon: 'rocket',
      capacity: null,
      load: null,
    };
    expect(await facts(cloud)).toEqual(unmeasured);
    expect(await facts(cloud)).toEqual(unmeasured);
    expect(await cloud.asked()).toBe(1);
    cloud.advance(5_000);
    await facts(cloud);
    expect(await cloud.asked()).toBe(1);
    cloud.advance(6_000);
    await beat(cloud);
    expect(await facts(cloud)).toEqual(unmeasured);
    await facts(cloud);
    expect(await cloud.asked()).toBe(2);
    const answer = await cloud.owner('GET directory');
    expect(directory.parse(answer.value).machines).toContainEqual(
      expect.objectContaining({ id: cloud.machine, online: true }),
    );
  });

  it('wants a number for 15 seconds after the last look and serves it for 20', async () => {
    const cloud = await setup();
    await beat(cloud);
    expect(await report(cloud)).toBe(false);
    expect((await facts(cloud))?.load).toEqual(load);
    expect(await cloud.asked()).toBe(1);
    expect(await report(cloud)).toBe(true);
    cloud.advance(5_000);
    // Wanted already and the number is fresh: no reason to say so again.
    await facts(cloud);
    cloud.advance(6_000);
    expect(await report(cloud)).toBe(true);
    await facts(cloud);
    expect(await cloud.asked()).toBe(1);
    cloud.advance(15_000);
    expect(await report(cloud)).toBe(false);
    await beat(cloud);
    cloud.advance(19_000);
    expect((await facts(cloud))?.load).toEqual(load);
    cloud.advance(2_000);
    expect((await facts(cloud))?.load).toBeNull();
  });

  it('gives no load of a machine that has gone offline', async () => {
    const cloud = await setup();
    await beat(cloud);
    cloud.advance(30_000);
    await report(cloud);
    expect((await facts(cloud))?.load).toEqual(load);
    cloud.advance(16_000);
    expect((await facts(cloud))?.load).toBeNull();
  });

  it('keeps no load for a machine with remote access off', async () => {
    const cloud = await setup();
    await beat(cloud);
    await facts(cloud);
    await report(cloud);
    expect((await facts(cloud))?.load).toEqual(load);
    await beat(cloud, false);
    expect((await facts(cloud))?.load).toBeNull();
    await beat(cloud);
    expect((await facts(cloud))?.load).toBeNull();
    await beat(cloud, false);
    expect(await report(cloud)).toBe(false);
    await beat(cloud);
    expect((await facts(cloud))?.load).toBeNull();
  });

  it('gives the facts only to the owner and to whoever has a grant on the whole machine', async () => {
    const cloud = await setup();
    const { machine, network, otherId } = cloud;
    await beat(cloud, true, 'shared');
    const expectOk = async (route: CloudRoute, args: Args) => {
      const answer = await cloud.owner(route, args);
      expect(answer).toMatchObject({ ok: true });
      return answer.value;
    };
    const give = async (on: object, level: string) => {
      const body = { network, to: otherId, on, level, agentsToo: false };
      return cloudRoutes['PUT grants'].result.parse(await expectOk('PUT grants', { body })).id;
    };
    const nothing = async () => expect(await facts(cloud, cloud.other)).toBeUndefined();

    expect(await facts(cloud)).toMatchObject({ id: machine });
    await expectOk('POST networks/:id/machines', { id: network, body: { machines: [machine] } });
    const seen = directory.parse((await cloud.other('GET directory')).value);
    expect(seen.machines).toContainEqual(
      expect.objectContaining({ id: machine, access: 'locked' }),
    );
    await nothing();

    await give({ kind: 'session', machine, session: 'one' }, 'control');
    await nothing();

    const made = await expectOk('POST spaces', { body: { network, name: 'Room' } });
    const space = cloudRoutes['POST spaces'].result.parse(made).id;
    const filled = await expectOk('PUT spaces/:id/people', {
      id: space,
      body: { people: [otherId] },
    });
    const { people } = cloudRoutes['PUT spaces/:id/people'].result.parse(filled);
    await expectOk('PUT spaces/:id/sessions', {
      id: space,
      body: { in: true, machine, session: 'one', people },
    });
    await nothing();

    const view = await give({ kind: 'machine', id: machine }, 'view');
    expect(await facts(cloud, cloud.other)).toMatchObject({ id: machine });
    expect(await facts(cloud, cloud.stranger)).toBeUndefined();
    await expectOk('DELETE grants/:id', { id: view });
    await nothing();
  });

  it('keeps what a machine has while it is offline or has remote access off', async () => {
    const cloud = await setup();
    await beat(cloud);
    expect((await facts(cloud))?.capacity).toBeNull();
    expect(await cloud.engine('PUT engine-capacity', { body: capacity })).toMatchObject({
      ok: true,
    });
    expect((await facts(cloud))?.capacity).toEqual(capacity);
    cloud.advance(60_000);
    expect((await facts(cloud))?.capacity).toEqual(capacity);
    await beat(cloud, false);
    expect(await facts(cloud)).toMatchObject({ capacity, load: null });
  });

  it('gives a machine the others of its person, and shared ones only with agents too', async () => {
    const cloud = await setup();
    const { machine, network, otherId, second, theirs } = cloud;
    await beat(cloud, true, 'shared');
    expect(await listed(cloud.engine)).toEqual([second.id]);
    expect(await listed(second.call)).toEqual([machine]);
    expect(await listed(theirs.call)).toEqual([]);

    const expectOk = async (route: CloudRoute, args: Args) => {
      const answer = await cloud.owner(route, args);
      expect(answer).toMatchObject({ ok: true });
      return answer.value;
    };
    const give = async (on: object, level: string, agentsToo: boolean) => {
      const body = { network, to: otherId, on, level, agentsToo };
      return cloudRoutes['PUT grants'].result.parse(await expectOk('PUT grants', { body })).id;
    };
    await expectOk('POST networks/:id/machines', { id: network, body: { machines: [machine] } });
    await give({ kind: 'session', machine, session: 'one' }, 'control', true);
    const made = await expectOk('POST spaces', { body: { network, name: 'Room' } });
    const space = cloudRoutes['POST spaces'].result.parse(made).id;
    const filled = await expectOk('PUT spaces/:id/people', {
      id: space,
      body: { people: [otherId] },
    });
    const { people } = cloudRoutes['PUT spaces/:id/people'].result.parse(filled);
    await expectOk('PUT spaces/:id/sessions', {
      id: space,
      body: { in: true, machine, session: 'one', people },
    });
    await give({ kind: 'space', id: space }, 'view', true);
    expect(await listed(theirs.call)).toEqual([]);

    const whole = { kind: 'machine', id: machine };
    await give(whole, 'view', false);
    expect(await listed(theirs.call)).toEqual([]);
    expect(await facts(cloud, cloud.other)).toMatchObject({ id: machine });

    const id = await give(whole, 'view', true);
    expect(await listed(theirs.call)).toEqual([machine]);
    await expectOk('DELETE grants/:id', { id });
    expect(await listed(theirs.call)).toEqual([]);
  });

  it('measures a machine that another machine asks about', async () => {
    const cloud = await setup();
    await beat(cloud);
    expect(await report(cloud)).toBe(false);
    expect((await facts(cloud, cloud.second.call))?.load).toEqual(load);
    expect(await cloud.asked()).toBe(1);
    expect(await report(cloud)).toBe(true);
  });

  it('refuses the wrong kind of device, and anyone but the owner as icon setter', async () => {
    const cloud = await setup();
    const { machine, network, otherId } = cloud;
    expect(await cloud.owner('PUT engine-capacity', { body: capacity })).toMatchObject(
      refused('no_access'),
    );
    expect(await setIcon(cloud, cloud.engine)).toMatchObject(refused('no_access'));
    expect(await cloud.owner('POST engine-load', { body: load })).toMatchObject(
      refused('no_access'),
    );
    const shared = await cloud.owner('PUT grants', {
      body: {
        network,
        to: otherId,
        on: { kind: 'machine', id: machine },
        level: 'control-start',
        agentsToo: false,
      },
    });
    expect(shared).toMatchObject({ ok: true });
    expect(await facts(cloud, cloud.other)).toMatchObject({ id: machine });
    expect(await setIcon(cloud, cloud.other)).toMatchObject(refused('no_access'));
    expect(await setIcon(cloud, cloud.owner, 'rocket', randomUUID())).toMatchObject(
      refused('no_access'),
    );
    expect(await setIcon(cloud, cloud.owner, 'teapot')).toMatchObject(refused('invalid'));
    for (const body of [
      { ...capacity, processors: 0 },
      { ...capacity, arch: 'x'.repeat(33) },
    ])
      expect(await cloud.engine('PUT engine-capacity', { body })).toMatchObject(refused('invalid'));
    for (const body of [
      { ...load, processorRecent: 101 },
      { ...load, starting: -1 },
      { ...load, processor: 101 },
      { ...load, memoryUsed: load.memoryTotal + 1 },
    ])
      expect(await cloud.engine('POST engine-load', { body })).toMatchObject(refused('invalid'));
    expect(await cloud.owner('DELETE devices/:id', { id: machine })).toMatchObject({ ok: true });
    expect(await setIcon(cloud, cloud.owner)).toMatchObject(refused('no_access'));
    expect(await facts(cloud)).toBeUndefined();
  });
});

it('dates a machine when it joins, and not again', async () => {
  const f = await createFixture();
  const added = async () => {
    const { value } = await f.a.call('GET machines');
    return cloudRoutes['GET machines'].result.parse(value).machines[0].added;
  };
  const joined = await added();
  expect(joined).toEqual(expect.any(Number));
  f.advance(60_000);
  expect(await f.a.computer.reenroll()).toBe(f.a.machine);
  expect(await added()).toBe(joined);
  // As a row is that was there before the column.
  f.ctx.db.prepare('UPDATE devices SET added=NULL').run();
  await f.a.computer.reenroll();
  expect(await added()).toBeNull();
});

it('says nothing about a stored capacity it cannot read', async () => {
  const f = await createFixture();
  for (const stored of ['{', '{"processors":0}', 'null']) {
    f.ctx.db.prepare('UPDATE devices SET capacity=? WHERE id=?').run(stored, f.a.machine);
    const { value } = await f.a.call('GET machines');
    expect(cloudRoutes['GET machines'].result.parse(value).machines[0].capacity).toBeNull();
  }
});

it('keeps the icon and the capacity over a backup and a restart, and writes no load to disk', async () => {
  const f = await createFixture();
  const root = await mkdtemp(join(tmpdir(), 'machine-facts-'));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  await f.a.call(`PUT machines/${f.a.machine}/icon`, { icon: 'lab' });
  await f.a.call('GET machines');
  await f.a.engine('PUT engine-capacity', capacity);
  expect((await f.a.engine('POST engine-load', load)).value).toEqual({ wanted: true });
  f.advance(1_000);

  for (const { name } of f.ctx.db
    .prepare("SELECT name FROM sqlite_master WHERE type='table'")
    .all())
    expect(JSON.stringify(f.ctx.db.prepare(`SELECT * FROM "${name}"`).all())).not.toContain(
      String(load.memoryTotal),
    );
  for (const name of await readdir(f.data, { recursive: true })) {
    const file = join(f.data, name);
    if ((await stat(file)).isFile())
      expect((await readFile(file)).includes('memoryUsed'), name).toBe(false);
  }

  const snapshot = join(root, 'snapshot'),
    data = join(root, 'restored');
  await f.backup(snapshot);
  // With its removal log, as an operator restores: without one every device is revoked.
  await restoreBackup(snapshot, data, join(f.data, 'removals.sqlite'));
  for (let start = 0; start < 2; start++) {
    const server = await startCloud({ data, origin: f.origin, port: 0, providers: {} });
    try {
      // A restore ends every sign-in.
      const token = secret(),
        device = randomUUID();
      server.ctx.db
        .prepare("INSERT INTO devices(id,kind,person,seen) VALUES(?,'client',?,?)")
        .run(device, f.a.id, Date.now());
      server.ctx.db
        .prepare('INSERT INTO sessions VALUES(?,?,?,?,0,NULL)')
        .run(hash(token), f.a.id, device, Date.now() + 60_000);
      const response = await server.app.inject({
        url: '/v2/machines',
        headers: { host: 'cloud.test', authorization: `Bearer ${token}` },
      });
      expect(response.json().value.machines).toContainEqual(
        expect.objectContaining({ id: f.a.machine, icon: 'lab', capacity, load: null }),
      );
    } finally {
      await server.close();
    }
  }
});
