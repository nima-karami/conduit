import { randomUUID } from 'node:crypto';
import { CLOCK_SKEW_MS } from '@conduit/protocol/network/channel';
import { MAIL_LIFETIME_MS } from '@conduit/protocol/network/tasks';
import { expect, it, vi } from 'vitest';
import { z } from 'zod';
import { enrollEngine, startLiveNetworkCloud, unwrap } from './live-network-cloud';
import { agentOf, connectAgent, soon, startNetworkEngine } from './network-engine';

// The real wait is a minute, and attention.test.ts holds it to that.
vi.mock('../../../apps/engine/network/session/attention', async (original) => {
  const real = await original<typeof import('../../../apps/engine/network/session/attention')>();
  const createWorkerPresence: typeof real.createWorkerPresence = (db, machine, deliver, warn) =>
    real.createWorkerPresence(db, machine, deliver, warn, 200);
  return { ...real, createWorkerPresence };
});

type Agent = Awaited<ReturnType<typeof agentOf>>;
const reply = z.object({ structuredContent: z.looseObject({}) });
const use = async (agent: Agent, tool: string, args: object = {}) =>
  reply.parse(await agent.call(tool, args)).structuredContent;
const messages = async (agent: Agent) =>
  z
    .object({
      messages: z.array(z.object({ body: z.string(), from: z.string(), subject: z.string() })),
    })
    .parse(await use(agent, 'read_inbox', { unread_only: false })).messages;

async function setup() {
  const cloud = await startLiveNetworkCloud();
  const owner = await cloud.user('Alice');
  const a = await startNetworkEngine(cloud.origin, { listen: true });
  cloud.beforeClose(a.stop);
  const b = await startNetworkEngine(cloud.origin, { listen: true });
  cloud.beforeClose(b.stop);
  const home = await enrollEngine(a, cloud.origin, owner.api);
  const away = await enrollEngine(b, cloud.origin, owner.api);
  const directory = async () => unwrap(await owner.api.call('GET directory'));
  return { cloud, a, b, home, away, directory };
}

it('keeps opposite leads separate and delivers each worker report once', async () => {
  const { a, b, home, away, directory } = await setup();
  const leadA = await agentOf(a);
  let leadB = await agentOf(b);
  await vi.waitFor(async () => {
    expect((await directory()).sessions).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ machine: home, session: leadA.session }),
        expect.objectContaining({ machine: away, session: leadB.session }),
      ]),
    );
  }, soon);

  const start = async (lead: Agent, machine: string, path: string, message: string) =>
    z.object({ task: z.string(), session_id: z.string() }).parse(
      await use(lead, 'open_session', {
        machine,
        path,
        agent: 'claude',
        message,
        parentTask: 'none',
        requestId: randomUUID(),
      }),
    );
  const taskA = await start(leadA, away, b.work, 'Check totals');
  const taskB = await start(leadB, home, a.work, 'Check dates');
  const workerB = await connectAgent(a, taskB.session_id);
  const edges = [
    {
      kind: 'leads',
      task: taskA.task,
      from: { machine: home, session: leadA.session },
      to: { machine: away, session: taskA.session_id },
      state: 'active',
    },
    {
      kind: 'leads',
      task: taskB.task,
      from: { machine: away, session: leadB.session },
      to: { machine: home, session: workerB.session },
      state: 'active',
    },
  ];
  await vi.waitFor(
    async () =>
      expect(
        (await directory()).connections.filter(
          ({ kind, state }) => kind === 'leads' && state === 'active',
        ),
      ).toEqual(expect.arrayContaining(edges.map((edge) => expect.objectContaining(edge)))),
    soon,
  );
  const notices = async () =>
    (await messages(leadA))
      .map(({ body }) => body)
      .filter((body) => body.includes('Your subagent’s machine'));
  await b.restart(async () => {
    // Let the production heartbeat deadline expire while A keeps sending heartbeats.
    await vi.waitFor(
      async () => {
        expect(await notices()).toEqual([expect.stringContaining('is offline')]);
      },
      { timeout: 55_000, interval: 200 },
    );
  });
  await vi.waitFor(async () => {
    expect(await notices()).toEqual(
      expect.arrayContaining([
        expect.stringContaining('is offline'),
        expect.stringContaining('is back online'),
      ]),
    );
    expect(await notices()).toHaveLength(2);
  }, soon);
  leadB = await connectAgent(b, leadB.session);
  const workerA = await connectAgent(b, taskA.session_id);

  const report = async (agent: Agent, task: string, text: string) => {
    const args = { task, text, requestId: randomUUID() };
    expect(await use(agent, 'submit_worker_report', args)).not.toHaveProperty('error');
    expect(await use(agent, 'submit_worker_report', args)).not.toHaveProperty('error');
  };
  await report(workerA, taskA.task, 'Totals are ready');
  await report(workerB, taskB.task, 'Dates are ready');
  await vi.waitFor(async () => {
    expect((await messages(leadA)).filter(({ subject }) => subject === 'Report')).toEqual([
      {
        from: `${workerA.session}@${away}`,
        body: expect.stringContaining('Totals are ready'),
        subject: 'Report',
      },
    ]);
    expect((await messages(leadB)).filter(({ subject }) => subject === 'Report')).toEqual([
      {
        from: `${workerB.session}@${home}`,
        body: expect.stringContaining('Dates are ready'),
        subject: 'Report',
      },
    ]);
    expect((await directory()).connections).toEqual(
      expect.arrayContaining(
        edges.map((edge) => expect.objectContaining({ ...edge, state: 'done' })),
      ),
    );
  }, soon);
}, 120_000);

