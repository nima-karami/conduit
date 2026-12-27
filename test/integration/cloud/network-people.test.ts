import type { Role } from '@conduit/protocol/network/access';
import { type ActivityEntry, activityEntry } from '@conduit/protocol/network/cloud-api';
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
const reviewer = { name: 'Reviewer', permissions: ['library.propose'], maxLevel: 'view' };
it('admin cannot change owner or another admin or create permissions they lack', async () => {
  const { a, b, c, invite, net } = f;
  await invite(b, 'Admin');
  await invite(c, 'Admin');
  for (const who of [a, c])
    expect((await b.call(`DELETE ${net}/people/${who.id}`, {})).error).toBe('no_access');
  expect(
    (await b.call(`POST ${net}/roles`, { ...reviewer, permissions: ['network.manage'] })).error,
  ).toBe('invalid');
  expect((await a.call('DELETE account', {})).error).toBe('conflict');
});
it('role revision conflicts, replacements and an immediate level change on an open client', async () => {
  const { a, b, net, invite, network } = f;
  await invite(b, 'Admin');
  const role = (await a.call(`POST ${net}/roles`, reviewer)).value;
  const path = `${net}/roles/${role.id}`;
  const on = { kind: 'machine', id: a.machine };
  expect(
    (await a.call('PUT grants', { network, on, to: b.id, level: 'control', agentsToo: true })).ok,
  ).toBe(true);
  expect((await a.call(`PATCH ${net}/people/${b.id}`, { role: role.id })).ok).toBe(true);
  expect((await b.call('GET grants')).value[0].level).toBe('view');
  expect((await b.call(`GET ${net}/activity`)).error).toBe('no_access');
  expect(
    (await a.call('PUT grants', { network, on, to: b.id, level: 'control', agentsToo: false }))
      .error,
  ).toBe('no_access');
  const next = { ...reviewer, name: 'Review', revision: role.revision };
  expect((await a.call(`PUT ${path}`, next)).value.revision).toBe(2);
  expect((await a.call(`PUT ${path}`, next)).current.revision).toBe(2);
  const assign = (revision: number) =>
    a.call(`PATCH ${net}/people/${b.id}`, { role: role.id, revision });
  expect((await assign(1)).error).toBe('conflict');
  expect((await assign(2)).ok).toBe(true);
  expect((await a.call(`DELETE ${path}`, {})).error).toBe('conflict');
  const guest = (await a.call(`GET ${net}/roles`)).value.find((r: Role) => r.name === 'Guest');
  expect((await a.call(`DELETE ${path}`, { replacement: guest.id })).ok).toBe(true);
  expect(f.ctx.roleOf(b.id, network)?.name).toBe('Guest');
});
it('one copied link admits one person and copied Control waits for confirmation', async () => {
  const { a, b, c, link, net } = f;
  const on = { kind: 'machine', id: a.machine };
  const { token, invite } = await link('Guest', null, [{ on, level: 'control', agentsToo: false }]);
  const use = `POST invites/${token}/answer`;
  expect((await b.call(use, { accept: true })).value.waiting).toBe(true);
  expect((await c.call(use, { accept: true })).ok).toBe(false);
  expect((await b.call('GET grants')).value).toEqual([]);
  expect((await a.call(`POST ${net}/invites/${invite.id}/confirm`, { accept: true })).ok).toBe(
    true,
  );
  expect((await b.call('GET grants')).value[0].level).toBe('control');
  expect((await c.call(use, { accept: true })).ok).toBe(false);
});
it('email, expiry, decline, cancel and duplicate answers are enforced', async () => {
  const { a, b, c, link, net } = f;
  const { token } = await link('Guest', b.email);
  const use = `POST invites/${token}/answer`;
  expect((await c.call(use, { accept: true })).error).toBe('no_access');
  const decline = () => b.call(use, { accept: false });
  const answer = await decline();
  expect(answer.value).toEqual({ network: null, waiting: false });
  expect(await decline()).toEqual(answer);
  expect((await c.call(use, { accept: false })).error).toBe('expired');
  expect((await b.call(use, { accept: true })).ok).toBe(false);
  const copy = await link('Member');
  await a.call(`DELETE ${net}/invites/${copy.invite.id}`, {});
  expect((await b.call(`POST invites/${copy.token}/answer`, { accept: true })).ok).toBe(false);
  const exp = await link('Guest');
  f.elapse(7 * 86400000);
  expect((await decline()).error).toBe('expired');
  expect((await b.call(`POST invites/${exp.token}/answer`, { accept: true })).ok).toBe(false);
});
it('member machine stays theirs and leaving removes requests, grants and membership', async () => {
  const { a, b, invite, net, network, ctx, addDevice } = f;
  await invite(b, 'Member');
  const [aliceShare, bobShare] = await Promise.all([
    addDevice(a.id, 'Alice’s lab'),
    addDevice(b.id, 'Bob’s lab'),
  ]);
  const on = { kind: 'machine', id: b.machine };
  const back = { kind: 'machine', id: a.machine };
  expect((await a.call(`POST ${net}/machines`, { machines: [a.machine] })).ok).toBe(true);
  expect((await b.call(`POST ${net}/machines`, { machines: [b.machine] })).ok).toBe(true);
  expect(
    (await a.call('PUT grants', { network, to: b.id, on, level: 'control', agentsToo: true }))
      .error,
  ).toBe('no_access');
  const asks = [
    await a.call('POST access-requests', { on }),
    await b.call('POST access-requests', { on: back }),
  ];
  expect(asks.map(({ ok }) => ok)).toEqual([true, true]);
  const gave = [
    await a.call('PUT grants', {
      network,
      to: b.id,
      on: { kind: 'machine', id: aliceShare.machine },
      level: 'view',
      agentsToo: true,
    }),
    await b.call('PUT grants', {
      network,
      to: a.id,
      on: { kind: 'machine', id: bobShare.machine },
      level: 'view',
      agentsToo: true,
    }),
  ];
  expect(gave.map(({ ok }) => ok)).toEqual([true, true]);
  for (const person of [a, b]) {
    expect((await person.call('GET access-requests')).value).toEqual(
      expect.arrayContaining(asks.map(({ value }) => expect.objectContaining({ id: value.id }))),
    );
    expect((await person.call('GET grants')).value).toEqual(
      expect.arrayContaining(gave.map(({ value }) => expect.objectContaining({ id: value.id }))),
    );
  }
  expect((await b.call(`POST ${net}/leave`, {})).ok).toBe(true);
  for (const person of [a, b]) {
    expect((await person.call('GET access-requests')).value).toEqual([]);
    expect((await person.call('GET grants')).value).toEqual([]);
  }
  expect(ctx.members(network)).toEqual([a.id]);
  expect(
    (await a.call('GET directory')).value.machines.map(({ id }: { id: string }) => id),
  ).not.toContain(b.machine);
  expect(
    (await b.call('GET directory')).value.machines.map(({ id }: { id: string }) => id),
  ).not.toContain(a.machine);
});
it('handover waits for acceptance, deletion clears shares, invites and calls library lifecycle', async () => {
  const { a, b, invite, net, ctx, network, link } = f;
  const events: unknown[] = [];
  ctx.onLifecycle((event) => events.push(event));
  await invite(b, 'Member');
  const pending = await link('Guest');
  await a.call(`POST ${net}/hand-over`, { to: b.id });
  expect(ctx.ownerOf(network)).toBe(a.id);
  expect((await b.call('GET hand-overs')).value[0].network).toBe(network);
  expect((await b.call(`POST ${net}/hand-over/answer`, { accept: true })).ok).toBe(true);
  expect(ctx.roleOf(a.id, network)?.name).toBe('Admin');
  expect((await a.call(`DELETE ${net}`, { name: "Alice's network" })).ok).toBe(false);
  expect((await b.call(`DELETE ${net}`, { name: "Alice's network" })).ok).toBe(true);
  expect(events).toContainEqual({ t: 'network-deleted', network });
  expect((await a.call(`GET invites/${pending.token}`)).ok).toBe(false);
  expect(ctx.members(network)).toEqual([]);
});
it('shared space gives View only and nobody can add another owner’s session', async () => {
  const { a, b, invite, network, ctx } = f;
  await invite(b, 'Member');
  const space = (await a.call('POST spaces', { network, name: 'shop' })).value;
  const path = `PUT spaces/${space.id}`;
  expect((await a.call(`${path}/people`, { people: [b.id] })).ok).toBe(true);
  const item = { machine: b.machine, session: 'local', in: true, people: [a.id] };
  expect((await a.call(`${path}/sessions`, item)).error).toBe('no_access');
  expect((await b.call(`${path}/sessions`, { ...item, people: [] })).error).toBe('conflict');
  expect((await b.call(`${path}/sessions`, item)).ok).toBe(true);
  expect(ctx.spaceMembers(space.id).sort()).toEqual([a.id, b.id].sort());
  expect((await b.call('GET grants')).value[0].level).toBe('view');
  expect(
    (await a.call(`${path}/sessions`, { machine: item.machine, session: item.session, in: false }))
      .ok,
  ).toBe(true);
});
it('engine tokens cannot read or change grants and activity rejects unknown fields', async () => {
  const { a, network } = f;
  for (const method of ['GET', 'PUT'])
    expect((await a.engine(`${method} grants`)).error).toBe('no_access');
  const entry: ActivityEntry = { id: network, who: a.id, what: 'left', at: 1 };
  expect(activityEntry.safeParse({ ...entry, content: 'private' }).success).toBe(false);
  expect(() =>
    f.ctx.record(network, {
      who: a.id,
      what: 'left',
      // @ts-expect-error Activity never contains content.
      content: 'private',
    }),
  ).toThrow();
});
it('a session-only invite, access request answer, removal and cancellation leave typed history', async () => {
  const { a, b, c, link, invite, net, network } = f;
  const on = { kind: 'session', machine: a.machine, session: 'work' };
  const { token } = await link('Guest', b.email, [{ on, level: 'view', agentsToo: false }]);
  const preview = (await c.call(`GET invites/${token}`)).value;
  expect(preview.shares[0].level).toBe('view');
  expect((await b.call(`POST invites/${token}/answer`, { accept: true })).value).toEqual({
    network,
    waiting: false,
  });
  expect((await b.call('GET grants')).value).toMatchObject([{ on, level: 'view' }]);
  await invite(c, 'Member');
  await a.call(`POST ${net}/machines`, { machines: [a.machine] });
  const resource = { kind: 'machine', id: a.machine };
  const ask = (await c.call('POST access-requests', { on: resource })).value;
  expect((await a.call(`POST access-requests/${ask.id}/answer`, { level: 'control' })).ok).toBe(
    true,
  );
  expect((await c.call('GET grants')).value).toMatchObject([
    { on: resource, network, level: 'control' },
  ]);
  expect((await a.call(`DELETE ${net}/people/${c.id}`, {})).ok).toBe(true);
  expect((await c.call('GET grants')).value).toEqual([]);
  expect((await a.call(`GET ${net}/activity`)).value.map((v: ActivityEntry) => v.what)).toEqual(
    expect.arrayContaining(['invited', 'joined', 'shared', 'removed']),
  );
});
it('rolls back network deletion when a lifecycle listener fails', async () => {
  const { ctx, network, a, net } = f;
  ctx.onLifecycle(() => {
    throw Error('rollback');
  });
  expect((await a.call(`DELETE ${net}`, { name: "Alice's network" })).ok).toBe(false);
  expect(ctx.ownerOf(network)).toBe(a.id);
});
it('uses each built-in permission for authenticated members', async () => {
  const { a, b, c, invite, ctx, net, network } = f;
  await invite(b, 'Admin');
  await invite(c, 'Guest');
  for (const caller of [a, b, c]) {
    const person = (await caller.call('GET account')).value.id;
    for (const p of permission.options)
      expect(ctx.permit(person, network, p), p).toBe(
        caller === a || (caller === b && p !== 'network.manage'),
      );
    expect((await caller.call(`GET ${net}/invites`)).ok).toBe(caller !== c);
    expect((await caller.call(`GET ${net}/activity`)).ok).toBe(caller !== c);
    expect((await caller.call(`POST ${net}/machines`, { machines: [caller.machine] })).ok).toBe(
      caller !== c,
    );
    expect((await caller.call(`POST ${net}/roles`, { ...reviewer, name: person })).ok).toBe(
      caller !== c,
    );
    expect((await caller.call(`PATCH ${net}`, { name: 'Network' })).ok).toBe(caller === a);
  }
  expect(
    (await a.call(`POST ${net}/roles`, { ...reviewer, permissions: ['network.manage'] })).error,
  ).toBe('invalid');
  expect((await a.call(`POST ${net}/leave`, {})).error).toBe('no_access');
  expect((await b.call(`POST ${net}/machines`, { machines: [a.machine] })).error).toBe('no_access');
});
it('a Guest sees only who shares with them and what is shared, a Member also the people and locked machines', async () => {
  const { a, b, c, invite, network, net } = f;
  await invite(b, 'Guest');
  await invite(c, 'Member');
  expect((await c.call(`POST ${net}/machines`, { machines: [c.machine] })).ok).toBe(true);
  type Seen = { people: { id: string }[]; machines: { id: string; access: string }[] };
  const seen = async (who: typeof a) => {
    const { people, machines }: Seen = (await who.call('GET directory')).value;
    return {
      people: people.map(({ id }) => id).sort(),
      machines: Object.fromEntries(machines.map(({ id, access }) => [id, access])),
    };
  };
  expect(await seen(b)).toEqual({ people: [b.id], machines: { [b.machine]: 'owner' } });
  const on = { kind: 'machine', id: a.machine };
  const share = { network, on, to: b.id, level: 'view', agentsToo: false };
  const { value } = await a.call('PUT grants', share);
  expect(await seen(b)).toEqual({
    people: [a.id, b.id].sort(),
    machines: { [b.machine]: 'owner', [a.machine]: 'view' },
  });
  expect((await a.call(`DELETE grants/${value.id}`, {})).ok).toBe(true);
  expect(await seen(b)).toEqual({ people: [b.id], machines: { [b.machine]: 'owner' } });
  expect(await seen(a)).toEqual({
    people: [a.id, b.id, c.id].sort(),
    machines: { [a.machine]: 'owner', [c.machine]: 'locked' },
  });
  expect((await seen(c)).people).toEqual([a.id, b.id, c.id].sort());
});
it("not even the network's owner can share a member's machine or a session on it", async () => {
  const { a, b, c, invite, network, net } = f;
  await invite(b, 'Member');
  await invite(c, 'Guest');
  expect((await b.call(`POST ${net}/machines`, { machines: [b.machine] })).ok).toBe(true);
  for (const on of [
    { kind: 'machine', id: b.machine },
    { kind: 'session', machine: b.machine, session: 's' },
  ]) {
    const share = { network, on, level: 'view', agentsToo: false };
    for (const caller of [a, c])
      for (const to of [a.id, c.id])
        expect((await caller.call('PUT grants', { ...share, to })).error).toBe('no_access');
    expect((await b.call('PUT grants', { ...share, to: a.id })).ok).toBe(true);
  }
});
it('adopt keeps the original home after receiving an older network and creates a home after giving up the last', async () => {
  const { a, b, c, invite, network, net, ctx } = f;
  await invite(b, 'Member');
  const home = (await b.call('GET account')).value.owned[0].id;
  const transfer = `POST ${net}/hand-over`;
  expect((await b.call(transfer, { to: a.id })).ok).toBe(false);
  await a.call(transfer, { to: b.id });
  expect((await c.call(`${transfer}/answer`, { accept: true })).ok).toBe(false);
  await b.call(`${transfer}/answer`, { accept: true });
  const adopted = await b.engine('POST spaces/adopt', { name: 'test' });
  expect(ctx.spaceNetwork(adopted.value.id)).toBe(home);
  expect((await b.engine('POST spaces/adopt', { name: 'test' })).value.id).toBe(adopted.value.id);
  const fresh = (await a.call('GET account')).value.owned[0];
  expect(fresh.id).not.toBe(network);
  await a.call(`DELETE networks/${fresh.id}`, { name: fresh.name });
  expect(
    ctx.ownerOf(
      ctx.spaceNetwork((await a.engine('POST spaces/adopt', { name: 'new' })).value.id) ?? '',
    ),
  ).toBe(a.id);
});
it('drops missing shares while preserving the stronger grant and agent access', async () => {
  const { a, b, invite, network, link } = f;
  await invite(b, 'Member');
  const on = { kind: 'machine', id: a.machine };
  await a.call('PUT grants', { network, to: b.id, on, level: 'control', agentsToo: true });
  const space = (await a.call('POST spaces', { network, name: 'sp' })).value;
  const { token } = await link('Guest', b.email, [
    { on, level: 'view', agentsToo: false },
    { on: { kind: 'space', id: space.id }, level: 'view', agentsToo: false },
    {
      on: { kind: 'session', machine: a.machine, session: 'x'.repeat(128) },
      level: 'view',
      agentsToo: false,
    },
  ]);
  await a.call(`DELETE spaces/${space.id}`, {});
  expect((await b.call(`GET invites/${token}`)).value.shares).toHaveLength(2);
  expect((await b.call(`POST invites/${token}/answer`, { accept: true })).ok).toBe(true);
  expect((await b.call('GET grants')).value).toContainEqual(
    expect.objectContaining({ on, level: 'control', agentsToo: true }),
  );
});
it('strangers cannot confirm, cancel, delete a space, unshare or answer requests', async () => {
  const { a, b, c, network, net, invite, link } = f;
  await invite(b, 'Member');
  const on = { kind: 'machine', id: a.machine };
  const control = await link('Guest', null, [{ on, level: 'control', agentsToo: false }]);
  await b.call(`POST invites/${control.token}/answer`, { accept: true });
  const inv = `${net}/invites/${control.invite.id}`;
  const space = (await a.call('POST spaces', { network, name: 'sp' })).value;
  const grant = (
    await a.call('PUT grants', { network, on, to: b.id, level: 'view', agentsToo: false })
  ).value;
  await a.call(`POST ${net}/machines`, { machines: [a.machine] });
  const ask = (await b.call('POST access-requests', { on })).value;
  for (const path of [
    `POST ${inv}/confirm`,
    `DELETE ${inv}`,
    `DELETE spaces/${space.id}`,
    `DELETE grants/${grant.id}`,
    `POST access-requests/${ask.id}/answer`,
  ]) {
    expect(
      (
        await c.call(
          path,
          path.endsWith('confirm')
            ? { accept: true }
            : path.endsWith('answer')
              ? { level: 'control' }
              : {},
        )
      ).error,
    ).toBe('no_access');
  }
  await a.call(`POST ${inv}/confirm`, { accept: false });
  expect(
    (await a.call(`GET ${net}/activity`)).value.some((e: ActivityEntry) => e.what === 'declined'),
  ).toBe(false);
  expect(
    (await c.call('POST access-requests', { on: { kind: 'machine', id: crypto.randomUUID() } }))
      .error,
  ).toBe('no_access');
});
it('admin can cancel and demotion removes machines, grants and pending invitations', async () => {
  const { a, b, c, invite, link, net, network } = f;
  await invite(b, 'Admin');
  const first = await link('Guest');
  expect((await b.call(`DELETE ${net}/invites/${first.invite.id}`, {})).ok).toBe(true);
  const guest = (await a.call(`GET ${net}/roles`)).value.find((r: Role) => r.name === 'Guest');
  const item = (await b.call(`POST ${net}/invites`, { role: guest.id, shares: [], email: null }))
    .value;
  await b.call(`POST ${net}/machines`, { machines: [b.machine] });
  await b.call('PUT grants', {
    on: { kind: 'machine', id: b.machine },
    network,
    to: a.id,
    level: 'view',
    agentsToo: false,
  });
  await a.call(`PATCH ${net}/people/${b.id}`, { role: guest.id });
  expect((await a.call('GET grants')).value).toHaveLength(0);
  expect(
    (await c.call(`POST invites/${item.url.split('/').pop()}/answer`, { accept: true })).ok,
  ).toBe(false);
});
it('engine activity is idempotent and control ending survives removal', async () => {
  const { a, b, invite, net, network } = f;
  await invite(b, 'Member');
  const on = { kind: 'session', machine: a.machine, session: 's' };
  await a.call('PUT grants', { on, network, to: b.id, level: 'control', agentsToo: false });
  const body = { id: crypto.randomUUID(), session: 's', who: b.id, what: 'control-given' };
  for (let i = 0; i < 2; i++) expect((await a.engine('POST engine-activity', body)).ok).toBe(true);
  await a.call(`DELETE ${net}/people/${b.id}`, {});
  expect(
    (
      await a.engine('POST engine-activity', {
        ...body,
        id: crypto.randomUUID(),
        what: 'control-ended',
      })
    ).ok,
  ).toBe(true);
  const history = (await a.call(`GET ${net}/activity`)).value;
  expect(history.filter((e: ActivityEntry) => e.id === body.id)).toHaveLength(1);
  expect(history[0].what).toBe('control-ended');
});
it('private or unchanged assignments never create sharing entries, cleanup removes shares and old history', async () => {
  const { a, b, network, net, invite, ctx } = f;
  await invite(b, 'Guest');
  const { id } = (await a.call('POST spaces', { network, name: 'sp' })).value;
  const path = `PUT spaces/${id}/sessions`;
  const address = { machine: a.machine, session: 's' };
  const item = { ...address, in: true, people: [] };
  await a.call(path, item);
  await a.call(`PUT spaces/${id}/people`, { people: [b.id] });
  await a.call(path, item);
  for (let i = 0; i < 2; i++) await a.call(path, { ...address, in: false });
  const events = (await a.call(`GET ${net}/activity`)).value.filter(
    (e: ActivityEntry) => e.on?.kind === 'session',
  );
  expect(events).toHaveLength(1);
  await a.call(`DELETE spaces/${id}`, {});
  expect((await b.call('GET grants')).value).toHaveLength(0);
  await a.call('PUT grants', {
    network,
    to: b.id,
    on: { kind: 'machine', id: a.machine },
    level: 'view',
    agentsToo: false,
  });
  await a.call(`DELETE devices/${a.machine}`, {});
  expect((await b.call('GET grants')).value).toHaveLength(0);
  f.advance(401 * 86400000);
  for (const table of ['activity', 'security'])
    expect(ctx.db.prepare(`SELECT * FROM ${table}`).all()).toHaveLength(0);
});
it('limits pending links and email sends even after cancellation', async () => {
  const { a, net } = f;
  const role = (await a.call(`GET ${net}/roles`)).value.find((r: Role) => r.name === 'Guest').id;
  const issue = (email: string | null) =>
    a.call(`POST ${net}/invites`, { role, shares: [], email });
  for (let i = 0; i < 50; i++) expect((await issue('test@example.org')).ok).toBe(true);
  expect((await issue('test@example.org')).error).toBe('limit');
  for (let i = 0; i < 50; i++) expect((await issue(null)).ok).toBe(true);
  expect((await issue(null)).error).toBe('limit');
}, 15000);

