import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Assignment } from '@conduit/workspace/conduit-mcp/policy-types';
import { ACT_RATE_PER_CALLER } from '@conduit/workspace/conduit-mcp/rate-limits';
import { qualify } from '@conduit/workspace/contracts/machine-id';
import { expect, it, vi } from 'vitest';
import { z } from 'zod';
import { enrollEngine, startLiveNetworkCloud, unwrap } from './live-network-cloud';
import {
  agentOf,
  connectAgent,
  type NetworkEngine,
  sessionsOf,
  soon,
  startNetworkEngine,
} from './network-engine';

type Agent = Awaited<ReturnType<typeof agentOf>>;
/** No window is open in these engines, so every agent is off screen. */
const worker: Assignment = { profileId: 'worker', onScreenOnly: false, exceptions: [] };
const chose = (rule: Assignment['exceptions'][number]['rule']): Assignment => ({
  ...worker,
  exceptions: [{ tool: 'close_session', scope: { kind: 'anywhere' }, rule }],
});
const never = chose({ decision: 'deny' });
const rulesFile = z.looseObject({ assignments: z.array(z.unknown()) });
/** Saves these rules as a person would, and starts the machine again. */
const ruled = (on: NetworkEngine, assignments: { point: object; assignment: Assignment }[]) =>
  on.restart(() => {
    const file = join(on.userData, 'conduit-mcp', 'policy.json');
    const saved = rulesFile.parse(JSON.parse(readFileSync(file, 'utf8')));
    writeFileSync(file, JSON.stringify({ ...saved, assignments }));
  });
const asked = (on: NetworkEngine) =>
  readFileSync(join(on.userData, 'conduit-mcp', 'requests.json'), 'utf8');
const everywhere = { point: { kind: 'default' }, assignment: worker };
const answered = z.object({ structuredContent: z.looseObject({}) });
const close = async (agent: Agent, args: object) =>
  answered.parse(await agent.call('close_session', args)).structuredContent;
const has = (e: NetworkEngine, id: string) => sessionsOf(e).some((s) => s.id === id);

async function setup(policies: Assignment[]) {
  const cloud = await startLiveNetworkCloud();
  const owner = await cloud.user('Alice');
  const engines: (NetworkEngine & { machine: string })[] = [];
  for (const policy of policies) {
    const engine = await startNetworkEngine(cloud.origin, { listen: true, policy });
    cloud.beforeClose(engine.stop);
    engines.push({ ...engine, machine: await enrollEngine(engine, cloud.origin, owner.api) });
  }
  type Placed = { on: (typeof engines)[number]; agent: Agent };
  const add = async (on: (typeof engines)[number]) => ({ on, agent: await agentOf(on) });
  const address = ({ on, agent }: Placed) => `${agent.session}@${on.machine}`;
  /** As the owner drags it there, and waits until every machine can know. */
  async function under(child: Placed, parent: Placed | null) {
    const local = parent?.on === child.on;
    const parentId = parent && qualify(local ? null : parent.on.machine, parent.agent.session);
    const params = { sessionIds: [child.agent.session], parentId, when: 'now' };
    // Refused until its machine has heard of the parent.
    await vi.waitFor(async () => {
      expect(await child.on.call('sessions.reparent', params)).toMatchObject({
        result: { ok: true },
      });
    }, soon);
    const openedBy = parent && { machine: parent.on.machine, session: parent.agent.session };
    await vi.waitFor(async () => {
      const { sessions } = unwrap(await owner.api.call('GET directory'));
      expect(sessions).toContainEqual(
        expect.objectContaining({ session: child.agent.session, openedBy }),
      );
    }, soon);
  }
  /** The engine's own copy of the directory follows the Cloud's. */
  const knows = (e: (typeof engines)[number], placed: Placed) =>
    vi.waitFor(async () => {
      const reader = await list(e, placed.agent.session);
      expect(reader).toBe(true);
    }, soon);
  const readers = new Map<NetworkEngine, Agent>();
  async function list(e: (typeof engines)[number], session: string) {
    const reader = readers.get(e) ?? (await agentOf(e));
    readers.set(e, reader);
    return JSON.stringify(await reader.call('list_sessions', {})).includes(session);
  }
  const remove = async (e: (typeof engines)[number]) =>
    unwrap(await owner.api.call('DELETE devices/:id', { params: { id: e.machine } }));
  return { engines, add, address, under, knows, remove };
}

