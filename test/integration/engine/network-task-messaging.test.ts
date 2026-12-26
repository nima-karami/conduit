import { randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { z } from 'zod';
import { agentOf, connectAgent, runsOf, soon, startEngine } from './network-engine';

type Agent = Awaited<ReturnType<typeof agentOf>>;
const structure = z.object({ structuredContent: z.looseObject({}) });
const use = async (agent: Agent, name: string, args: object = {}) =>
  structure.parse(await agent.call(name, args)).structuredContent;
const inbox = async (agent: Agent) =>
  z
    .object({ messages: z.array(z.object({ body: z.string() })) })
    .parse(await use(agent, 'read_inbox', { unread_only: false })).messages;

it('delegates to an existing agent, refuses a loop and lets that agent message its lead', async () => {
  const a = await startEngine({ listen: true });
  const b = await startEngine({ listen: true, beside: a });
  const { machine: home, directory } = await a.join();
  const { machine: away } = await b.join();
  const lead = await agentOf(a);
  const worker = await agentOf(b);

  await vi.waitFor(async () => {
    expect((await directory()).sessions).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ machine: home, session: lead.session }),
        expect.objectContaining({ machine: away, session: worker.session }),
      ]),
    );
  }, soon);
  const to = `${worker.session}@${away}`;
  const from = `${lead.session}@${home}`;
  // The Cloud can list the worker before the lead's own machine has heard of it.
  await vi.waitFor(
    async () => expect(JSON.stringify(await use(lead, 'list_sessions'))).toContain(to),
    soon,
  );
  const requestId = randomUUID();
  const args = { to: [to], body: 'Check the numbers', parentTask: 'none', requestId };
  const accepted = await use(lead, 'send_message', args);
  expect(accepted).toMatchObject({ task: requestId });
  expect(await use(lead, 'send_message', args)).toEqual(accepted);
  expect(await use(lead, 'send_message', { ...args, body: 'A different task' })).toMatchObject({
    error: { reason: 'conflict' },
  });
  await vi.waitFor(async () => expect(await inbox(worker)).toHaveLength(1), soon);
  expect(
    await use(worker, 'send_message', {
      to: [from],
      body: 'Send this task back',
      parentTask: requestId,
      requestId: randomUUID(),
    }),
  ).toMatchObject({
    error: { reason: 'would_loop', message: expect.stringContaining('Send it a message instead') },
  });
  expect(await inbox(lead)).toEqual([]);
  await use(worker, 'send_message', { to: [from], body: 'Which year?' });
  await vi.waitFor(async () => {
    expect(await inbox(lead)).toEqual([{ body: expect.stringContaining('Which year?') }]);
  }, soon);
}, 60_000);

it('uses the same task rules on this machine', async () => {
  const engine = await startEngine({ listen: true });
  await engine.join();
  const independent = await agentOf(engine);
  const lead = await agentOf(engine);
  const count = runsOf(engine);
  const task = randomUUID();
  const made = await use(lead, 'open_session', {
    path: engine.work,
    agent: 'claude',
    message: 'Write the test',
    parentTask: 'none',
    requestId: task,
  });
  const workerId = z
    .object({ task: z.literal(task), session_id: z.string() })
    .parse(made).session_id;
  const worker = await connectAgent(engine, workerId);
  expect(runsOf(engine)).toBe(count + 1);
  expect(
    await use(lead, 'open_session', {
      path: engine.work,
      agent: 'claude',
      message: 'Write the test',
      parentTask: 'none',
      requestId: task,
    }),
  ).toEqual(made);
  expect(
    await use(worker, 'open_session', {
      path: engine.work,
      agent: 'claude',
      message: 'Start one more',
    }),
  ).toMatchObject({ error: { reason: 'task_required' } });
  expect(runsOf(engine)).toBe(count + 1);

  const { sessions } = z
    .object({
      sessions: z.array(z.object({ handle: z.string(), session_id: z.string() })),
    })
    .parse(await use(worker, 'list_sessions'));
  const leadHandle = sessions.find((entry) => entry.session_id === lead.session)?.handle;
  const otherHandle = sessions.find((entry) => entry.session_id === independent.session)?.handle;
  if (!leadHandle) throw Error('Lead is missing from list_sessions');
  if (!otherHandle) throw Error('Other agent is missing from list_sessions');
  expect(
    await use(worker, 'send_message', {
      to: [otherHandle],
      body: 'An unlabelled task',
      requestId: randomUUID(),
    }),
  ).toMatchObject({ error: { reason: 'task_required' } });
  expect(
    await use(worker, 'send_message', {
      to: [leadHandle],
      body: 'Send back',
      parentTask: task,
    }),
  ).toMatchObject({ error: { reason: 'would_loop' } });
  expect(
    await use(worker, 'send_message', { to: [leadHandle], body: 'I have a question' }),
  ).not.toHaveProperty('error');
  await vi.waitFor(async () => {
    expect(await inbox(lead)).toContainEqual({
      body: expect.stringContaining('I have a question'),
    });
  }, soon);
}, 60_000);

it('refuses a ninth agent before starting it', async () => {
  const engine = await startEngine({ listen: true });
  await engine.join();
  let lead = await agentOf(engine);
  let parentTask = 'none';
  for (let index = 1; index < 8; index += 1) {
    const result = await use(lead, 'open_session', {
      path: engine.work,
      agent: 'claude',
      message: `Continue step ${index}`,
      parentTask,
    });
    const added = z.object({ task: z.string(), session_id: z.string() }).parse(result);
    parentTask = added.task;
    lead = await connectAgent(engine, added.session_id);
  }
  expect(runsOf(engine)).toBe(8);
  expect(
    await use(lead, 'open_session', {
      path: engine.work,
      agent: 'claude',
      message: 'Ninth agent',
      parentTask,
    }),
  ).toMatchObject({ error: { reason: 'chain_too_long' } });
  expect(runsOf(engine)).toBe(8);
}, 60_000);
