import { randomUUID } from 'node:crypto';
import { verifyAccessSnapshot } from '@conduit/protocol/network/verify';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { startCloud } from '../../../apps/cloud/main';
import { createFixture } from './network-fixture';

let f: Awaited<ReturnType<typeof createFixture>>;
beforeEach(async () => {
  f = await createFixture();
});
afterEach(async () => {
  await f.close();
});
function report(count: number) {
  return {
    report: randomUUID(),
    last: true,
    machine: { name: 'Laptop', form: 'lite', version: '1', remoteAccess: true, agents: [] },
    connections: [],
    sessions: Array.from({ length: count }, (_, i) => ({
      session: `s${i}`,
      title: `Session ${i}`,
      harness: 'codex',
      state: 'idle',
      space: null,
      openedBy: null,
      controller: null,
      lastActivity: 1,
    })),
  };
}
it('guest sees one shared session only, member sees locked metadata, presence expires at 45 seconds', async () => {
  const { a, b, c, net, invite, network } = f;
  await invite(b, 'Guest');
  await invite(c, 'Member');
  expect((await a.engine('POST heartbeat', report(2))).ok).toBe(true);
  await a.call(`POST ${net}/machines`, { machines: [a.machine] });
  await a.call('PUT grants', {
    network,
    on: { kind: 'session', machine: a.machine, session: 's0' },
    level: 'control',
    to: b.id,
    agentsToo: false,
  });
  const guest = (await b.call('GET directory')).value;
  expect(guest.sessions).toMatchObject([{ session: 's0', access: 'control' }]);
  expect(guest.machines.map((r: { id: string }) => r.id)).toEqual([b.machine]);
  expect(guest.people.map((r: { id: string }) => r.id).sort()).toEqual([b.id, a.id].sort());
  expect((await c.call('GET directory')).value.machines).toContainEqual({
    access: 'locked',
    name: 'Laptop',
    owner: a.id,
    id: a.machine,
  });
  expect((await a.call('GET directory')).value.machines[0].online).toBe(true);
  f.advance(45000);
  expect((await a.call('GET directory')).value.machines[0].online).toBe(false);
});
it('passes on how many turns a session has finished, from engines that say so and beside those that do not', async () => {
  const { a } = f;
  const page = report(2);
  Object.assign(page.sessions[0], { turns: 4 });
  const seen = async () => {
    const { revision, sessions } = (await a.call('GET directory')).value;
    return { revision, turns: sessions.map((s: { turns?: number }) => s.turns) };
  };
  expect((await a.engine('POST heartbeat', page)).ok).toBe(true);
  const before = await seen();
  expect(before.turns).toEqual([4, undefined]);
  Object.assign(page.sessions[0], { turns: 5 });
  await a.engine('POST heartbeat', { ...page, report: randomUUID() });
  const after = await seen();
  expect(after.turns).toEqual([5, undefined]);
  expect(after.revision).toBeGreaterThan(before.revision);
  Object.assign(page.sessions[0], { turns: -1 });
  expect((await a.engine('POST heartbeat', { ...page, report: randomUUID() })).ok).toBe(false);
});
it('signed snapshot reflects a removed device and shared space membership', async () => {
  const { a, b, network, invite, origin } = f;
  await invite(b, 'Member');
  const space = (await a.call('POST spaces', { name: 'shop', network })).value;
  await a.call(`PUT spaces/${space.id}/people`, { people: [b.id] });
  const page = report(1);
  Object.assign(page.sessions[0], { space: space.id });
  Object.assign(page, { agreed: [{ people: [b.id], sessions: ['s0'] }] });
  await a.call(`DELETE devices/${a.device}`, {});
  const { snapshot } = (await a.engine('POST heartbeat', page)).value;
  const result = await verifyAccessSnapshot(snapshot, (await a.engine('GET keys')).value, {
    engine: a.machine,
    issuer: origin,
  });
  expect(result.ok && result.value.revokedDevices).toContain(a.device);
  expect(result.ok && result.value.spaces[0].people).toContain(b.id);
  expect((await b.call('GET directory')).value.sessions[0].access).toBe('view');
});
it('500 sessions on 20 machines in one page under 200 ms', async () => {
  const { a, addDevice } = f;
  for (let i = 0; i < 20; i++) {
    const call = i === 0 ? a.engine : (await addDevice(a.id, `Linux ${i}`)).call;
    expect((await call('POST heartbeat', report(25))).ok).toBe(true);
  }
  const start = performance.now();
  const result = await a.call('GET directory');
  const elapsed = performance.now() - start;
  expect(result.value.sessions).toHaveLength(500);
  expect(result.value.machines).toHaveLength(20);
  expect(elapsed).toBeLessThan(200);
}, 15000);
it('keeps a paginated report atomic and ends shares and invitations for vanished sessions', async () => {
  const { a, b, c, invite, network, link } = f;
  await invite(b, 'Guest');
  await a.engine('POST heartbeat', report(1));
  const on = { kind: 'session', machine: a.machine, session: 's0' };
  await a.call('PUT grants', { network, on, to: b.id, level: 'view', agentsToo: false });
  const pending = await link('Guest', null, [{ on, level: 'view', agentsToo: false }]);
  const page = report(1);
  page.sessions[0].session = 's1';
  await a.engine('POST heartbeat', { ...page, last: false });
  expect((await b.call('GET directory')).value.sessions).toHaveLength(1);
  await a.engine('POST heartbeat', { ...page, sessions: [] });
  expect((await b.call('GET directory')).value.sessions).toHaveLength(0);
  expect((await b.call('GET grants')).value).toEqual([]);
  expect((await c.call(`GET invites/${pending.token}`)).value.shares).toEqual([]);
});
it('remote off cuts routing and visibility never extends from a guest to their agents without permission', async () => {
  const { a, b, invite, network } = f;
  await invite(b, 'Guest');
  const grant = {
    on: { kind: 'machine', id: a.machine },
    network,
    to: b.id,
    level: 'view',
    agentsToo: false,
  };
  await a.call('PUT grants', grant);
  const peer = `GET peers/${a.machine}`;
  expect((await b.call(peer)).ok).toBe(true);
  expect((await b.engine(peer)).error).toBe('no_access');
  await a.call('PUT grants', { ...grant, agentsToo: true });
  expect((await b.engine(peer)).ok).toBe(true);
  const page = report(0);
  page.machine.remoteAccess = false;
  await a.engine('POST heartbeat', page);
  expect((await b.call(peer)).error).toBe('no_access');
  expect((await b.engine(peer)).error).toBe('no_access');
});