it('a lead off screen closes what it leads, here and on another machine', async () => {
  const { engines, add, address, under, knows } = await setup([worker, worker]);
  const [a, b] = engines;
  const lead = await add(a);
  const [near, far, below, stranger, strangerFar] = [
    await add(a),
    await add(b),
    await add(b),
    await add(a),
    await add(b),
  ];
  await under(near, lead);
  await under(far, lead);
  await under(below, far);
  for (const one of [far, below, strangerFar]) await knows(a, one);

  // Not led: as before, and nothing closes.
  expect(await close(lead.agent, { session: stranger.agent.session })).toHaveProperty('error');
  expect(await close(lead.agent, { session: address(strangerFar) })).toHaveProperty('error');
  expect(
    await close(lead.agent, { sessions: [near.agent.session, stranger.agent.session] }),
  ).toHaveProperty('error');
  for (const { on, agent } of [near, stranger, strangerFar])
    expect(has(on, agent.session)).toBe(true);

  // Its subagent on another machine, and what stays open below that.
  expect(await close(lead.agent, { session: address(far) })).toEqual({
    closed: far.agent.session,
    note: expect.stringMatching(/^1 session below it is still open: /),
  });
  expect([has(b, far.agent.session), has(b, below.agent.session)]).toEqual([false, true]);
  // Nobody leads it any more.
  expect(await close(lead.agent, { session: address(below) })).toHaveProperty('error');

  await under(below, near);
  const both = await close(lead.agent, { sessions: [near.agent.session, address(below)] });
  expect(both).toEqual({
    results: [
      { session: expect.any(String), closed: true },
      { session: expect.any(String), closed: true },
    ],
  });
  expect([has(a, near.agent.session), has(b, below.agent.session)]).toEqual([false, false]);
}, 120_000);

it('children: true reaches its own subagents on every machine, and no further', async () => {
  const { engines, add, under, knows } = await setup([worker, worker]);
  const [a, b] = engines;
  const lead = await add(a);
  const [near, far, below] = [await add(a), await add(b), await add(b)];
  await under(near, lead);
  await under(far, lead);
  await under(below, far);
  await knows(a, below);
  expect(await close(lead.agent, { children: true })).toEqual({
    results: expect.arrayContaining([
      { session: expect.any(String), closed: true },
      { session: expect.any(String), closed: true, note: expect.stringContaining('1 session') },
    ]),
  });
  expect(has(a, near.agent.session)).toBe(false);
  expect(has(b, far.agent.session)).toBe(false);
  expect(has(b, below.agent.session)).toBe(true);
}, 120_000);

it('closes what it leads after the limit on actions is used up, on both machines', async () => {
  const anything = { decision: 'allow', when: 'always', reach: 'any' } as const;
  const free = chose(anything);
  free.exceptions.push({
    tool: 'attach_folder',
    scope: { kind: 'anywhere' },
    rule: { decision: 'allow', when: 'always', reach: 'opened' },
  });
  const { engines, add, address, under, knows } = await setup([free, free]);
  const [a, b] = engines;
  const lead = await add(a);
  const [near, deep, stranger] = [await add(a), await add(a), await add(a)];
  const [far, farStranger] = [await add(b), await add(b)];
  await under(near, lead);
  await under(deep, near);
  await under(far, lead);
  for (const one of [far, farStranger]) await knows(a, one);
  const wait = {
    code: 'rate_limited',
    message: expect.stringMatching(/try again in \d+ seconds?$/),
  };
  // Attaching the folder it already has works, and counts.
  for (const [target, path] of [
    [lead.agent.session, a.work],
    [address(far), b.work],
  ]) {
    const attach = async () =>
      answered.parse(await lead.agent.call('attach_folder', { session: target, path }))
        .structuredContent;
    for (let i = 0; i < ACT_RATE_PER_CALLER; i++)
      expect(await attach()).not.toHaveProperty('error');
    expect(await attach()).toMatchObject({ error: wait });
  }
  expect(await close(lead.agent, { session: stranger.agent.session })).toMatchObject({
    error: wait,
  });
  expect(await close(lead.agent, { session: address(farStranger) })).toMatchObject({ error: wait });
  expect(
    await close(lead.agent, { sessions: [deep.agent.session, stranger.agent.session] }),
  ).toMatchObject({ results: [{ closed: true }, { closed: false, error: wait }] });
  expect(await close(lead.agent, { session: near.agent.session })).toHaveProperty('closed');
  expect(await close(lead.agent, { session: address(far) })).toHaveProperty('closed');
  expect([stranger, farStranger].map(({ on, agent }) => has(on, agent.session))).toEqual([
    true,
    true,
  ]);
}, 120_000);

