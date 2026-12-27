import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { CLOCK_SKEW_MS } from '@conduit/protocol/network/channel';
import { ATTACHMENT_PART_BYTES } from '@conduit/protocol/network/message-attachments';
import {
  type AgentCall,
  type CallOutcome,
  MAIL_LIFETIME_MS,
} from '@conduit/protocol/network/tasks';
import { expect, it, onTestFinished, vi } from 'vitest';
import { createAgentCalls, type Delivery } from './calls';
import { createTaskStore } from './task-store';

const person = randomUUID();
const args = { path: '/work', agent: 'claude', message: 'Build it' };
type Way = 'up' | 'offline' | 'answer lost' | 'nonsense';

/** Two engines, each with its own store, and a mailbox between them. */
function setup() {
  let way: Way = 'up';
  let cloud: 'up' | 'away' | 'full' = 'up';
  const mailbox = new Map<string, { call: AgentCall; to: string; expiresAt: number }>();
  const engines = new Map<string, ReturnType<typeof engine>>();
  const agentOf = (call: AgentCall) =>
    ({ via: 'agent', person, device: call.from.machine, session: call.from.session }) as const;
  /** As it comes over a channel or in a letter, when its sender may. */
  async function arrive(to: string, call: AgentCall) {
    const there = engines.get(to);
    if (call.body.tool === 'submit_worker_report' && call.task)
      there?.tasks.heard(call.task, call.from);
    return there?.calls.receive(call, agentOf(call));
  }
  function engine() {
    const machine = randomUUID();
    const db = new DatabaseSync(':memory:');
    onTestFinished(() => db.close());
    const sessions = new Set(['lead', 'other']);
    const inbox: Delivery[] = [];
    const messages = { on: true, allowed: true };
    const starts = new Map<string, string>();
    const ran: string[] = [];
    const warn = vi.fn();
    const exists = vi.fn(async (session: string) => sessions.has(session));
    const open = () => {
      const tasks = createTaskStore(db);
      const calls = createAgentCalls({
        machine,
        owner: person,
        db,
        tasks,
        async ask(to, call) {
          if (way === 'offline') return 'offline';
          if (way === 'nonsense') return { ok: true, value: null };
          const answer = await arrive(to, call);
          return way === 'answer lost' || !answer ? 'lost' : answer;
        },
        async post(call, to, expiresAt) {
          if (cloud === 'away') return { ok: false, error: 'cloud_unreachable' };
          if (cloud === 'full') return { ok: false, error: 'mailbox_full' };
          mailbox.set(call.id, { call, to, expiresAt });
          return { ok: true };
        },
        async postBatch(calls, to, expiresAt) {
          if (cloud === 'away') return { ok: false, error: 'cloud_unreachable' };
          if (cloud === 'full') return { ok: false, error: 'mailbox_full' };
          for (const call of calls) mailbox.set(call.id, { call, to, expiresAt });
          return { ok: true };
        },
        mayDeliver: () => messages.allowed,
        async start(_who, _args, request): Promise<CallOutcome> {
          const session = starts.get(request) ?? `worker-${starts.size + 1}`;
          starts.set(request, session);
          sessions.add(session);
          return { ok: true, value: { session } };
        },
        run: async (_who, tool, args) => {
          ran.push(tool);
          return { ok: true, value: { screen: 'secret', ...args } };
        },
        exists,
        async deliver(message) {
          if (!messages.on) return 'stale';
          if (!inbox.some((m) => m.id === message.id)) inbox.push(message);
          return null;
        },
        changed() {},
        warn,
      });
      return { tasks, calls };
    };
    let made = open();
    return {
      machine,
      db,
      sessions,
      inbox,
      messages,
      starts,
      ran,
      warn,
      exists,
      at: (session: string) => ({ machine, session }),
      get calls() {
        return made.calls;
      },
      get tasks() {
        return made.tasks;
      },
      restart() {
        made = open();
      },
      end(session: string) {
        sessions.delete(session);
        made.tasks.ended({ machine, session });
      },
    };
  }
  const a = engine();
  const b = engine();
  for (const e of [a, b]) engines.set(e.machine, e);
  return {
    a,
    b,
    mailbox,
    set(next: Way) {
      way = next;
    },
    cloud(next: typeof cloud) {
      cloud = next;
    },
    async collect() {
      for (const [id, { call, to }] of [...mailbox]) {
        await arrive(to, call);
        mailbox.delete(id);
      }
    },
    /** A worker of a's lead on b, with its task. */
    async worker() {
      const id = randomUUID();
      const opened = await a.calls.open(a.at('lead'), b.machine, args, id);
      expect(opened).toEqual({ ok: true, value: { session: 'worker-1', task: id } });
      return id;
    },
  };
}