import { permission } from '@conduit/protocol/network/access';

it('reserves the owner share and caps each member at one quarter of network quotas', async () => {
  const { a, b, network, invite, ctx } = f;
  await invite(b, 'Member');
  for (let i = 0; i < 125; i++)
    ctx.db
      .prepare('INSERT INTO spaces VALUES(?,?,?,?)')
      .run(crypto.randomUUID(), network, b.id, 's');
  expect((await b.call('POST spaces', { network, name: 'extra' })).error).toBe('limit');
  expect((await a.call('POST spaces', { network, name: 'mine' })).ok).toBe(true);
  for (let i = 0; i < 750; i++)
    ctx.db
      .prepare('INSERT INTO grants VALUES(?,?,?,?,?,?,?,?)')
      .run(
        crypto.randomUUID(),
        network,
        b.id,
        a.id,
        JSON.stringify({ kind: 'session', session: `s${i}`, machine: b.machine }),
        'view',
        0,
        1,
      );
  expect(
    (
      await b.call('PUT grants', {
        network,
        to: a.id,
        on: { kind: 'machine', id: b.machine },
        level: 'view',
        agentsToo: false,
      })
    ).error,
  ).toBe('limit');
});
it('rotates a pending invitation only for someone allowed to make it', async () => {
  const { a, b, c, net, link } = f;
  const first = await link('Guest');
  const route = `POST ${net}/invites/${first.invite.id}/link`;
  expect((await c.call(route)).ok).toBe(false);
  const rotated = await a.call(route);
  expect(rotated.ok).toBe(true);
  const token = rotated.value.url.split('/').pop();
  expect((await b.call(`GET invites/${first.token}`)).ok).toBe(false);
  expect((await b.call(`POST invites/${token}/answer`, { accept: true })).ok).toBe(true);
  expect((await a.call(route)).ok).toBe(false);
  const exp = await link('Guest');
  f.elapse(7 * 86400000);
  expect((await a.call(`POST ${net}/invites/${exp.invite.id}/link`)).ok).toBe(false);
});
it('lists outgoing and incoming handovers and refuses acceptance after cancellation', async () => {
  const { a, b, c, net, invite, network } = f;
  await invite(b, 'Member');
  await a.call(`POST ${net}/hand-over`, { to: b.id });
  for (const user of [a, b])
    expect((await user.call('GET hand-overs')).value).toEqual([
      expect.objectContaining({ network, from: a.id, to: b.id }),
    ]);
  expect((await c.call('GET hand-overs')).value).toEqual([]);
  expect((await a.call(`DELETE ${net}/hand-over`)).ok).toBe(true);
  expect((await b.call(`POST ${net}/hand-over/answer`, { accept: true })).ok).toBe(false);
});