it('delivers the sleeping lead’s report once and returns the expired letter only to its sender', async () => {
  const { a, b, home, away, cloud, directory } = await setup();
  const lead = await agentOf(a);
  const { task, session_id } = z.object({ task: z.string(), session_id: z.string() }).parse(
    await use(lead, 'open_session', {
      machine: away,
      path: b.work,
      agent: 'claude',
      message: 'Check the shipment',
      parentTask: 'none',
    }),
  );
  const worker = await connectAgent(b, session_id);
  const reportId = randomUUID();
  const report = 'The shipment is ready';
  const queued = cloud.cloud.ctx.db.prepare(
    'SELECT state, expires FROM mail WHERE id=? AND sender=? AND recipient=?',
  );
  await a.restart(async () => {
    expect(
      await use(worker, 'submit_worker_report', { task, text: report, requestId: reportId }),
    ).toMatchObject({ waiting: true });
    expect(queued.get(reportId, away, home)).toMatchObject({ state: 'waiting' });
    await b.stop();
  });
  const renewedLead = await connectAgent(a, lead.session);
  await vi.waitFor(async () => {
    expect(await messages(renewedLead)).toEqual([
      {
        from: `${worker.session}@${away}`,
        body: expect.stringContaining(report),
        subject: 'Report',
      },
    ]);
    expect(queued.get(reportId, away, home)).toMatchObject({ state: 'delivered' });
    expect((await directory()).machines).toContainEqual(
      expect.objectContaining({ id: home, online: true }),
    );
  }, soon);

  await b.restart();
  const resumedWorker = await connectAgent(b, worker.session);
  const address = `${lead.session}@${home}`;
  await vi.waitFor(async () => {
    expect(await use(resumedWorker, 'list_sessions')).toMatchObject({
      sessions: expect.arrayContaining([expect.objectContaining({ address })]),
    });
  }, soon);
  const note = 'A follow-up after the report';
  const messageId = randomUUID();
  await a.restart(async () => {
    const issued = cloud.clock();
    expect(
      await use(resumedWorker, 'send_message', {
        to: [address],
        body: note,
        requestId: messageId,
      }),
    ).toMatchObject({ waiting: true });
    const row = z
      .object({ state: z.literal('waiting'), expires: z.number() })
      .parse(queued.get(messageId, away, home));
    expect(row.expires).toBeGreaterThanOrEqual(issued + MAIL_LIFETIME_MS - CLOCK_SKEW_MS);
    expect(row.expires).toBeLessThanOrEqual(cloud.clock() + MAIL_LIFETIME_MS - CLOCK_SKEW_MS);
    const jumped = row.expires - cloud.clock() + 1;
    const margin = 300_000;
    cloud.advance(jumped);
    try {
      cloud.advance(-margin);
      try {
        cloud.cloud.tick();
        expect(queued.get(messageId, away, home)).toMatchObject({ state: 'waiting' });
      } finally {
        cloud.advance(margin);
      }
      cloud.cloud.tick();
      expect(queued.get(messageId, away, home)).toMatchObject({ state: 'expired' });
    } finally {
      cloud.advance(-jumped);
    }
    await b.restart();
    const returningWorker = await connectAgent(b, worker.session);
    await vi.waitFor(async () => {
      expect((await messages(returningWorker)).filter(({ body }) => body.includes(note))).toEqual([
        expect.objectContaining({ subject: 'Not delivered' }),
      ]);
    }, soon);
  });
  const returningLead = await connectAgent(a, lead.session);
  const inbox = await messages(returningLead);
  expect(inbox.filter(({ body }) => body.includes(note))).toEqual([]);
  expect(inbox.filter(({ body }) => body.includes(report))).toEqual([
    expect.objectContaining({ from: `${worker.session}@${away}`, subject: 'Report' }),
  ]);
}, 120_000);
