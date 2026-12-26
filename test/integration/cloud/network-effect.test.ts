import { afterEach, beforeEach, expect, it } from 'vitest';
import { createFixture } from './network-fixture';

let f: Awaited<ReturnType<typeof createFixture>>;
beforeEach(async () => {
  f = await createFixture();
});
afterEach(async () => {
  await f.close();
});
it('shows machine impact to the person and higher managers only', async () => {
  const { a, b, c, net, invite } = f;
  await invite(b, 'Admin');
  const route = `GET ${net}/people/${b.id}/effect`;
  expect((await c.call(route)).error).toBe('no_access');
  await invite(c, 'Admin');
  expect((await c.call(route)).error).toBe('no_access');
  expect((await b.call(`GET ${net}/people/${a.id}/effect`)).error).toBe('no_access');
  expect((await a.call(`GET ${net}/people/${crypto.randomUUID()}/effect`)).error).toBe('no_access');
  for (const viewer of [a, b])
    expect((await viewer.call(route)).value).toEqual({ machines: 0, people: 0 });
});
it('counts distinct recipients per withdrawal and excludes paths through another network', async () => {
  const { a, b, c, invite, net, network, ctx, addDevice } = f;
  await invite(b, 'Member');
  await invite(c, 'Guest');
  const extra = (await addDevice(b.id, 'Other')).machine;
  expect((await b.call(`POST ${net}/machines`, { machines: [b.machine, extra] })).ok).toBe(true);
  const route = `GET ${net}/people/${b.id}/effect`;
  const effect = async (people: number) =>
    expect((await a.call(route)).value).toEqual({ machines: 2, people });
  await effect(0);
  const share = async (to: string, on: unknown) =>
    expect(
      (await b.call('PUT grants', { on, network, to, level: 'view', agentsToo: false })).ok,
    ).toBe(true);
  const space = (await b.call('POST spaces', { network, name: 'Shared' })).value;
  await share(c.id, { kind: 'space', id: space.id });
  await effect(0);
  await b.call(`PUT spaces/${space.id}/sessions`, {
    machine: extra,
    session: 'work',
    in: true,
    people: [c.id],
  });
  await effect(1);
  await share(c.id, { kind: 'machine', id: extra });
  await share(c.id, { kind: 'session', machine: b.machine, session: 'other' });
  await effect(1);
  await share(a.id, { kind: 'machine', id: b.machine });
  await effect(2);
  const home = (await b.call('GET account')).value.owned[0].id;
  const guest = ctx.db
    .prepare("SELECT id FROM roles WHERE network=? AND json_extract(value,'$.name')='Guest'")
    .get(home);
  ctx.db.prepare('INSERT INTO members VALUES(?,?,?)').run(home, c.id, guest?.id ?? null);
  await b.call(`POST networks/${home}/machines`, { machines: [b.machine] });
  await effect(2);
  await b.call(`POST networks/${home}/machines`, { machines: [b.machine, extra] });
  await effect(1);
});