import { decodeJwt } from 'jose';

it('scopes past revocations and grants to paths including recently removed grants', async () => {
  const { a, b, c, network, invite, ctx } = f;
  await invite(b, 'Member');
  const grant = (
    await a.call('PUT grants', {
      network,
      on: { kind: 'machine', id: a.machine },
      to: b.id,
      level: 'view',
      agentsToo: false,
    })
  ).value;
  const read = async () => decodeJwt((await a.engine('POST heartbeat', report(0))).value.snapshot);
  await b.call('PUT grants', {
    network,
    on: { kind: 'machine', id: b.machine },
    to: a.id,
    level: 'view',
    agentsToo: false,
  });
  expect((await read()).grants).toEqual([grant]);
  await a.call(`DELETE grants/${grant.id}`, {});
  await b.call(`DELETE devices/${b.device}`, {});
  await c.call(`DELETE devices/${c.device}`, {});
  expect((await read()).revokedDevices).toEqual([b.device]);
  const add = ctx.db.prepare('INSERT INTO revoked_devices(id,until) VALUES(?,?)');
  ctx.db.exec('BEGIN');
  for (let i = 0; i < 5001; i++) add.run(randomUUID(), ctx.clock() + 100000);
  ctx.db.exec('COMMIT');
  expect((await read()).revokedDevices).toEqual([b.device]);
});
it('limits a machine report to 1000 sessions including pages', async () => {
  const page = report(500);
  for (let i = 0; i < 3; i++) {
    const r = await f.a.engine('POST heartbeat', {
      ...page,
      last: i === 2,
      sessions: page.sessions.map((s) => ({ ...s, session: `${s.session + i}x${i}` })),
    });
    expect(r.ok).toBe(i < 2);
  }
});
it('rejects a lead claimed from the wrong machine and an edge between two strangers', async () => {
  const { a, b, c } = f;
  const address = (machine: string) => ({ machine, session: 's0' });
  for (const machine of [a.machine, c.machine]) {
    const edge = {
      kind: 'leads',
      from: address(machine),
      to: address(b.machine),
      lastActivity: 1,
      state: 'active',
    };
    expect((await a.engine('POST heartbeat', { ...report(1), connections: [edge] })).error).toBe(
      'invalid',
    );
  }
});
it('clears the old space when moved to a forbidden space and hides unshared relationships', async () => {
  const { a, b, c, invite, network } = f;
  await invite(b, 'Guest');
  const space = (await a.call('POST spaces', { network, name: 'Private' })).value;
  const page = report(2);
  Object.assign(page.sessions[0], {
    space: space.id,
    controller: c.id,
    openedBy: { machine: c.machine, session: 'hidden' },
  });
  const on = { kind: 'session', machine: a.machine, session: 's0' };
  const edge = {
    kind: 'messages',
    from: { machine: a.machine, session: 's0' },
    to: { machine: a.machine, session: 's1' },
    state: 'active',
    lastActivity: 1,
  };
  await a.engine('POST heartbeat', { ...page, connections: [edge] });
  await a.call('PUT grants', { network, on, level: 'view', to: b.id, agentsToo: false });
  const dir = (await b.call('GET directory')).value;
  expect(dir.sessions).toMatchObject([{ space: null, controller: null, openedBy: null }]);
  expect(dir.connections).toEqual([]);
  await a.call(`PUT spaces/${space.id}/people`, { people: [b.id] });
  const other = (
    await c.call('POST spaces', {
      network: (await c.call('GET account')).value.owned[0].id,
      name: 'Other',
    })
  ).value;
  Object.assign(page.sessions[0], { space: other.id });
  await a.engine('POST heartbeat', page);
  expect(f.ctx.db.prepare('SELECT space FROM assigned WHERE machine=?').all(a.machine)).toEqual([]);
});
it('preserves a revision on identical heartbeats and reports a revoked peer to its owner', async () => {
  const { a } = f;
  await a.engine('POST heartbeat', report(1));
  const revision = (await a.call('GET directory')).value.revision;
  await a.engine('POST heartbeat', report(1));
  expect((await a.call('GET directory')).value.revision).toBe(revision);
  await a.call(`DELETE devices/${a.machine}`, {});
  expect((await a.call(`GET peers/${a.machine}`)).value.revoked).toBe(true);
});
it('space access alone does not allow an agent path', async () => {
  const { a, b, invite, network } = f;
  await invite(b, 'Member');
  const space = (await a.call('POST spaces', { name: 'shared', network })).value;
  await a.call(`PUT spaces/${space.id}/people`, { people: [b.id] });
  const page = report(1);
  Object.assign(page.sessions[0], { space: space.id });
  Object.assign(page, { agreed: [{ people: [b.id], sessions: ['s0'] }] });
  await a.engine('POST heartbeat', page);
  expect((await b.call(`GET peers/${a.machine}`)).ok).toBe(true);
  expect((await b.engine(`GET peers/${a.machine}`)).error).toBe('no_access');
});
it('keeps active sessions first and drops oldest ended sessions at directory capacity', async () => {
  const { ctx, a, addDevice } = f;
  const row = ctx.db.prepare('INSERT INTO live_sessions VALUES(?,?,?)');
  const entry = report(1).sessions[0];
  for (let i = 0; i < 11; i++) {
    const { machine } = await addDevice(a.id, 'large');
    ctx.db.exec('BEGIN');
    for (let j = 0; j < 1000; j++) {
      const session = `session${i * 1000 + j}`;
      row.run(
        machine,
        session,
        JSON.stringify({
          ...entry,
          session,
          state: i === 0 ? 'ended' : 'idle',
          lastActivity: i * 1000 + j,
        }),
      );
    }
    ctx.db.exec('COMMIT');
  }
  const res = await f.app.inject({
    url: '/v2/directory',
    headers: { host: 'cloud.test', authorization: `Bearer ${a.token}` },
  });
  const dir = res.json().value;
  expect(dir.sessions).toHaveLength(10000);
  expect(dir.sessions.some((s: { state: string }) => s.state === 'ended')).toBe(false);
  expect(dir.omittedSessions).toBe(1000);
}, 60000);