it('charges renewals to their own hourly allowance even with a full invite list', async () => {
  const { a, b, ctx, net, link } = f;
  const first = await link('Guest', b.email);
  const path = `POST ${net}/invites/${first.invite.id}/link`;
  const fill = ctx.db.prepare(
    'INSERT INTO invites SELECT ?,network,author,?,role,email,shares,expires,NULL FROM invites WHERE id=?',
  );
  for (let i = 0; i < 99; i++) fill.run(crypto.randomUUID(), crypto.randomUUID(), first.invite.id);
  for (let i = 0; i < 60; i++) expect((await a.call(path)).ok).toBe(true);
  expect((await a.call(path)).error).toBe('limit');
  expect(ctx.db.prepare('SELECT * FROM sent_invites WHERE person=?').all(a.id)).toHaveLength(1);
  f.elapse(3600001);
  expect((await a.call(path)).ok).toBe(true);
});
it('refuses a link for someone else’s machine or an invitation awaiting confirmation', async () => {
  const { a, b, c, invite, net, link } = f;
  await invite(b, 'Admin');
  const shared = await link('Guest', null, [
    { on: { kind: 'machine', id: a.machine }, level: 'control', agentsToo: false },
  ]);
  const path = `POST ${net}/invites/${shared.invite.id}/link`;
  expect((await b.call(path)).error).toBe('no_access');
  expect(
    (await c.call(`POST invites/${shared.token}/answer`, { accept: true })).value.waiting,
  ).toBe(true);
  expect((await a.call(path)).error).toBe('no_access');
});
it('does not distinguish missing and existing invites to outsiders', async () => {
  const { ctx, b, link, net } = f;
  const { invite } = await link('Guest');
  const other = ctx.db.prepare('SELECT id FROM networks WHERE owner=?').get(b.id)?.id;
  for (const [method, end, body] of [
    ['POST', '/link', undefined],
    ['DELETE', '', undefined],
    ['POST', '/confirm', { accept: true }],
  ] as const) {
    for (const group of [net, `networks/${other}`]) {
      const call = (id: string) => b.call(`${method} ${group}/invites/${id}${end}`, body);
      expect(await call(invite.id)).toEqual(await call(crypto.randomUUID()));
    }
  }
});
it('caps handover offers at the latest hundred', async () => {
  const { a, b, ctx } = f;
  for (let i = 0; i < 101; i++) {
    const id = crypto.randomUUID();
    ctx.db.prepare("INSERT INTO networks VALUES(?,'Network',?)").run(id, a.id);
    ctx.db.prepare('INSERT INTO roles VALUES(?,?,?)').run(id, id, '{}');
    ctx.db.prepare('INSERT INTO members VALUES(?,?,?)').run(id, b.id, id);
    ctx.db.prepare('INSERT INTO transfers VALUES(?,?,?)').run(id, b.id, i);
  }
  const list = await b.call('GET hand-overs');
  expect(list.value).toHaveLength(100);
  expect(list.value[0].at).toBe(100);
});
it('retries a client space id without overwriting it or accepting another owner', async () => {
  const { a, b, network, invite } = f;
  await invite(b, 'Member');
  const body = { network, id: crypto.randomUUID(), name: 'Draft' };
  const first = await a.call('POST spaces', body);
  expect(first.value?.id).toBe(body.id);
  expect((await a.call('POST spaces', { ...body, name: 'Changed' })).error).toBe('conflict');
  await a.call(`PATCH spaces/${body.id}`, { name: 'New' });
  expect(await a.call('POST spaces', body)).toEqual(first);
  for (const id of [body.id, crypto.randomUUID()])
    expect((await f.c.call('POST spaces', { ...body, id })).error).toBe('no_access');
  const home = (await b.call('GET account')).value.owned[0].id;
  const mine = { ...body, id: crypto.randomUUID() };
  expect((await b.call('POST spaces', mine)).ok).toBe(true);
  expect((await b.call('POST spaces', { ...mine, network: home })).error).toBe('conflict');
  await a.call(`DELETE spaces/${body.id}`, {});
  expect((await a.call('POST spaces', body)).error).toBe('not_found');
  expect((await b.call('POST spaces', body)).error).toBe('conflict');
  expect((await a.call('POST spaces', { ...body, id: 'invalid' })).ok).toBe(false);
});