it('a start asked for again gives the same worker and task, also when the first answer was lost', async () => {
  const { a, b, set } = setup();
  const id = randomUUID();
  const open = (more = {}) =>
    a.calls.open(a.at('lead'), b.machine, { ...args, ...more }, id, 'none');
  set('answer lost');
  expect(await open()).toMatchObject({
    ok: false,
    error: 'timeout',
    message: expect.stringContaining(`requestId "${id}"`),
  });
  expect(a.tasks.active(a.at('lead'))).toEqual([]);
  set('up');
  expect(await open()).toEqual({ ok: true, value: { session: 'worker-1', task: id } });
  a.restart();
  b.restart();
  expect(await open()).toEqual({ ok: true, value: { session: 'worker-1', task: id } });
  expect(await open({ message: 'Another brief' })).toMatchObject({ error: 'conflict' });
  expect(b.starts.size).toBe(1);
  const task = { id, chain: [a.at('lead'), b.at('worker-1')], state: 'active' };
  expect(a.tasks.active(a.at('lead'))).toEqual([task]);
  expect(b.tasks.active(b.at('worker-1'))).toEqual([task]);
});

it('starts nothing on a machine that is offline, and leaves no task', async () => {
  const { a, b, set, mailbox } = setup();
  set('offline');
  expect(await a.calls.open(a.at('lead'), b.machine, args, randomUUID())).toMatchObject({
    error: 'machine_offline',
  });
  expect(mailbox.size).toBe(0);
  expect(a.tasks.active(a.at('lead'))).toEqual([]);
});

it('a report reaches its lead once and ends the task on both sides', async () => {
  const { a, b, worker } = setup();
  const task = await worker();
  const request = randomUUID();
  const report = () => b.calls.report(b.at('worker-1'), task, 'Done', request, person);
  expect(await report()).toMatchObject({ ok: true });
  expect(await report()).toMatchObject({ ok: true });
  expect(a.inbox).toEqual([
    { id: request, from: b.at('worker-1'), to: 'lead', kind: 'report', text: 'Done' },
  ]);
  for (const e of [a, b]) expect(e.tasks.get(task)?.state).toBe('done');
});

it('a report to a machine that is away waits, and arrives once however often it was sent', async () => {
  const { a, b, worker, set, collect, mailbox } = setup();
  const task = await worker();
  const request = randomUUID();
  const report = () => b.calls.report(b.at('worker-1'), task, 'Done', request, person);
  set('answer lost');
  expect(await report()).toEqual({ ok: true, value: { waiting: true } });
  b.restart();
  expect(await report()).toEqual({ ok: true, value: { waiting: true } });
  expect(mailbox.size).toBe(1);
  await collect();
  expect(a.inbox).toHaveLength(1);
  expect(a.tasks.get(task)?.state).toBe('done');
});

it('keeps what the Cloud could not take, and sends it after a restart', async () => {
  const { a, b, worker, set, cloud, collect, mailbox } = setup();
  const task = await worker();
  set('offline');
  cloud('away');
  const request = randomUUID();
  expect(await b.calls.report(b.at('worker-1'), task, 'Done', request, person)).toEqual({
    ok: true,
    value: { waiting: true },
  });
  expect(mailbox.size).toBe(0);
  b.restart();
  cloud('up');
  await b.calls.flush();
  await b.calls.flush();
  expect(mailbox.size).toBe(1);
  await collect();
  expect(a.inbox).toMatchObject([{ kind: 'report', text: 'Done' }]);
});

it('sends what may have arrived again only as a letter, because the right to report can end with the first copy', async () => {
  const { a, b, worker, set, cloud, collect, mailbox } = setup();
  const task = await worker();
  const request = randomUUID();
  const report = () => b.calls.report(b.at('worker-1'), task, 'Done', request, person);
  set('answer lost');
  cloud('away');
  expect(await report()).toEqual({ ok: true, value: { waiting: true } });
  expect(a.tasks.get(task)?.state).toBe('done');
  set('up');
  cloud('up');
  expect(await report()).toEqual({ ok: true, value: { waiting: true } });
  expect(mailbox.size).toBe(1);
  await collect();
  expect(a.inbox).toHaveLength(1);
});

