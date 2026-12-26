import { randomUUID } from 'node:crypto';
import type { Role } from '@conduit/protocol/network/access';
import {
  type CloudCaller,
  createCloudCaller,
  requestAdmission,
} from '@conduit/protocol/network/cloud-caller';
import { type Directory, networkEvent } from '@conduit/protocol/network/directory';
import { createTestCloud, type TestDevice } from '@conduit/test-support/network/test-cloud';
import { expect, it, onTestFinished } from 'vitest';
import { changes } from '../../../apps/cloud/directory/view';
import { createFixture } from './network-fixture';

function heartbeat(name: string, space: string, people: string[]) {
  return {
    report: randomUUID(),
    last: true,
    machine: { name, form: 'lite' as const, version: '1', remoteAccess: true, agents: [] },
    connections: [],
    sessions: [
      {
        session: name,
        title: name,
        harness: 'codex',
        state: 'idle' as const,
        space,
        openedBy: null,
        controller: null,
        lastActivity: 1,
      },
    ],
    agreed: people.length ? [{ sessions: [name], people }] : [],
  };
}

interface Member {
  id: string;
  machine: string;
  publish(page: ReturnType<typeof heartbeat>): Promise<{ ok: boolean }>;
  directory(): Promise<Directory>;
}

async function contract(a: Member, b: Member, c: Member, space: string) {
  expect((await a.publish(heartbeat('first', space, [b.id]))).ok).toBe(true);
  expect((await b.publish(heartbeat('second', space, []))).ok).toBe(true);
  expect((await c.publish(heartbeat('stranger', space, [a.id, b.id]))).ok).toBe(true);
  expect((await a.directory()).sessions).toEqual([
    expect.objectContaining({ session: 'first', space, access: 'owner' }),
  ]);
  expect((await b.directory()).sessions).toContainEqual(
    expect.objectContaining({
      session: 'second',
      space: null,
      access: 'owner',
    }),
  );

  expect((await b.publish(heartbeat('second', space, [a.id]))).ok).toBe(true);
  const from = (session: string, machine: string, access: 'owner' | 'view') =>
    expect.objectContaining({
      session,
      machine,
      space,
      access,
      ...(access === 'view' && { online: true, machineName: session }),
    });
  expect((await a.directory()).sessions).toEqual(
    expect.arrayContaining([from('first', a.machine, 'owner'), from('second', b.machine, 'view')]),
  );
  expect((await b.directory()).sessions).toEqual(
    expect.arrayContaining([from('first', a.machine, 'view'), from('second', b.machine, 'owner')]),
  );
  expect((await c.directory()).sessions).toEqual([
    expect.objectContaining({ session: 'stranger', space: null, access: 'owner' }),
  ]);
  expect((await a.directory()).machines.map(({ id }) => id)).toEqual([a.machine]);
  expect((await b.directory()).machines.map(({ id }) => id)).toEqual([b.machine]);
  expect((await c.directory()).machines.map(({ id }) => id)).toEqual([c.machine]);
}

async function lockedRows(
  owner: Member,
  reader: Member,
  bring: (machine: string) => Promise<{ ok: boolean }>,
  makeGuest: () => Promise<{ ok: boolean }>,
) {
  expect((await bring(owner.machine)).ok).toBe(true);
  const sees = async () => {
    const directory = await reader.directory();
    expect(directory.sessions).toContainEqual(
      expect.objectContaining({ machine: owner.machine, session: 'first', access: 'view' }),
    );
    return directory.machines.filter(({ id }) => id === owner.machine);
  };
  expect(await sees()).toEqual([
    { id: owner.machine, owner: owner.id, name: 'first', access: 'locked' },
  ]);
  expect((await makeGuest()).ok).toBe(true);
  expect(await sees()).toEqual([]);
}