import { createSnapshotStore } from '../../../apps/engine/network/access/snapshot-store';

it('refreshes the signed snapshot after 20 seconds and loses access 60 seconds after the last one', async () => {
  const { a, ctx, origin } = f;
  const store = createSnapshotStore({
    issuer: origin,
    engine: a.machine,
    owner: a.id,
    keys: async () => (await a.engine('GET keys')).value,
    clock: ctx.clock,
  });
  try {
    const renew = async () =>
      expect(
        (await store.apply((await a.engine('POST heartbeat', report(0))).value.snapshot)).ok,
      ).toBe(true);
    await renew();
    f.advance(20000);
    await renew();
    f.advance(59999);
    expect(store.read()?.engine).toBe(a.machine);
    f.advance(1);
    expect(store.read()).toBeUndefined();
  } finally {
    store.close();
  }
});
it('keeps revocations for each person when one peer cycles many devices', async () => {
  const { ctx, a, b, invite, network } = f;
  await invite(b, 'Member');
  await a.call('PUT grants', {
    network,
    on: { kind: 'machine', id: a.machine },
    to: b.id,
    level: 'view',
    agentsToo: false,
  });
  const add = ctx.db.prepare('INSERT INTO revoked_devices VALUES(?,?,?)');
  ctx.db.exec('BEGIN');
  add.run(a.device, ctx.clock() + 10000, a.id);
  for (let i = 0; i < 5001; i++) add.run(randomUUID(), ctx.clock() + 50000, b.id);
  ctx.db.exec('COMMIT');
  const response = await a.engine('POST heartbeat', report(0));
  expect(decodeJwt(response.value.snapshot).revokedDevices).toContain(a.device);
});
it('drops another machine’s outgoing message and an unverified controller', async () => {
  const { a, b, invite, network } = f;
  await invite(b, 'Member');
  await b.call('PUT grants', {
    network,
    on: { kind: 'machine', id: b.machine },
    to: a.id,
    level: 'view',
    agentsToo: false,
  });
  await a.engine('POST heartbeat', report(1));
  const page = report(1);
  Object.assign(page.sessions[0], { controller: a.id });
  const from = { machine: a.machine, session: 's0' },
    to = { machine: b.machine, session: 's0' };
  const result = await b.engine('POST heartbeat', {
    ...page,
    connections: [{ kind: 'messages', from, to, state: 'active', lastActivity: 1 }],
  });
  expect(result.ok).toBe(true);
  const dir = (await a.call('GET directory')).value;
  expect(dir.connections).toEqual([]);
  expect(dir.sessions).toContainEqual(
    expect.objectContaining({ machine: b.machine, controller: null }),
  );
});
it('reserves the reader’s sessions and splits remaining capacity between sharing owners', async () => {
  const { a, b, c, network, invite, ctx } = f;
  await invite(b, 'Member');
  await invite(c, 'Member');
  await a.engine('POST heartbeat', report(2));
  const add = ctx.db.prepare('INSERT INTO live_sessions VALUES(?,?,?)');
  for (const who of [b, c]) {
    for (let i = 0; i < 6; i++) {
      const { machine } = await f.addDevice(who.id, 'share');
      expect(
        (
          await who.call('PUT grants', {
            network,
            on: { kind: 'machine', id: machine },
            to: a.id,
            level: 'view',
            agentsToo: false,
          })
        ).ok,
      ).toBe(true);
      ctx.db.exec('BEGIN');
      for (const s of report(1000).sessions)
        add.run(
          machine,
          s.session,
          JSON.stringify({ ...s, title: who.id, lastActivity: who === b ? 100 : 50 }),
        );
      ctx.db.exec('COMMIT');
    }
  }
  const dir = (await a.call('GET directory')).value;
  expect(dir.sessions.filter((s: { machine: string }) => s.machine === a.machine)).toHaveLength(2);
  for (const who of [b, c])
    expect(dir.sessions.filter((s: { title: string }) => s.title === who.id)).toHaveLength(4999);
  expect(dir.omittedSessions).toBe(2002);
  expect(dir.sessions.slice(0, 2).map((s: { machine: string }) => s.machine)).toEqual([
    a.machine,
    a.machine,
  ]);
  ctx.db
    .prepare("UPDATE live_sessions SET value=json_set(value,'$.state','ended') WHERE machine=?")
    .run(a.machine);
  const next = (await a.call('GET directory')).value;
  expect(next.sessions.some((s: { state: string }) => s.state === 'ended')).toBe(false);
}, 60000);
it('includes owned empty spaces and people in the owner snapshot before the first session', async () => {
  const { a, b, network, invite } = f;
  await invite(b, 'Member');
  const space = (await a.call('POST spaces', { network, name: 'Ready' })).value;
  await a.call(`PUT spaces/${space.id}/people`, { people: [b.id] });
  const claims = decodeJwt((await a.engine('POST heartbeat', report(0))).value.snapshot);
  expect(claims.spaces).toContainEqual({
    id: space.id,
    people: expect.arrayContaining([a.id, b.id]),
    sessions: [],
  });
  expect(claims.grants).toContainEqual(
    expect.objectContaining({ on: { kind: 'space', id: space.id }, to: b.id }),
  );
  expect(decodeJwt((await b.engine('POST heartbeat', report(0))).value.snapshot).spaces).toEqual(
    [],
  );
});
it('keeps assigned spaces when the owner has more than a snapshot of empty spaces', async () => {
  const { a, ctx, network } = f;
  const insert = ctx.db.prepare("INSERT INTO spaces VALUES(?,?,?,'space')");
  for (let i = 0; i < 1002; i++) insert.run(randomUUID(), network, a.id);
  const shared = 'ffffffff-ffff-4fff-bfff-ffffffffffff';
  insert.run(shared, network, a.id);
  await f.invite(f.b, 'Member');
  ctx.db.prepare('INSERT INTO space_people VALUES(?,?)').run(shared, f.b.id);
  const active = randomUUID();
  insert.run(active, network, a.id);
  const page = report(1);
  Object.assign(page.sessions[0], { space: active });
  const claims = decodeJwt((await a.engine('POST heartbeat', page)).value.snapshot);
  expect(claims.spaces).toHaveLength(1000);
  expect(claims.spaces).toContainEqual(expect.objectContaining({ id: shared }));
  expect(claims.spaces).toContainEqual(
    expect.objectContaining({ id: active, sessions: [page.sessions[0].session] }),
  );
});