it('says so when the mailbox is full, and the report can be sent again', async () => {
  const { a, b, worker, set, cloud } = setup();
  const task = await worker();
  set('offline');
  cloud('full');
  const request = randomUUID();
  const report = () => b.calls.report(b.at('worker-1'), task, 'Done', request, person);
  expect(await report()).toMatchObject({ ok: false, error: 'mailbox_full' });
  expect(b.tasks.get(task)?.state).toBe('active');
  set('up');
  expect(await report()).toMatchObject({ ok: true });
  expect(a.inbox).toHaveLength(1);
});

it('a report whose lead has ended goes to its person', async () => {
  const { a, b, worker } = setup();
  const task = await worker();
  a.end('lead');
  expect(await b.calls.report(b.at('worker-1'), task, 'Done', randomUUID(), person)).toMatchObject({
    ok: true,
  });
  expect(a.inbox).toMatchObject([{ to: null, kind: 'report', text: 'Done' }]);
});

it('takes a report only from the agent that has the task', async () => {
  const { a, b, worker } = setup();
  const task = await worker();
  expect(await b.calls.report(b.at('other'), task, 'Mine', randomUUID(), person)).toMatchObject({
    error: 'not_found',
  });
  const known = b.tasks.get(task);
  const forged: AgentCall = {
    id: randomUUID(),
    from: b.at('other'),
    task: known,
    body: { tool: 'submit_worker_report', to: a.at('lead'), text: 'Mine' },
  };
  const who = { via: 'agent', person, device: b.machine, session: 'other' } as const;
  expect(await a.calls.receive(forged, who)).toMatchObject({ error: 'no_access' });
  expect(await a.calls.receive(forged, { ...who, session: 'worker-1' })).toMatchObject({
    error: 'no_access',
  });
  expect(a.inbox).toEqual([]);
  expect(a.tasks.get(task)?.state).toBe('active');
});

it.each([
  'task id',
  'chain',
  'sender machine',
  'sender session',
  'recipient machine',
  'recipient session',
  'direction',
] as const)('refuses a task report with the wrong %s as an unknown task', async (mismatch) => {
  const { a, b, worker } = setup();
  const id = await worker();
  const lead = a.at('lead');
  const from = b.at('worker-1');
  const known = { id, chain: [lead, from], state: 'active' as const };
  const body = { tool: 'submit_worker_report' as const, to: lead, text: 'Done' };
  const call: AgentCall = {
    id: randomUUID(),
    from,
    task: known,
    body,
  };
  if (mismatch === 'task id') call.task = { ...known, id: randomUUID() };
  if (mismatch === 'chain') call.task = { ...known, chain: [a.at('ancestor'), ...known.chain] };
  if (mismatch === 'sender machine') call.from = { ...from, machine: randomUUID() };
  if (mismatch === 'sender session') call.from = { ...from, session: 'other' };
  if (mismatch === 'recipient machine') body.to = { ...lead, machine: randomUUID() };
  if (mismatch === 'recipient session') body.to = { ...lead, session: 'other' };
  if (mismatch === 'direction') {
    call.from = lead;
    body.to = from;
  }
  const receiver = mismatch === 'direction' ? b : a;
  expect(
    await receiver.calls.receive(call, {
      via: 'agent',
      person,
      device: call.from.machine,
      session: call.from.session,
    }),
  ).toMatchObject({ ok: false, error: 'no_access' });
  expect(receiver.inbox).toEqual([]);
  expect(receiver.tasks.get(id)?.state).toBe('active');
});

it('only the agent that gave a task cancels it, and the other one hears of it once', async () => {
  const { a, b, worker } = setup();
  const task = await worker();
  expect(await a.calls.cancel(a.at('other'), task, person)).toMatchObject({ error: 'not_found' });
  expect(await b.calls.cancel(b.at('worker-1'), task, person)).toMatchObject({
    error: 'not_found',
  });
  for (let i = 0; i < 2; i++)
    expect(await a.calls.cancel(a.at('lead'), task, person)).toMatchObject({ ok: true });
  expect(b.inbox).toMatchObject([{ to: 'worker-1', kind: 'cancelled' }]);
  for (const e of [a, b]) expect(e.tasks.get(task)?.state).toBe('cancelled');
});