it('the real Cloud admits each space member’s own reports after that member agrees', async () => {
  const { a, b, c, network, invite, advance } = await createFixture();
  await invite(b, 'Member');
  const made = await a.call('POST spaces', { network, name: 'Release' });
  expect(made.ok).toBe(true);
  const space: string = made.value.id;
  expect((await a.call(`PUT spaces/${space}/people`, { people: [b.id] })).ok).toBe(true);
  const member = (person: typeof a): Member => ({
    id: person.id,
    machine: person.machine,
    publish: (page) => person.engine('POST heartbeat', page),
    directory: async () => (await person.call('GET directory')).value,
  });
  await contract(member(a), member(b), member(c), space);
  await lockedRows(
    member(a),
    member(b),
    (machine) => a.call(`POST networks/${network}/machines`, { machines: [machine] }),
    async () => {
      const roles: Role[] = (await a.call(`GET networks/${network}/roles`)).value;
      const guest = roles.find(({ name }) => name === 'Guest');
      if (!guest) throw Error('Missing Guest role');
      return a.call(`PATCH networks/${network}/people/${b.id}`, { role: guest.id });
    },
  );
  const before = await member(b).directory();
  advance(46_000);
  const after = await member(b).directory();
  const patch = changes(before, after);
  expect(networkEvent.parse(patch).t).toBe('directory');
  expect(patch.changed.sessions).toContainEqual(
    expect.objectContaining({ machine: a.machine, session: 'first', online: false }),
  );
  expect(patch.changed.machines.some(({ id }) => id === a.machine)).toBe(false);
  expect((await member(c).directory()).sessions.some(({ machine }) => machine === a.machine)).toBe(
    false,
  );
});

it('the test Cloud mirrors access and agreement for sessions on two members’ machines', async () => {
  const cloud = await createTestCloud();
  onTestFinished(() => cloud.close());
  const a = cloud.person('Alice');
  const b = cloud.person('Bob');
  const c = cloud.person('Chris');
  cloud.addMember(a.network, b.id);
  const member = async (person: typeof a): Promise<Member & { client: CloudCaller }> => {
    const client = await cloud.device(person.id, 'client');
    const engine = await cloud.device(person.id, 'engine');
    const access = async (device: TestDevice): Promise<CloudCaller> => {
      const bare = createCloudCaller({ origin: cloud.origin, token: async () => null });
      const admission = await requestAdmission(bare, cloud.origin, device.keys);
      if (!admission.ok) throw Error(admission.error);
      return createCloudCaller({ origin: cloud.origin, token: async () => admission.value.token });
    };
    const session = await access(client);
    const host = await access(engine);
    return {
      id: person.id,
      machine: engine.id,
      client: session,
      publish: (page) => host.call('POST heartbeat', { body: page }),
      directory: async () => {
        const reply = await session.call('GET directory');
        if (!reply.ok) throw Error(reply.error);
        return reply.value;
      },
    };
  };
  const [first, second, outsider] = await Promise.all([member(a), member(b), member(c)]);
  const space = randomUUID();
  const seed = {
    id: space,
    name: 'Release',
    network: a.network,
    owner: a.id,
    people: [b.id],
    sessions: [],
  };
  cloud.setSpaces([seed]);
  await contract(first, second, outsider, space);
  const params = { id: a.network };
  await lockedRows(
    first,
    second,
    (machine) =>
      first.client.call('POST networks/:id/machines', { params, body: { machines: [machine] } }),
    async () => {
      const roles = await first.client.call('GET networks/:id/roles', { params });
      if (!roles.ok) throw Error(roles.error);
      const guest = roles.value.find(({ name }) => name === 'Guest');
      if (!guest) throw Error('Missing Guest role');
      return first.client.call('PATCH networks/:id/people/:person', {
        params: { ...params, person: b.id },
        body: { role: guest.id },
      });
    },
  );
  expect(() =>
    cloud.setSpaces([{ ...seed, sessions: [{ machine: outsider.machine, session: 'stranger' }] }]),
  ).toThrow();
  cloud.setSpaces([{ ...seed, sessions: [{ machine: second.machine, session: 'second' }] }]);
  expect((await first.directory()).sessions).toContainEqual(
    expect.objectContaining({
      session: 'second',
      machine: second.machine,
      space,
      access: 'view',
    }),
  );
});
