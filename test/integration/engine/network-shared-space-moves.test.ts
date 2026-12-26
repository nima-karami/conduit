import { randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { expect, it, vi } from 'vitest';
import { soon } from './network-engine';
import { sharedShop } from './network-shared-space';

const ok = { result: { ok: true } };
const asks = (...gains: object[]) => ({
  result: { ok: false, reason: 'needs_confirmation', gains: expect.toSatisfy(same(gains)) },
});
const same = (wanted: object[]) => (got: object[]) =>
  Array.isArray(got) &&
  JSON.stringify(got.map((g) => JSON.stringify(g)).sort()) ===
    JSON.stringify(wanted.map((g) => JSON.stringify(g)).sort());

it('moves an agent into a shared space only once everyone there now was agreed to', async () => {
  const s = await sharedShop({
    // A project made after the file was damaged is a space like any other.
    before: async (e) => {
      await e.restart(() => writeFileSync(join(e.userData, 'projects.json'), '{corrupt'));
    },
  });
  await s.e.call('projects.create', { name: 'shop' });
  const project = await s.project();
  const session = await s.openHere();
  await s.sees(s.me, session);
  expect(await s.move(session, project)).toMatchObject(asks(s.gain(s.bob)));
  await s.people(s.bob, s.carol);
  await vi.waitFor(
    async () =>
      expect(await s.move(session, project)).toMatchObject(asks(s.gain(s.bob), s.gain(s.carol))),
    soon,
  );
  // A window that was open since before Carol came.
  // The answer names everyone again: whoever agrees to it has agreed to them all.
  expect(await s.move(session, project, [s.bob.id])).toMatchObject(
    asks(s.gain(s.bob), s.gain(s.carol)),
  );
  expect(s.viewOf(session).projectId).toBeUndefined();
  expect(await s.seenBy(s.asBob)).toEqual([]);
  // One who left in the meantime is no reason to ask again.
  await s.people(s.bob);
  await vi.waitFor(
    async () => expect(await s.move(session, project)).toMatchObject(asks(s.gain(s.bob))),
    soon,
  );
  expect(await s.move(session, project, [s.bob.id, s.carol.id])).toEqual(ok);
  await s.sees(s.asBob, session);
  // Whoever is invited later was told what they will see. That asks nothing for each session.
  await s.people(s.bob, s.carol);
  await s.sees(s.asCarol, session);
  await s.reported();
  expect(s.viewOf(session).withheld).toBeUndefined();
  // Out and in again: they would newly see it.
  expect(await s.move(session, null)).toEqual(ok);
  await s.sees(s.asBob);
  expect(await s.move(session, project)).toMatchObject({ result: { ok: false } });
}, 90_000);

it('an agent taken out is asked about at once, whatever the Cloud last said of who sees it', async () => {
  const s = await sharedShop();
  await s.e.call('projects.create', { name: 'shop' });
  const project = await s.project();
  const session = await s.openHere({
    projectId: project,
    confirm: { guests: [s.bob.id], rules: [] },
  });
  await s.sees(s.asBob, session);
  await s.reported();
  // No pause between the two: the engine can't have heard from the Cloud since.
  expect(await s.move(session, null)).toEqual(ok);
  expect(await s.move(session, project)).toMatchObject(asks(s.gain(s.bob)));
  expect(await s.move(session, project, [s.bob.id])).toEqual(ok);
  await s.reported();
  expect(await s.seenBy(s.asBob)).toEqual([session]);
}, 60_000);

it('a move to another space asks only about those who were not in the first', async () => {
  const s = await sharedShop();
  const { owner, bob, carol, cloud } = s;
  const other = randomUUID();
  const space = { network: owner.network, owner: owner.id };
  cloud.setSpaces([
    { ...space, sessions: [], id: s.space, name: 'shop', people: [bob.id] },
    { ...space, sessions: [], id: other, name: 'docs', people: [bob.id, carol.id] },
  ]);
  for (const name of ['shop', 'docs']) await s.e.call('projects.create', { name });
  const shop = await s.project();
  const docs = await vi.waitFor(() => {
    const found = s.projects().find((p) => p.space === other);
    if (!found) throw Error('Not adopted yet');
    return found.id;
  }, soon);
  const session = await s.openHere({
    projectId: shop,
    confirm: { guests: [bob.id], rules: [] },
  });
  await s.sees(s.asBob, session);
  expect(await s.seenBy(s.asCarol)).toEqual([]);
  expect(await s.move(session, docs)).toMatchObject(asks(s.gain(carol)));
}, 60_000);

it('asks nothing about someone who sees the agent already, and asks once that access was withdrawn', async () => {
  const s = await sharedShop();
  await s.e.call('projects.create', { name: 'shop' });
  const project = await s.project();
  const [first, second] = [await s.openHere(), await s.openHere()];
  const { owner, bob, machine, cloud } = s;
  cloud.setGrants([
    {
      by: owner.id,
      network: owner.network,
      to: bob.id,
      agentsToo: false,
      level: 'view',
      on: { kind: 'machine', id: machine },
    },
  ]);
  await s.sees(s.asBob, first, second);
  await s.reported();
  expect(await s.move(first, project)).toEqual(ok);
  cloud.setGrants([]);
  // The first report can be seen here before the engine has read the answer to it.
  for (let i = 0; i < 2; i++) await s.reported();
  await vi.waitFor(
    async () => expect(await s.move(second, project)).toMatchObject(asks(s.gain(bob))),
    soon,
  );
  await s.sees(s.asBob, first);
}, 90_000);

it('shares nothing of a space that turns out to be shared until the owner agrees, once for all', async () => {
  let sessions: string[] = [];
  const s = await sharedShop({
    before: async (e) => {
      const { result } = (await e.call('projects.create', { name: 'shop' })) as {
        result: { id: string };
      };
      const open = { agentId: 'shell:sh', home: e.work, projectId: result.id };
      for (let i = 0; i < 2; i++) await e.call('sessions.create', open);
      sessions = e
        .services()
        .core.snapshot()
        .sessions.map((one) => one.id);
    },
  });
  const project = await s.project();
  await s.sees(s.me, ...sessions);
  await vi.waitFor(() => {
    for (const id of sessions) expect(s.viewOf(id).withheld).toEqual([s.gain(s.bob)]);
  }, soon);
  await s.reported();
  expect(await s.seenBy(s.asBob)).toEqual([]);
  for (const id of sessions) {
    expect(await s.move(id, project)).toMatchObject(asks(s.gain(s.bob)));
    expect(await s.move(id, project, [s.bob.id])).toEqual(ok);
  }
  await s.sees(s.asBob, ...sessions);
  expect(s.viewOf(sessions[0]).withheld).toBeUndefined();
  // Not again after a restart, nor after remote access was off.
  await s.e.restart();
  await s.e.call('machine.change', { set: 'remoteAccess', to: false });
  await s.sees(s.asBob);
  await s.e.call('machine.change', { set: 'remoteAccess', to: true });
  await s.sees(s.asBob, ...sessions);
  expect(s.viewOf(sessions[0]).withheld).toBeUndefined();
  // The engine stopped after it wrote the move down and before the agreement.
  await s.e.call('machine.change', { set: 'remoteAccess', to: false });
  await s.sees(s.asBob);
  await s.e.restart(() => {
    const db = new DatabaseSync(
      join(s.e.userData, 'network', 'sessions', s.machine, 'activity.sqlite'),
    );
    db.prepare('DELETE FROM engine_agreed WHERE session=?').run(sessions[0]);
    db.close();
  });
  await s.e.call('machine.change', { set: 'remoteAccess', to: true });
  await s.sees(s.asBob, sessions[1]);
  await vi.waitFor(() => expect(s.viewOf(sessions[0]).withheld).toEqual([s.gain(s.bob)]), soon);
}, 120_000);