it('a message needs no task, and one with a task names the task it belongs to', async () => {
  const { a, b, worker } = setup();
  const task = await worker();
  const say = (parent?: string, request = randomUUID()) =>
    b.calls.message(b.at('worker-1'), a.at('other'), 'Hello', request, person, parent);
  expect(await say()).toMatchObject({ ok: true });
  expect(a.tasks.active(a.at('other'))).toEqual([]);
  expect(await say(randomUUID())).toMatchObject({ error: 'task_required' });
  const request = randomUUID();
  expect(await say(task, request)).toMatchObject({ ok: true, value: { task: request } });
  expect(a.tasks.active(a.at('other'))[0].chain).toEqual([
    a.at('lead'),
    b.at('worker-1'),
    a.at('other'),
  ]);
  expect(
    await b.calls.message(b.at('worker-1'), a.at('lead'), 'You', randomUUID(), person, task),
  ).toMatchObject({ error: 'would_loop' });
  expect(
    await b.calls.message(b.at('worker-1'), a.at('gone'), 'Hello', randomUUID(), person),
  ).toMatchObject({ error: 'session_ended' });
});

it('a worker whose start got no answer reports to the lead that asked for it', async () => {
  const { a, b, set } = setup();
  const task = randomUUID();
  const open = () => a.calls.open(a.at('lead'), b.machine, args, task);
  set('answer lost');
  expect(await open()).toMatchObject({ error: 'timeout' });
  a.restart();
  set('offline');
  // Now it is refused for sure, but the first one did start.
  expect(await open()).toMatchObject({ error: 'machine_offline' });
  set('up');
  const report = () => b.calls.report(b.at('worker-1'), task, 'Done', randomUUID(), person);
  expect(await report()).toEqual({ ok: true, value: {} });
  expect(a.inbox).toMatchObject([{ to: 'lead', kind: 'report', text: 'Done' }]);
  expect(b.inbox).toEqual([]);
  expect(a.tasks.get(task)?.state).toBe('done');
  expect(await open()).toEqual({ ok: true, value: { session: 'worker-1', task } });
  expect(b.starts.size).toBe(1);
});

it.each(['never asked for it', 'has ended'])(
  'a report to a lead that %s goes to its own person, in words that are true',
  async (why) => {
    const { a, b, set } = setup();
    const task = randomUUID();
    set('answer lost');
    await a.calls.open(a.at('lead'), b.machine, args, task);
    set('up');
    if (why === 'has ended') a.end('lead');
    else a.tasks.unasked(task);
    const said = await b.calls.report(b.at('worker-1'), task, 'Done', randomUUID(), person);
    expect(said, why).toMatchObject({
      ok: false,
      error: 'no_access',
      message: expect.stringContaining('cannot be told any more'),
    });
    expect(a.inbox).toEqual([]);
    expect(b.inbox).toMatchObject([{ to: null, kind: 'report', text: 'Done' }]);
  },
);

it('a lead hears when its cancel never reached the worker', async () => {
  const { a, b, worker, set } = setup();
  const task = await worker();
  set('offline');
  expect(await a.calls.cancel(a.at('lead'), task, person)).toMatchObject({ ok: true });
  const [{ id }] = a.db.prepare('SELECT id FROM engine_sent').all();
  expect(await a.calls.undelivered(String(id))).toBe(true);
  expect(a.inbox).toMatchObject([{ to: 'lead', kind: 'uncancelled', text: task }]);
  expect(b.inbox).toEqual([]);
});

it('a lead whose cancel is refused at once hears so, and the task still ends here', async () => {
  const { a, b, worker } = setup();
  const task = await worker();
  b.db.exec('DELETE FROM engine_task_agents; DELETE FROM engine_tasks');
  for (let i = 0; i < 2; i++)
    expect(await a.calls.cancel(a.at('lead'), task, person)).toMatchObject({
      ok: false,
      error: 'no_access',
      message: expect.stringContaining('may still be running'),
    });
  expect(a.tasks.get(task)?.state).toBe('cancelled');
  expect(b.inbox).toEqual([]);
});

it('a report stays until its person could be given it', async () => {
  const { b, worker, set } = setup();
  const task = await worker();
  set('offline');
  const request = randomUUID();
  await b.calls.report(b.at('worker-1'), task, 'Done', request, person);
  b.messages.on = false;
  expect(await b.calls.undelivered(request)).toBe(false);
  expect(b.calls.returned(request)).toMatchObject({ call: { id: request } });
  b.messages.on = true;
  expect(await b.calls.undelivered(request)).toBe(true);
  expect(b.inbox).toMatchObject([{ to: null, text: 'Done' }, { kind: 'undelivered' }]);
});