it('requires a replacement for suspended holders and keeps them suspended', async () => {
  const { a, b, invite, net, network, ctx } = f;
  await invite(b, 'Guest');
  const guest = ctx.roleOf(b.id, network)?.id;
  const role = (await a.call(`POST ${net}/roles`, reviewer)).value;
  ctx.db.prepare('INSERT INTO suspended_members VALUES(?,?,?)').run(network, b.id, role.id);
  ctx.db.prepare('DELETE FROM members WHERE network=? AND person=?').run(network, b.id);
  const route = `DELETE ${net}/roles/${role.id}`;
  expect((await a.call(route, {})).error).toBe('conflict');
  expect((await a.call(route, { replacement: guest })).ok).toBe(true);
  expect(
    ctx.db
      .prepare('SELECT role FROM suspended_members WHERE network=? AND person=?')
      .get(network, b.id)?.role,
  ).toBe(guest);
  expect(ctx.roleOf(b.id, network)).toBeFalsy();
});

it('keeps space-only guests at View and records control once the session grants it', async () => {
  const { a, b, invite, network, net } = f;
  await invite(b, 'Guest');
  const { id } = (await a.call('POST spaces', { network, name: 'Shared' })).value;
  expect((await a.call(`PUT spaces/${id}/people`, { people: [b.id] })).ok).toBe(true);
  const session = 'work';
  expect(
    (
      await a.call(`PUT spaces/${id}/sessions`, {
        machine: a.machine,
        session,
        in: true,
        people: [b.id],
      })
    ).ok,
  ).toBe(true);
  const body = { id: crypto.randomUUID(), who: b.id, what: 'control-given', session };
  expect((await a.engine('POST engine-activity', body)).error).toBe('no_access');
  const on = { kind: 'session', machine: a.machine, session };
  expect(
    (await a.call('PUT grants', { on, network, to: b.id, level: 'control', agentsToo: false })).ok,
  ).toBe(true);
  expect((await a.engine('POST engine-activity', body)).ok).toBe(true);
  expect((await a.call(`GET ${net}/activity`)).value).toContainEqual(
    expect.objectContaining({ id: body.id, on, who: b.id, what: body.what }),
  );
});

