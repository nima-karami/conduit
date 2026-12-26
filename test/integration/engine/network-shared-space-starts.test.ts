import { randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { z } from 'zod';
import { connectAgent, sessionsOf, soon, startEngine, workbench } from './network-engine';
import { sharedShop } from './network-shared-space';

it('starts an agent in a shared space only with its people agreed to', async () => {
  const s = await sharedShop();
  await s.e.call('projects.create', { name: 'shop' });
  const projectId = await s.project();
  const start = (over: object = {}) =>
    s.e.call('sessions.create', { agentId: 'shell:sh', home: s.e.work, projectId, ...over });
  await vi.waitFor(async () => {
    // Without `confirm` the caller can't take a refusal in its answer.
    expect(await start()).toMatchObject({ error: { kind: 'needs_confirmation' } });
  }, soon);
  expect(await start({ confirm: { guests: [], rules: [] } })).toMatchObject({
    result: { refusal: { reason: 'needs_confirmation', gains: [s.gain(s.bob)] } },
  });
  expect(await start({ confirm: { guests: [randomUUID()], rules: [] } })).toMatchObject({
    result: { refusal: { reason: 'needs_confirmation' } },
  });
  expect(s.e.services().core.snapshot().sessions).toEqual([]);
  const session = await s.openHere({ projectId, confirm: { guests: [s.bob.id], rules: [] } });
  await s.sees(s.asBob, session);
}, 60_000);

it('works on while the Cloud is away, keeps the agent back, and asks only about people nobody agreed to', async () => {
  const s = await sharedShop();
  await s.e.call('projects.create', { name: 'shop' });
  const project = await s.project();
  const [asked, unasked] = [await s.openHere(), await s.openHere()];
  await s.sees(s.me, asked, unasked);
  await vi.waitFor(
    async () => expect(await s.move(asked, project)).toMatchObject({ result: { ok: false } }),
    soon,
  );
  for (const route of ['GET directory', 'POST heartbeat'] as const)
    s.cloud.fail(route, 'cloud_unreachable');
  s.cloud.goOffline(s.machine);
  await vi.waitFor(
    async () => expect(await s.move(unasked, project)).toEqual({ result: { ok: true } }),
    soon,
  );
  // This one was asked about, from the last known list.
  expect(await s.move(asked, project, [s.bob.id])).toEqual({ result: { ok: true } });
  expect(s.viewOf(unasked)).toMatchObject({
    projectId: project,
    withheld: [s.gain(s.bob)],
    waitsIn: { space: s.space, name: 'shop', reached: false },
  });
  expect(s.viewOf(asked).withheld).toBeUndefined();
  for (const route of ['GET directory', 'POST heartbeat'] as const) s.cloud.fail(route, null);
  s.cloud.goOnline(s.machine);
  await s.sees(s.asBob, asked);
  expect(s.viewOf(unasked).withheld).toEqual([s.gain(s.bob)]);
  await vi.waitFor(() => expect(s.viewOf(unasked).waitsIn?.reached).toBe(true), soon);
  expect(await s.move(unasked, project)).toMatchObject({ result: { ok: false } });
  expect(await s.move(unasked, project, [s.bob.id])).toEqual({ result: { ok: true } });
  await s.sees(s.asBob, asked, unasked);
}, 90_000);

it('an agent taken out or moved on the Dashboard is so on its machine too, and stays so', async () => {
  const s = await sharedShop();
  await s.e.call('projects.create', { name: 'shop' });
  const projectId = await s.project();
  const session = await s.openHere({ projectId, confirm: { guests: [s.bob.id], rules: [] } });
  await s.sees(s.asBob, session);
  const put = (body: { in: false } | { in: true; people: string[] }) =>
    s.me.api.call('PUT spaces/:id/sessions', {
      params: { id: s.space },
      body: { machine: s.machine, session, ...body },
    });
  expect((await put({ in: false })).ok).toBe(true);
  await vi.waitFor(() => expect(s.viewOf(session).projectId).toBeUndefined(), {
    timeout: 45_000,
    interval: 100,
  });
  await s.e.call('machine.change', { set: 'remoteAccess', to: false });
  await s.sees(s.me);
  await s.e.call('machine.change', { set: 'remoteAccess', to: true });
  await s.sees(s.me, session);
  expect(await s.seenBy(s.asBob)).toEqual([]);
  expect(await put({ in: true, people: [] })).toMatchObject({ ok: false, error: 'conflict' });
  expect((await put({ in: true, people: [s.bob.id] })).ok).toBe(true);
  await vi.waitFor(() => expect(s.viewOf(session).projectId).toBe(projectId), {
    timeout: 45_000,
    interval: 100,
  });
  await s.reported();
  expect(await s.seenBy(s.asBob)).toEqual([session]);
  expect(s.viewOf(session).withheld).toBeUndefined();
}, 120_000);

it('an agent opens others only where the same people already see it', async () => {
  const s = await sharedShop({ listen: true });
  await s.e.call('projects.create', { name: 'shop' });
  const projectId = await s.project();
  const opened = z.object({ structuredContent: z.object({ session_id: z.string() }) });
  const open = async (from: Awaited<ReturnType<typeof connectAgent>>) =>
    opened.parse(await from.call('open_session', { path: s.e.work, agent: 'claude' }))
      .structuredContent.session_id;
  const lead = await s.openHere({
    agentId: 'cli:claude',
    projectId,
    confirm: { guests: [s.bob.id], rules: [] },
  });
  await s.e.call('sessions.start', { sessionId: lead });
  const agent = await connectAgent(s.e, lead);
  await s.sees(s.asBob, lead);
  const second = await open(agent);
  expect(s.viewOf(second).projectId).toBe(projectId);
  await s.sees(s.asBob, lead, second);

  // Its own people don't see this one yet, so they don't see what it opens either.
  s.cloud.goOffline(s.machine);
  const hidden = await vi.waitFor(async () => {
    const id = await s.openHere({ agentId: 'cli:claude' });
    expect(await s.move(id, projectId)).toEqual({ result: { ok: true } });
    return id;
  }, soon);
  await s.e.call('sessions.start', { sessionId: hidden });
  const third = await open(await connectAgent(s.e, hidden));
  s.cloud.goOnline(s.machine);
  await s.reported();
  expect(await s.seenBy(s.asBob)).toEqual([lead, second].sort());
  expect(s.viewOf(third).withheld).toEqual([s.gain(s.bob)]);
}, 90_000);

it('an agent on another machine opens one only in the space it is in itself', async () => {
  const s = await sharedShop({ listen: true });
  await s.e.call('projects.create', { name: 'shop' });
  const projectId = await s.project();
  const second = await startEngine({ listen: true, beside: s.e });
  const { machine } = await second.join();
  const start = (agent: Awaited<ReturnType<typeof connectAgent>>) =>
    agent.call('open_session', {
      machine,
      space: s.space,
      path: second.work,
      agent: 'claude',
      message: 'Check the numbers',
      requestId: randomUUID(),
      parentTask: 'none',
    });
  const outside = await s.openHere({ agentId: 'cli:claude' });
  await s.e.call('sessions.start', { sessionId: outside });
  // Known to the other machine, so that it is refused for where it is.
  await s.sees(s.me, outside);
  await s.reported();
  const refused = JSON.stringify(await start(await connectAgent(s.e, outside)));
  expect(refused).toContain('no_access');
  expect(refused).toContain('You may not start agents there.');
  expect(sessionsOf(second)).toEqual([]);

  const inside = await s.openHere({
    agentId: 'cli:claude',
    projectId,
    confirm: { guests: [s.bob.id], rules: [] },
  });
  await s.e.call('sessions.start', { sessionId: inside });
  await s.sees(s.asBob, inside);
  const lead = await connectAgent(s.e, inside);
  const { structuredContent } = z
    .object({ structuredContent: z.object({ session_id: z.string() }) })
    .parse(await start(lead));
  await s.sees(s.asBob, inside, structuredContent.session_id);
}, 90_000);

it('a guest who starts an agent in a shared space agrees to the others there, and to nothing else', async () => {
  const s = await sharedShop();
  await s.e.call('projects.create', { name: 'shop' });
  await s.project();
  await s.people(s.bob, s.carol);
  const { owner, bob, carol, machine, cloud } = s;
  cloud.setGrants([
    {
      by: owner.id,
      network: owner.network,
      to: bob.id,
      agentsToo: false,
      level: 'control-start',
      on: { kind: 'machine', id: machine },
    },
  ]);
  await s.reported();
  const remote = await workbench(cloud.connect(s.asBob.client), machine);
  // Somebody else's session, so its folder is one that Bob may open an agent in.
  await s.openHere();
  await s.reported();
  const start = { path: s.e.work, agentId: 'claude', launchId: randomUUID(), space: s.space };
  await vi.waitFor(
    async () => expect(await remote.start(start)).toMatchObject({ error: 'unknown-space' }),
    soon,
  );
  expect(await remote.start({ ...start, confirm: { guests: [], rules: [] } })).toMatchObject({
    refusal: { reason: 'needs_confirmation', gains: [s.gain(carol)], rules: [] },
  });
  const { sessionId } = await remote.start({
    ...start,
    confirm: { guests: [carol.id], rules: [] },
  });
  expect(sessionId).toEqual(expect.any(String));
  await s.sees(s.asCarol, String(sessionId));
}, 90_000);