it('a letter lasts a little less than the Cloud allows, whose clock may be behind', async () => {
  const { b, worker, set, mailbox } = setup();
  const task = await worker();
  clock(1_800_000_000_000);
  set('offline');
  await b.calls.report(b.at('worker-1'), task, 'Done', randomUUID(), person);
  const [{ expiresAt }] = mailbox.values();
  expect(expiresAt).toBe(1_800_000_000_000 + MAIL_LIFETIME_MS - CLOCK_SKEW_MS);
});

it('two presses at once start one worker and both hear of it', async () => {
  const { a, b } = setup();
  const id = randomUUID();
  const open = (message: string) =>
    a.calls.open(a.at('lead'), b.machine, { ...args, message }, id, 'none');
  const [first, second, other] = await Promise.all([open('Build'), open('Build'), open('Test')]);
  expect(first).toEqual({ ok: true, value: { session: 'worker-1', task: id } });
  expect(second).toEqual(first);
  expect(other).toMatchObject({ error: 'conflict' });
});

it('an answer that makes no sense is refused in words', async () => {
  const { a, b, set } = setup();
  set('nonsense');
  expect(await a.calls.open(a.at('lead'), b.machine, args, randomUUID())).toMatchObject({
    error: 'invalid',
    message: expect.stringContaining('may have started'),
  });
  const task = randomUUID();
  expect(await a.calls.message(a.at('lead'), b.at('other'), 'Hello', task, person, 'none')).toEqual(
    { ok: true, value: { task } },
  );
});

it('what its receiver would refuse is never stored, and a damaged one holds up no other', async () => {
  const { a, b, worker, set, cloud, mailbox } = setup();
  const task = await worker();
  set('offline');
  cloud('away');
  const report = (text: string) =>
    b.calls.report(b.at('worker-1'), task, text, randomUUID(), person);
  const rows = () => b.db.prepare('SELECT id FROM engine_sent').all().length;
  expect(await report('\u0001'.repeat(256 * 1024))).toMatchObject({ error: 'invalid' });
  expect(rows()).toBe(0);
  const add = b.db.prepare('INSERT INTO engine_sent VALUES(?,?,?,?,NULL,?)');
  for (const [i, text] of ['{', '{}'].entries()) add.run(randomUUID(), a.machine, '', text, i);
  await report('Done');
  cloud('up');
  await b.calls.flush();
  expect([...mailbox.values()].map(({ call }) => call.body)).toMatchObject([{ text: 'Done' }]);
  expect(b.warn).toHaveBeenCalledTimes(2);
});

it('a call that was answered while older ones went out is not posted too', async () => {
  const { a, b, set, cloud, mailbox } = setup();
  const say = (text: string) =>
    b.calls.message(b.at('other'), a.at('lead'), text, randomUUID(), person);
  set('offline');
  cloud('away');
  await say('first');
  await say('second');
  cloud('up');
  const flushed = b.calls.flush();
  const [, second] = b.db.prepare('SELECT id FROM engine_sent ORDER BY expires,rowid').all();
  b.calls.delivered(String(second.id));
  await flushed;
  expect([...mailbox.values()].map(({ call }) => call.body)).toMatchObject([{ text: 'first' }]);
});

it('mail that comes back can be sealed again, or its sender hears that it never arrived', async () => {
  const { a, b, worker, set } = setup();
  const task = await worker();
  set('offline');
  const request = randomUUID();
  await b.calls.report(b.at('worker-1'), task, 'Done', request, person);
  expect(b.calls.returned(request)).toMatchObject({ to: a.machine, call: { id: request } });
  expect(await b.calls.undelivered(request)).toBe(true);
  expect(b.inbox).toMatchObject([
    { to: null, kind: 'report', text: 'Done' },
    { to: 'worker-1', kind: 'undelivered', text: 'Done' },
  ]);
  expect(b.calls.returned(request)).toBeNull();
});