it('forgets retired client ids after ninety days without extending them on retry', async () => {
  const { a, network, net, ctx, advance } = f;
  const role = ctx.db
    .prepare("SELECT id FROM roles WHERE network=? AND json_extract(value,'$.name')='Guest'")
    .get(network)?.id;
  const space = { id: crypto.randomUUID(), network, name: 'Old' };
  const request = { id: crypto.randomUUID(), role, email: null, shares: [] };
  const invite = () => a.call(`POST ${net}/invites`, request);
  const create = () => a.call('POST spaces', space);
  expect((await create()).ok).toBe(true);
  const first = await invite();
  expect(first.ok).toBe(true);
  await a.call(`DELETE spaces/${space.id}`, {});
  await a.call(`DELETE ${net}/invites/${request.id}`, {});
  ctx.db
    .prepare('UPDATE sessions SET expires=? WHERE person=?')
    .run(ctx.clock() + 100 * 86400000, a.id);
  advance(90 * 86400000 - 1);
  expect((await create()).error).toBe('not_found');
  expect((await invite()).error).toBe('expired');
  const newer = { ...space, id: crypto.randomUUID() };
  expect((await a.call('POST spaces', newer)).ok).toBe(true);
  await a.call(`DELETE spaces/${newer.id}`, {});
  advance(1);
  expect((await a.call('POST spaces', newer)).error).toBe('not_found');
  expect((await create()).ok).toBe(true);
  const next = await invite();
  expect(next.ok).toBe(true);
  expect(next.value.url).not.toBe(first.value.url);
});
it('returns a lost join answer only to the same member while the invitation is valid', async () => {
  const { a, b, c, network, net, link } = f;
  const { token } = await link('Member');
  const path = `POST invites/${token}/answer`;
  const accept = () => b.call(path, { accept: true });
  const first = await accept();
  expect(first.value).toEqual({ network, waiting: false });
  expect(await accept()).toEqual(first);
  expect((await c.call(path, { accept: true })).error).toBe('expired');
  expect((await b.call(path, { accept: false })).error).toBe('expired');
  expect((await a.call(`DELETE ${net}/people/${b.id}`, {})).ok).toBe(true);
  expect((await accept()).error).toBe('expired');
});

