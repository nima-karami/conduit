import { randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { z } from 'zod';
import { agentOf, type Engine, soon, workbench } from './network-engine';
import { sharedShop } from './network-shared-space';

const inShop = { kind: 'space', projectId: 'shop' };
/** Agents may read a screen and not type, except in "shop", where it is the other way round. */
const seed = (e: Engine) =>
  e.restart(() => {
    writeFileSync(
      join(e.userData, 'projects.json'),
      JSON.stringify({ version: 1, projects: [{ id: 'shop', name: 'shop', order: 0 }] }),
    );
    const assignment = {
      profileId: 'lead',
      onScreenOnly: false,
      exceptions: [
        { tool: 'send_input', scope: { kind: 'anywhere' }, rule: { decision: 'deny' } },
        { tool: 'send_input', scope: inShop, rule: { decision: 'allow' } },
        { tool: 'read_screen', scope: inShop, rule: { decision: 'deny' } },
      ],
    };
    writeFileSync(
      join(e.userData, 'conduit-mcp', 'policy.json'),
      JSON.stringify({
        version: 1,
        profiles: [],
        overrides: [],
        migratedFrom: null,
        notes: { onScreenOnlyOffered: [] },
        assignments: [{ point: { kind: 'default' }, assignment }],
      }),
    );
  });
const REFUSED = 'tool_disabled';

it('applies the limits of a space at once after a Dashboard move, and what it allows only once agreed', async () => {
  const s = await sharedShop({ listen: true, before: seed });
  await s.project();
  let agent = await agentOf(s.e);
  const session = await s.openHere();
  await s.e.call('sessions.start', { sessionId: session });
  const may = async (tool: string, args: object = {}) =>
    !JSON.stringify(await agent.call(tool, { session, ...args })).includes(REFUSED);
  const allowed = async () => [
    await may('read_screen'),
    await may('send_input', { keys: ['enter'] }),
  ];
  expect(await allowed()).toEqual([true, false]);
  await s.reported();
  const place = (into: boolean) =>
    s.me.api.call('PUT spaces/:id/sessions', {
      params: { id: s.space },
      body: {
        machine: s.machine,
        session,
        ...(into ? { in: true as const, people: [s.owner.id, s.bob.id] } : { in: false as const }),
      },
    });
  expect(await place(true)).toMatchObject({ ok: true });
  await vi.waitFor(() => expect(s.viewOf(session).projectId).toBe('shop'), soon);
  const waiting = { tool: 'send_input', effect: 'allow_starts' };
  await vi.waitFor(() => expect(s.viewOf(session).withheldRules).toMatchObject([waiting]), soon);
  expect(s.viewOf(session).waitsIn).toMatchObject({ space: s.space, name: 'shop' });
  expect(await allowed()).toEqual([false, false]);
  await s.e.restart();
  await vi.waitFor(() => expect(s.viewOf(session).withheldRules).toMatchObject([waiting]), soon);
  const answer = await s.move(session, 'shop');
  const rules = s.viewOf(session).withheldRules ?? [];
  expect(answer).toMatchObject({ result: { ok: false, reason: 'needs_confirmation', rules } });
  const agree = {
    op: 'setProject',
    projectId: 'shop',
    confirmedGains: [],
    confirmedRules: rules.map(({ key }) => key),
  };
  expect(await s.e.call('sessions.mutate', { sessionId: session, mutation: agree })).toEqual({
    result: { ok: true },
  });
  expect(s.viewOf(session).withheldRules).toBeUndefined();
  expect(s.viewOf(session).waitsIn).toBeUndefined();
  agent = await agentOf(s.e);
  expect(await allowed()).toEqual([false, true]);
}, 120_000);

const agreeing = z.object({ rules: z.array(z.object({ key: z.string() })) });

it("moves an agent from the owner's other device, with its people and rules in one question", async () => {
  const s = await sharedShop({ listen: true, before: seed });
  await s.project();
  const session = await s.openHere();
  await s.reported();
  let requestId = 100;
  const from = async (who: typeof s.me) => {
    const peer = await s.cloud.connect(who.client);
    const window = await workbench(peer, s.machine);
    return async (message: object) => {
      const asked = ++requestId;
      const move = { type: 'session:setProject', sessionId: session, projectId: null };
      await window.post({ ...move, confirmedGains: [], requestId: asked, ...message });
      return vi.waitFor(() => {
        const answer = window.messages.find((m) => m.requestId === asked);
        if (!answer) throw Error('No answer yet');
        return answer;
      }, soon);
    };
  };
  const owner = await from(s.me);
  // Control of the agent and a place in the space give Bob no say in where it is.
  s.cloud.setGrants([
    {
      by: s.owner.id,
      network: s.owner.network,
      to: s.bob.id,
      agentsToo: true,
      level: 'control-start',
      on: { kind: 'machine', id: s.machine },
    },
  ]);
  await s.sees(s.asBob, session);
  await s.reported();
  const guest = await from(s.asBob);
  expect(await guest({ space: s.space })).toMatchObject({ ok: false, message: expect.any(String) });
  expect(await owner({ space: randomUUID() })).toMatchObject({
    ok: false,
    reason: 'unknown-project',
  });
  expect(s.viewOf(session).projectId).toBeUndefined();
  s.cloud.setGrants([]);
  for (let i = 0; i < 2; i++) await s.reported();
  const asked = await owner({ space: s.space });
  expect(asked).toMatchObject({
    ok: false,
    reason: 'needs_confirmation',
    gains: [s.gain(s.bob)],
    rules: [{ tool: 'send_input', effect: 'allow_starts' }],
  });
  const confirmedRules = agreeing.parse(asked).rules.map(({ key }) => key);
  expect(await owner({ space: s.space, confirmedRules })).toMatchObject({ ok: false });
  expect(await owner({ space: s.space, confirmedRules, confirmedGains: [s.bob.id] })).toMatchObject(
    { ok: true },
  );
  expect(s.viewOf(session)).toMatchObject({ projectId: 'shop' });
  expect(s.viewOf(session).withheldRules).toBeUndefined();
  await s.sees(s.asBob, session);
}, 120_000);