it('refuses a call that names another machine than its caller proved to be, and delivers nothing', async () => {
  const { a, b } = setup();
  const who = { via: 'agent', person, device: b.machine, session: 'lead' } as const;
  const body = { tool: 'send_message', to: a.at('other'), text: 'Forged order' } as const;
  const call = (from: AgentCall['from']) => ({ id: randomUUID(), from, task: null, body });
  expect(await a.calls.receive(call(a.at('lead')), who)).toMatchObject({ error: 'no_access' });
  expect(a.inbox).toEqual([]);
  expect(await a.calls.receive(call(b.at('lead')), who)).toMatchObject({ ok: true });
  expect(a.inbox).toHaveLength(1);
});

it('one machine is heard so often, whichever names its agents have, and the others as before', async () => {
  const { a, b } = setup();
  const say = (session: string) =>
    b.calls.message(b.at(session), a.at('lead'), 'Hello', randomUUID(), person);
  for (let i = 0; i < 120; i++) expect(await say(`made-up-${i}`)).toMatchObject({ ok: true });
  a.restart();
  expect(await say('another')).toMatchObject({ error: 'limit' });
  expect(a.inbox).toHaveLength(120);
  for (let i = 0; i <= 120; i++)
    expect(
      await a.calls.message(a.at('other'), a.at('lead'), 'Hi', randomUUID(), person),
    ).toMatchObject({ ok: true });
  expect(await a.calls.message(a.at('lead'), b.at('other'), 'Hi', randomUUID(), person)).toEqual({
    ok: true,
    value: {},
  });
});

/** Calls straight into one engine, from any machine of any person. */
function calling(to: ReturnType<typeof setup>['a']) {
  const from = (device: string, who: string) =>
    ({ via: 'agent', person: who, device, session: 'x' }) as const;
  return {
    say(device: string, who: string, session = 'lead') {
      const body = { tool: 'send_message', to: to.at(session), text: 'Hi' } as const;
      const call = { id: randomUUID(), from: { machine: device, session: 'x' }, task: null, body };
      return to.calls.receive(call, from(device, who));
    },
    use(
      device: string,
      who: string,
      name: 'send_input' | 'read_screen',
      id: string = randomUUID(),
    ) {
      const body = { tool: 'run', name, args: { session: 'lead' } } as const;
      const call = { id, from: { machine: device, session: 'x' }, task: null, body };
      return to.calls.receive(call, from(device, who));
    },
  };
}
const accepted = (all: CallOutcome[]) => all.filter((one) => one.ok).length;
function clock(at = Date.now()) {
  const spy = vi.spyOn(Date, 'now').mockReturnValue(at);
  onTestFinished(() => spy.mockRestore());
  return (ms: number) => void spy.mockReturnValue(at + ms);
}
const HOUR = 3_600_000;

it('calls that come together share the limit of one machine', async () => {
  const { a, b } = setup();
  const { say } = calling(a);
  const all = await Promise.all(Array.from({ length: 200 }, () => say(b.machine, person)));
  expect(accepted(all)).toBe(120);
  expect(a.inbox).toHaveLength(120);
});

it('a day has a limit too, and a clock that was ahead for a while leaves none behind', async () => {
  const { a, b } = setup();
  const { say } = calling(a);
  const tick = clock();
  const taken = a.db.prepare('INSERT INTO engine_taken VALUES(?,?,?)');
  for (let i = 0; i < 4999; i++) taken.run(b.machine, person, Date.now() - HOUR);
  expect(await say(b.machine, person)).toMatchObject({ ok: true });
  expect(await say(b.machine, person)).toMatchObject({ error: 'limit' });
  tick(24 * HOUR);
  expect(await say(b.machine, person)).toMatchObject({ ok: true });
  tick(30 * 24 * HOUR);
  for (let i = 0; i < 120; i++) await say(b.machine, person);
  expect(await say(b.machine, person)).toMatchObject({ error: 'limit' });
  tick(24 * HOUR + 120_000);
  expect(await say(b.machine, person)).toMatchObject({ ok: true });
});

it('what is refused costs a place among the calls asked, and none among those carried out', async () => {
  const { a, b } = setup();
  const { say } = calling(a);
  const tick = clock();
  for (let i = 0; i < 299; i++)
    expect(await say(b.machine, person, 'gone')).toMatchObject({ error: 'session_ended' });
  expect(await say(b.machine, person)).toMatchObject({ ok: true });
  a.exists.mockClear();
  expect(await say(b.machine, person)).toMatchObject({ error: 'limit' });
  expect(a.exists).not.toHaveBeenCalled();
  tick(60_000);
  expect(await say(b.machine, person)).toMatchObject({ ok: true });
});