it('gives pre-upgrade space and invite ids a full 90 days from migration', async () => {
  const {
    data,
    origin,
    ctx: { db },
  } = f;
  let now = f.ctx.clock();
  db.exec("DELETE FROM migrations WHERE name='retry-retention'");
  const tables = ['space_retries', 'invite_retries'];
  for (const table of tables) {
    db.exec(`DROP INDEX ${table}_created;
 ALTER TABLE ${table} DROP COLUMN created;
 INSERT INTO ${table}(id,digest) VALUES('legacy','digest');`);
  }
  await f.app.close();
  const upgraded = await startCloud({ origin, data, providers: {}, port: 0, clock: () => now });
  try {
    const kept = () =>
      tables.map(
        (table) => !!upgraded.ctx.db.prepare(`SELECT 1 FROM ${table} WHERE id='legacy'`).get(),
      );
    now += 90 * 86400000 - 1;
    upgraded.tick();
    expect(kept()).toEqual([true, true]);
    now++;
    upgraded.tick();
    expect(kept()).toEqual([false, false]);
  } finally {
    await upgraded.close();
  }
});

it('expires a join answer before cleanup even while the person stays a member', async () => {
  const { token } = await f.link('Member');
  const accept = () => f.b.call(`POST invites/${token}/answer`, { accept: true });
  expect((await accept()).ok).toBe(true);
  f.elapse(7 * 86400000);
  expect((await accept()).error).toBe('expired');
});