it('fits complete space memberships within the signed snapshot limit', async () => {
  const { a, ctx, network } = f;
  const insert = ctx.db.prepare("INSERT INTO spaces VALUES(?,?,?,'shared')");
  for (let i = 0; i < 100; i++) insert.run(randomUUID(), network, a.id);
  const members = [a.id, ...Array.from({ length: 949 }, () => randomUUID())];
  ctx.spaceMembers = () => members;
  const answer = await a.engine('POST heartbeat', report(0));
  expect(answer.ok).toBe(true);
  const claims = decodeJwt(answer.value.snapshot);
  expect((claims.spaces as unknown[]).length).toBeLessThan(100);
  expect(claims.spaces).toContainEqual(expect.objectContaining({ people: members }));
});

it('marks the owner engines when an empty space loses a guest or is deleted', async () => {
  const { a, b, invite, ctx, network } = f;
  await invite(b, 'Guest');
  const { id } = (await a.call('POST spaces', { network, name: 'Ready' })).value;
  ctx.db.exec(
    'CREATE TEMP TABLE marks(machine TEXT); CREATE TEMP TRIGGER record_mark AFTER INSERT ON access_dirty BEGIN INSERT INTO marks VALUES(new.machine); END;',
  );
  const dirty = () => ctx.db.prepare('SELECT machine FROM marks WHERE machine=?').get(a.machine);
  await a.call(`PUT spaces/${id}/people`, { people: [b.id] });
  ctx.db.exec('DELETE FROM marks');
  expect((await a.call(`PUT spaces/${id}/people`, { people: [] })).ok).toBe(true);
  expect(dirty()).toBeDefined();
  ctx.db.exec('DELETE FROM marks');
  expect((await a.call(`DELETE spaces/${id}`, {})).ok).toBe(true);
  expect(dirty()).toBeDefined();
});
it('omits empty spaces whose owner has been suspended', async () => {
  const { b, invite, ctx, network } = f;
  await invite(b, 'Member');
  const space = await b.call('POST spaces', { network, name: 'Private' });
  expect(space.ok).toBe(true);
  ctx.db
    .prepare('INSERT INTO suspended_members SELECT * FROM members WHERE network=? AND person=?')
    .run(network, b.id);
  ctx.db.prepare('DELETE FROM members WHERE network=? AND person=?').run(network, b.id);
  expect(ctx.db.prepare('SELECT id FROM spaces WHERE id=?').get(space.value.id)).toBeDefined();
  expect(decodeJwt((await b.engine('POST heartbeat', report(0))).value.snapshot).spaces).toEqual(
    [],
  );
});