it('a call that fails here gives its place back', async () => {
  const { a, b } = setup();
  const { say } = calling(a);
  a.exists.mockRejectedValue(Error('disk full'));
  for (let i = 0; i < 120; i++) await expect(say(b.machine, person)).rejects.toThrow('disk full');
  a.exists.mockResolvedValue(true);
  expect(await say(b.machine, person)).toMatchObject({ ok: true });
});

it('the machines of another person share three times the limit, and those of the owner do not', async () => {
  const { a } = setup();
  const { say, use } = calling(a);
  const each = async (times: number, ask: (device: string) => Promise<CallOutcome>) => {
    const machines = Array.from({ length: 5 }, () => randomUUID());
    const all = machines.flatMap((device) => Array.from({ length: times }, () => ask(device)));
    return accepted(await Promise.all(all));
  };
  const friend = randomUUID();
  expect(await each(100, (m) => say(m, friend))).toBe(360);
  expect(await each(100, (m) => say(m, person))).toBe(500);
  const other = randomUUID();
  expect(await each(20, (m) => use(m, other, 'send_input'))).toBe(60);
  expect(await each(100, (m) => use(m, other, 'read_screen'))).toBe(360);
  expect(await each(20, (m) => use(m, person, 'send_input'))).toBe(100);
});

it('the answer of a tool is kept for an hour', async () => {
  const { a, b } = setup();
  const { use } = calling(a);
  const id = randomUUID();
  const tick = clock();
  for (const [ms, times] of [
    [0, 1],
    [HOUR - 1, 1],
    [HOUR, 2],
  ]) {
    tick(ms);
    a.restart();
    await use(b.machine, person, 'send_input', id);
    expect(a.ran).toHaveLength(times);
  }
});

it('a message over 32 KB and a report over 256 KB are refused where they are written and where they arrive', async () => {
  const { a, b, worker } = setup();
  const task = await worker();
  const text = 'é'.repeat(16 * 1024 + 1);
  const refused = { error: 'invalid', message: expect.stringContaining('32 KB') };
  const id = randomUUID();
  const from = b.at('worker-1');
  expect(await b.calls.message(from, a.at('lead'), text, id, person)).toMatchObject(refused);
  const report = 'é'.repeat(128 * 1024 + 1);
  const refusedReport = { error: 'invalid', message: expect.stringContaining('256 KB') };
  expect(await b.calls.report(from, task, report, id, person)).toMatchObject(refusedReport);
  const who = { via: 'agent', person, device: b.machine, session: from.session } as const;
  const body = { tool: 'send_message', to: a.at('lead'), text } as const;
  expect(await a.calls.receive({ id, from, task: null, body }, who)).toMatchObject(refused);
  const given = { id: task, chain: [a.at('lead'), from], state: 'active' as const };
  const sent = { tool: 'submit_worker_report', to: a.at('lead'), text: report } as const;
  expect(await a.calls.receive({ id, from, task: given, body: sent }, who)).toMatchObject(
    refusedReport,
  );
  expect(a.inbox).toEqual([]);
});

it('a repeat expires when the first one does, and an answered text is not kept', async () => {
  const { a, b, worker, set, cloud, mailbox } = setup();
  const task = await worker();
  const texts = () => b.db.prepare('SELECT id FROM engine_sent WHERE call IS NOT NULL').all();
  await b.calls.message(b.at('worker-1'), a.at('lead'), 'Hello', randomUUID(), person);
  expect(texts()).toEqual([]);
  const id = randomUUID();
  const report = () => b.calls.report(b.at('worker-1'), task, 'Done', id, person);
  set('offline');
  cloud('away');
  await report();
  const [{ expires }] = b.db.prepare('SELECT expires FROM engine_sent WHERE id=?').all(id);
  const later = Date.now() + 60_000;
  const clock = vi.spyOn(Date, 'now').mockReturnValue(later);
  onTestFinished(() => clock.mockRestore());
  cloud('up');
  await report();
  expect(mailbox.get(id)?.expiresAt).toBe(expires);
});

it('nobody but its lead ends a task from another machine', async () => {
  const { a, b, worker } = setup();
  const task = await worker();
  const chain = [a.at('lead'), b.at('worker-1')];
  const cancel = (session: string) =>
    b.calls.receive(
      {
        id: randomUUID(),
        from: a.at(session),
        task: { id: task, chain, state: 'active' },
        body: { tool: 'cancel_task' },
      },
      { via: 'agent', person, device: a.machine, session },
    );
  expect(await cancel('other')).toMatchObject({ error: 'no_access' });
  expect(b.tasks.get(task)?.state).toBe('active');
  expect(await cancel('lead')).toMatchObject({ ok: true });
  expect(b.tasks.get(task)?.state).toBe('cancelled');
});