it('carries the requested session access level through the owner inbox', async () => {
  const { a, b, invite, net } = f;
  await invite(b, 'Member');
  await a.call(`POST ${net}/machines`, { machines: [a.machine] });
  const on = { kind: 'session', machine: a.machine, session: 'work' };
  const made = await b.call('POST access-requests', { on, level: 'control' });
  expect(made.ok).toBe(true);
  expect(made.value).toMatchObject({ on, level: 'control' });
  expect((await a.call('GET access-requests')).value).toContainEqual(made.value);
  expect(
    (await a.call(`POST access-requests/${made.value.id}/answer`, { level: 'control' })).ok,
  ).toBe(true);
  expect((await a.call('GET access-requests')).value).toEqual([]);
  expect((await b.call('GET access-requests')).value).toEqual([]);
  expect((await b.call('GET grants')).value).toMatchObject([{ on, level: 'control' }]);
});

it('a View-only role cannot request Control of another person’s session', async () => {
  const { a, b, invite, net, network } = f;
  await invite(b, 'Member');
  const role = (await a.call(`POST ${net}/roles`, reviewer)).value;
  expect((await a.call(`PATCH ${net}/people/${b.id}`, { role: role.id })).ok).toBe(true);
  const on = { kind: 'session', machine: a.machine, session: 'work' };
  expect(
    (await a.call('PUT grants', { network, on, to: b.id, level: 'view', agentsToo: false })).ok,
  ).toBe(true);
  expect((await b.call('POST access-requests', { on, level: 'control' })).error).toBe('no_access');
  expect((await a.call('GET access-requests')).value).toEqual([]);
});