it('indexes engine marks by person and machine and keeps one mark per engine', async () => {
  const {
    ctx: { db },
    a,
    network,
  } = f;
  const plan = (query: string, key: string) =>
    db
      .prepare(`EXPLAIN QUERY PLAN ${query}`)
      .all(key)
      .map((row) => row.detail)
      .join(' ');
  expect(
    plan("SELECT id FROM devices WHERE kind='engine' AND revoked=0 AND person=?", a.id),
  ).toMatch(/SEARCH devices .*\(person=\?\)/);
  expect(plan('SELECT 1 FROM access_dirty WHERE machine=?', a.machine)).toMatch(
    /SEARCH access_dirty .*\(machine=\?\)/,
  );
  db.exec('DELETE FROM access_dirty');
  const create = db.prepare("INSERT INTO spaces VALUES(?,?,?,'team')");
  for (let n = 0; n < 125; n++) create.run(randomUUID(), network, a.id);
  expect(db.prepare('SELECT machine FROM access_dirty').all()).toEqual([{ machine: a.machine }]);
});

it('marks the engine on a space grant update without a membership change', async () => {
  const {
    ctx: { db },
    a,
    b,
    network,
    invite,
  } = f;
  await invite(b, 'Guest');
  const { id } = (await a.call('POST spaces', { network, name: 'Empty' })).value;
  expect((await a.call(`PUT spaces/${id}/people`, { people: [b.id] })).ok).toBe(true);
  db.exec('DELETE FROM access_dirty');
  expect(
    db.prepare('UPDATE grants SET at=at+1 WHERE network=? AND recipient=?').run(network, b.id)
      .changes,
  ).toBe(1);
  expect(
    db.prepare('SELECT machine FROM access_dirty WHERE machine=?').get(a.machine),
  ).toBeDefined();
});