it('types once for one call, and keeps nothing of what a screen showed', async () => {
  const { a, b, set } = setup();
  const who = { via: 'agent', person, device: a.machine, session: 'lead' } as const;
  const call = (name: 'send_input' | 'read_screen'): AgentCall => ({
    id: randomUUID(),
    from: a.at('lead'),
    task: null,
    body: { tool: 'run', name, args: { session: 'other' } },
  });
  const typed = call('send_input');
  for (let i = 0; i < 2; i++) expect(await b.calls.receive(typed, who)).toMatchObject({ ok: true });
  expect(b.ran).toEqual(['send_input']);
  const read = call('read_screen');
  await b.calls.receive(read, who);
  await b.calls.receive(read, who);
  expect(b.ran).toEqual(['send_input', 'read_screen', 'read_screen']);
  expect(b.db.prepare('SELECT * FROM engine_received WHERE id=?').all(read.id)).toEqual([]);
  set('answer lost');
  expect(
    await a.calls.run(a.at('lead'), b.machine, 'send_input', {}, new AbortController().signal),
  ).toMatchObject({
    ok: false,
    error: 'timeout',
  });
});

it('delivers one complete attachment after losing the first part’s live answer', async () => {
  const f = setup();
  const file = { name: 'note.txt', bytes: Buffer.alloc(ATTACHMENT_PART_BYTES + 10, 65) };
  f.set('answer lost');
  const result = await f.a.calls.message(
    f.a.at('lead'),
    f.b.at('other'),
    'Read this',
    randomUUID(),
    person,
    undefined,
    [file],
  );
  expect(result).toMatchObject({ ok: true, value: { waiting: true } });
  expect(f.b.inbox).toEqual([]);
  await f.collect();
  expect(f.b.inbox).toHaveLength(1);
  expect(f.b.inbox[0]).toMatchObject({ text: 'Read this', attachments: [file] });
});

it('resumes the sender’s complete transfer after the Cloud returns and the sender restarts', async () => {
  const f = setup();
  const file = { name: 'note.txt', bytes: Buffer.alloc(ATTACHMENT_PART_BYTES + 10, 65) };
  f.set('offline');
  f.cloud('away');
  expect(
    await f.a.calls.message(
      f.a.at('lead'),
      f.b.at('other'),
      'Read this',
      randomUUID(),
      person,
      undefined,
      [file],
    ),
  ).toMatchObject({ ok: true, value: { waiting: true } });
  expect(f.mailbox.size).toBe(0);
  f.a.restart();
  f.cloud('up');
  await f.a.calls.flush();
  expect(f.mailbox.size).toBe(3);
  await f.collect();
  expect(f.b.inbox).toHaveLength(1);
  expect(f.b.inbox[0]).toMatchObject({ attachments: [file] });
});

it('does not queue an incomplete attachment when the offline mailbox has no room', async () => {
  const f = setup();
  f.set('offline');
  f.cloud('full');
  const file = { name: 'note.txt', bytes: Buffer.from('Words') };
  expect(
    await f.a.calls.message(
      f.a.at('lead'),
      f.b.at('other'),
      'Read this',
      randomUUID(),
      person,
      undefined,
      [file],
    ),
  ).toMatchObject({
    ok: false,
    error: 'mailbox_full',
    message: expect.stringContaining('offline'),
  });
  expect(f.mailbox.size).toBe(0);
  expect(f.b.inbox).toEqual([]);
});

it('checks access again before giving the assembled attachment to the recipient', async () => {
  const f = setup();
  f.set('offline');
  const file = { name: 'note.txt', bytes: Buffer.from('Words') };
  expect(
    await f.a.calls.message(
      f.a.at('lead'),
      f.b.at('other'),
      'Read this',
      randomUUID(),
      person,
      undefined,
      [file],
    ),
  ).toMatchObject({ ok: true });
  f.b.messages.allowed = false;
  await f.collect();
  expect(f.b.inbox).toEqual([]);
  expect(f.b.db.prepare('SELECT count(*) AS n FROM message_attachment_parts').get()?.n).toBe(0);
});