it('goes through the machine in between, which has to be there', async () => {
  const { engines, add, address, under, knows } = await setup([worker, worker, worker]);
  const [a, b, c] = engines;
  const lead = await add(a);
  const [middle, last, other] = [await add(b), await add(c), await add(c)];
  await under(middle, lead);
  await under(last, middle);
  await under(other, middle);
  await knows(a, last);
  await knows(a, other);
  await knows(b, last);
  expect(await close(lead.agent, { session: address(last) })).toEqual({
    closed: last.agent.session,
  });
  expect(has(c, last.agent.session)).toBe(false);
  await b.stop();
  // Until the Cloud has noticed, the answer is that the machine is silent.
  await vi.waitFor(
    async () =>
      expect(await close(lead.agent, { session: address(other) })).toMatchObject({
        error: { message: expect.stringContaining('can’t confirm that you lead') },
      }),
    { timeout: 60_000, interval: 1000 },
  );
  expect(has(c, other.agent.session)).toBe(true);
}, 120_000);

it('a rule that lets one session close says nothing about another in the same list', async () => {
  const { engines, add, address, under, knows } = await setup([worker, worker]);
  const [a, b] = engines;
  const lead = await add(a);
  const [near, far, led] = [await add(a), await add(b), await add(b)];
  await under(led, lead);
  await under(near, lead);
  const asks = chose({ decision: 'ask', when: 'always', reach: 'any' });
  const scope = { kind: 'session', sessionId: near.agent.session } as const;
  asks.exceptions.push({ tool: 'close_session', scope, rule: { decision: 'allow' } });
  await ruled(a, [{ ...everywhere, assignment: asks }]);
  await a.call('sessions.start', { sessionId: lead.agent.session });
  lead.agent = await connectAgent(a, lead.agent.session);
  await knows(a, far);
  await knows(a, led);
  // Each of them waits for the person.
  const answered = vi.fn();
  for (const args of [
    { sessions: [near.agent.session, address(far)] },
    { sessions: [near.agent.session, address(led)] },
    { children: true },
  ])
    void close(lead.agent, args).then(answered, () => {});
  await vi.waitFor(() => expect(asked(a).match(/"id":\s*"r_/g)).toHaveLength(3), soon);
  expect(answered).not.toHaveBeenCalled();
  for (const { on, agent } of [near, far, led]) expect(has(on, agent.session)).toBe(true);
}, 120_000);

it('a Never for the first machine holds behind the machine in between', async () => {
  const { engines, add, address, under, knows } = await setup([worker, worker, worker]);
  const [a, b, c] = engines;
  const lead = await add(a);
  const [middle, last] = [await add(b), await add(c)];
  await under(middle, lead);
  await under(last, middle);
  const forFirst = { kind: 'peer', machineId: a.machine };
  await ruled(c, [everywhere, { point: forFirst, assignment: { ...never, profileId: 'lead' } }]);
  await knows(a, last);
  await knows(b, last);
  await vi.waitFor(
    async () =>
      expect(await close(lead.agent, { session: address(last) })).toMatchObject({
        error: { code: 'tool_disabled' },
      }),
    soon,
  );
  expect(has(c, last.agent.session)).toBe(true);

  // An Ask waits for the person at that machine.
  const asks = { ...chose({ decision: 'ask' }), profileId: 'lead' } as const;
  await ruled(c, [everywhere, { point: forFirst, assignment: asks }]);
  await knows(b, last);
  const answer = vi.fn();
  void close(lead.agent, { session: address(last) }).then(answer, () => {});
  await vi.waitFor(() => expect(asked(c)).toContain(lead.agent.session), soon);
  expect(answer).not.toHaveBeenCalled();
  expect(has(c, last.agent.session)).toBe(true);
}, 120_000);

it('a close that waits ends when the machine it came from is removed', async () => {
  const { engines, add, address, under, knows, remove } = await setup([worker, worker, worker]);
  const [a, b, c] = engines;
  const lead = await add(a);
  const [middle, last] = [await add(b), await add(c)];
  await under(middle, lead);
  await under(last, middle);
  const forFirst = { kind: 'peer', machineId: a.machine };
  const asks = { ...chose({ decision: 'ask' }), profileId: 'lead' } as const;
  await ruled(c, [everywhere, { point: forFirst, assignment: asks }]);
  await knows(a, last);
  await knows(b, last);
  const states = () =>
    z
      .object({ requests: z.array(z.looseObject({ state: z.string() })) })
      .parse(JSON.parse(asked(c)))
      .requests.map(({ state }) => state);
  void close(lead.agent, { session: address(last) }).catch(() => {});
  await vi.waitFor(() => expect(states()).toEqual(['open']), soon);
  await remove(a);
  await vi.waitFor(() => expect(states()).not.toContain('open'), soon);
  expect(has(c, last.agent.session)).toBe(true);
}, 120_000);

it('closes a session here that the rules allow, though the machine of its lead is offline', async () => {
  const allowed = chose({ decision: 'allow', when: 'always', reach: 'any' });
  const { engines, add, under, knows } = await setup([{ ...allowed, profileId: 'lead' }, worker]);
  const [a, b] = engines;
  const lead = await add(a);
  const [middle, near, other] = [await add(b), await add(a), await add(a)];
  await under(middle, lead);
  await under(near, middle);
  await under(other, middle);
  await knows(a, middle);
  await b.stop();
  expect(await close(lead.agent, { session: near.agent.session })).toEqual({
    closed: near.agent.session,
  });
  expect(await close(lead.agent, { sessions: [other.agent.session] })).toMatchObject({
    results: [{ closed: true }],
  });
}, 120_000);

it('a parent that someone else chose may not close it, also after a restart', async () => {
  const { engines, add, address, under, knows } = await setup([worker, worker]);
  const [a, b] = engines;
  const lead = await add(a);
  const far = await add(b);
  await under(far, lead);
  await b.restart(() => {
    const file = join(b.userData, 'sessions.json');
    const saved = z.looseObject({ sessions: z.array(z.looseObject({ id: z.string() })) });
    const { sessions, ...rest } = saved.parse(JSON.parse(readFileSync(file, 'utf8')));
    const marked = sessions.map((s) =>
      s.id === far.agent.session ? { ...s, parentByOther: true } : s,
    );
    writeFileSync(file, JSON.stringify({ ...rest, sessions: marked }));
  });
  await knows(a, far);
  expect(sessionsOf(b)).toContainEqual(
    expect.objectContaining({ id: far.agent.session, parentByOther: true }),
  );
  // Then as for any other agent: a person has to be asked, and no window is open.
  await vi.waitFor(
    async () =>
      expect(await close(lead.agent, { session: address(far) })).toMatchObject({
        error: { code: 'window_not_ready' },
      }),
    soon,
  );
  expect(has(b, far.agent.session)).toBe(true);
}, 120_000);

it.each([
  ['Never', chose({ decision: 'deny' }), 'tool_disabled'],
  ['its own session only', chose({ reach: 'self' }), 'out_of_reach'],
])(
  'what a person set to %s stays for a lead',
  async (_what, policy, code) => {
    const { engines, add, under } = await setup([policy]);
    const [a] = engines;
    const lead = await add(a);
    const near = await add(a);
    await under(near, lead);
    expect(await close(lead.agent, { session: near.agent.session })).toMatchObject({
      error: { code },
    });
    expect(has(a, near.agent.session)).toBe(true);
  },
  60_000,
);