it('marks the engines when an empty space owner is suspended and resumed', async () => {
  const {
    ctx: { db },
    b,
    network,
    invite,
  } = f;
  await invite(b, 'Member');
  expect((await b.call('POST spaces', { network, name: 'Private' })).ok).toBe(true);
  db.prepare(
    'INSERT INTO suspended_members SELECT * FROM members WHERE network=? AND person=?',
  ).run(network, b.id);
  const marks = db.prepare('SELECT machine FROM access_dirty WHERE machine=?');
  db.exec('DELETE FROM access_dirty');
  db.prepare('DELETE FROM members WHERE network=? AND person=?').run(network, b.id);
  expect(marks.get(b.machine)).toBeDefined();
  db.exec('DELETE FROM access_dirty');
  db.prepare(
    'INSERT INTO members SELECT * FROM suspended_members WHERE network=? AND person=?',
  ).run(network, b.id);
  expect(marks.get(b.machine)).toBeDefined();
});

it('upgrades duplicate marks and replaces triggers that used plain inserts', async () => {
  const {
    ctx: { db },
    network,
    a,
    data,
    origin,
  } = f;
  db.exec(`DELETE FROM migrations WHERE name='indexed-access-marks';
 DELETE FROM access_dirty;
 DROP INDEX devices_person;
 DROP INDEX access_dirty_machine;
 DROP TRIGGER owner_INSERT_members;
 DROP TRIGGER owner_DELETE_members;
 DROP TRIGGER owner_UPDATE_members;
 DROP TRIGGER owner_INSERT_spaces;
 CREATE TRIGGER owner_INSERT_spaces BEFORE INSERT ON spaces BEGIN
   INSERT INTO access_dirty SELECT id FROM devices WHERE kind='engine' AND person=new.owner;
 END;`);
  const create = db.prepare("INSERT INTO spaces VALUES(?,?,?,'old')");
  for (let i = 0; i < 3; i++) create.run(randomUUID(), network, a.id);
  expect(db.prepare('SELECT * FROM access_dirty WHERE machine=?').all(a.machine)).toHaveLength(3);
  await f.app.close();
  const upgraded = await startCloud({ origin, data, providers: {}, port: 0 });
  try {
    const insert = upgraded.ctx.db.prepare("INSERT INTO spaces VALUES(?,?,?,'new')");
    for (let i = 0; i < 3; i++) insert.run(randomUUID(), network, a.id);
    expect(
      upgraded.ctx.db.prepare('SELECT * FROM access_dirty WHERE machine=?').all(a.machine),
    ).toHaveLength(1);
  } finally {
    await upgraded.close();
  }
});

it('lets an engine retire only itself, with the same revocation record as device removal', async () => {
  const { a, b, ctx } = f;
  expect((await a.call('DELETE engine', {})).error).toBe('no_access');
  expect((await a.engine('DELETE engine', { id: b.machine })).error).toBe('invalid');
  expect((await a.engine(`DELETE devices/${a.device}`, {})).error).toBe('no_access');
  expect((await a.engine('DELETE engine', {})).ok).toBe(true);
  expect((await a.engine('GET directory')).ok).toBe(false);
  expect((await b.engine('GET directory')).ok).toBe(true);
  expect((await a.call('GET directory')).ok).toBe(true);
  expect(
    ctx.db.prepare("SELECT device FROM security WHERE who=? AND what='revoked'").all(a.id),
  ).toEqual([{ device: a.machine }]);
});
