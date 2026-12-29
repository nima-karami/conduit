import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as wait } from 'node:timers/promises';
import { currentTrace } from '@conduit/node-support/trace';
import type { Level } from '@conduit/protocol/network/access';
import { ChannelClosed } from '@conduit/protocol/network/channel';
import { createCloudCaller, requestAdmission } from '@conduit/protocol/network/cloud-caller';
import { type CallOutcome, type RoutedTool, routedTool } from '@conduit/protocol/network/tasks';
import { startTwoEngines, type TestEngine } from '@conduit/test-support/network/two-engines';
import { expect, it, onTestFinished, vi } from 'vitest';
import { createRemoteSession } from '../../../../packages/client/host/remote-session';
import { createSizeArbiter } from '../../runtime/size-owner';
import { createMailbox } from '../mail/mailbox';
import { createDesk } from '../session/desk';
import { createSessionHost } from '../session/host';
import { createMachineSettings } from '../session/machine-settings';
import { type AgentPort, createAgentNetwork } from './agent-network';
import { createAttachmentStore } from './attachment-store';
import type { Delivery } from './calls';
import { createTaskStore } from './task-store';

const soon = { timeout: 15_000, interval: 50 };
type Written = {
  level: string;
  msg: string;
  data?: Record<string, unknown>;
  traceId?: string;
};
/** With `friend` the second machine is another person's, who lets the first one's agents start agents there. */
async function setup({
  friend = false,
  receiveAttachments,
}: {
  friend?: boolean;
  receiveAttachments?: (
    db: DatabaseSync,
    owner: string,
  ) => ReturnType<typeof createAttachmentStore>;
} = {}) {
  const { cloud, owner, client, engines, close } = await startTwoEngines();
  let worker = owner;
  const grantId = randomUUID();
  const at = Date.now();
  let departure: ReadonlySet<string> | undefined;
  const share = (level: Level) => {
    const on = { kind: 'machine', id: engines[1].device.id } as const;
    const [by, to, network] = [worker.id, owner.id, worker.network];
    cloud.setGrants([{ id: grantId, at, network, by, to, on, level, agentsToo: true }]);
  };
  if (friend) {
    worker = cloud.person('Friend');
    const device = await cloud.device(worker.id, 'engine', 'Theirs');
    const publicCloud = createCloudCaller({ origin: cloud.origin, token: async () => null });
    const admission = await requestAdmission(publicCloud, cloud.origin, device.keys);
    if (!admission.ok) throw Error(admission.error);
    const { token } = admission.value;
    const api = createCloudCaller({ origin: cloud.origin, token: async () => token });
    engines[1] = { device, api, connect: (options) => cloud.connect(device, options) };
    cloud.addMember(worker.network, owner.id);
    share('control-start');
  }
  const dir = mkdtempSync(join(tmpdir(), 'agent-network-'));
  const ends: (() => Promise<void> | void)[] = [];
  onTestFinished(async () => {
    for (const end of ends.reverse()) await end();
    await close();
    rmSync(dir, { recursive: true, force: true });
  });
  async function host({ device, connect, api }: TestEngine) {
    const machine = device.id;
    const { person } = device;
    const db = new DatabaseSync(':memory:');
    const sessions = new Set(['lead']);
    const inbox: Delivery[] = [];
    const messaging = { on: true };
    const run = vi.fn<AgentPort['run']>(async () => ({ ok: true, value: { ok: true, value: {} } }));
    const start = vi.fn<AgentPort['start']>(async () => {
      sessions.add('worker');
      return { ok: true, value: { session: 'worker' } };
    });
    const tasks = createTaskStore(db);
    const records: Written[] = [];
    const write = (level: string) => (_scope: string, msg: string, data?: Written['data']) =>
      void records.push({ level, msg, data, traceId: currentTrace() });
    const log = { debug: write('debug'), info: write('info'), warn: write('warn') };
    const observe = vi.fn();
    const settings = createMachineSettings({
      file: join(dir, `${machine}.json`),
      owner: () => person,
      name: machine,
      startsWithComputer: null,
      changed: () => relay.settingsChanged(),
    });
    const relay = createSessionHost({
      db,
      owner: person,
      machine,
      issuer: cloud.origin,
      keys: async () => cloud.cloudKeys,
      cloud: api,
      connect,
      settings,
      reportRefused: vi.fn(),
      input: vi.fn(),
      here: vi.fn(),
      sizeOwner: createSizeArbiter({
        announce: vi.fn(),
        apply: vi.fn(),
        currentSize: vi.fn(),
        now: Date.now,
        after: vi.fn(),
      }),
      form: 'full',
      version: '1',
      desk: createDesk(),
      ended: async () => null,
      running: () => null,
      onOutput: () => () => {},
      observe,
      log,
      agents: () => [],
      remoteAsks: () => 0,
      sessions: () => [],
      connections: () => tasks.connections(),
      reported: () => {},
      activeTask: (who, session) =>
        tasks.connected({ machine: who.device, session: who.session }, { machine, session }),
      departureLimits: (guest, session) =>
        person === worker.id && guest === owner.id && session === 'worker' ? departure : undefined,
      ownersOnly: (session) => session === 'setup',
      dropped: vi.fn(),
      resolve: (frame, name, who) => network.resolve(frame, name, who),
      open: (channel) => network.open(channel),
      ownPort: vi.fn(),
      signedOut: vi.fn(),
    });
    const network = createAgentNetwork({
      db,
      tasks,
      owner: person,
      ...(machine === engines[1].device.id && receiveAttachments
        ? { attachmentStore: receiveAttachments(db, person) }
        : {}),
      peer: relay.peer,
      access: relay.access,
      cloud: api,
      issuer: cloud.origin,
      keys: device.keys,
      certificate: () => cloud.certificate(machine),
      cloudKeys: async () => cloud.cloudKeys,
      log,
      changed: relay.changed,
      warn: vi.fn(),
      start,
      run,
      exists: async (session) => sessions.has(session),
      async deliver(message) {
        if (!messaging.on) return 'stale';
        if (!inbox.some((m) => m.id === message.id)) inbox.push(message);
        return null;
      },
    });
    ends.push(async () => {
      await network.close();
      await relay.close();
      db.close();
    });
    await vi.waitFor(() => {
      expect(relay.peer.state()).toBe('online');
      expect(relay.access.revoked(machine)).toBe(false);
    }, soon);
    const at = (session: string) => ({ machine, session });
    return {
      machine,
      person,
      db,
      keys: device.keys,
      run,
      start,
      sessions,
      inbox,
      messaging,
      tasks,
      at,
      access: relay.access,
      calls: network.calls,
      close: network.close,
      collect: network.collect,
      api,
      records,
      observe,
    };
  }
  const [a, b] = await Promise.all(engines.map(host));
  if (friend)
    await vi.waitFor(() => {
      const who = { via: 'agent', person: owner.id, device: a.machine, session: 'lead' } as const;
      const on = { kind: 'machine', id: b.machine } as const;
      expect(b.access.decide(who, 'session.start', on).ok).toBe(true);
    }, soon);
  const task = randomUUID();
  const args = { path: '/work', agent: 'claude', message: 'Build it' };
  const opened = await a.calls.open(a.at('lead'), b.machine, args, task);
  expect(opened).toEqual({ ok: true, value: { session: 'worker', task } });
  const report = (request = randomUUID(), text = 'It is built') =>
    b.calls.report(b.at('worker'), task, text, request, worker.id);
  /** The mailbox of one of them by itself. */
  const mailbox = (of: typeof a, more: Partial<Parameters<typeof createMailbox>[0]>) =>
    createMailbox({
      cloud: of.api,
      issuer: cloud.origin,
      keys: of.keys,
      certificate: () => cloud.certificate(of.machine),
      cloudKeys: async () => cloud.cloudKeys,
      blocked: () => null,
      take: async () => 'delivered',
      delivered: vi.fn(),
      returned: () => null,
      undelivered: async () => true,
      warn: vi.fn(),
      signal: new AbortController().signal,
      ...more,
    });
  const depart = () => {
    departure = new Set([`${grantId}:${at}`]);
  };
  return { cloud, owner, worker, client, a, b, task, report, share, mailbox, depart };
}

it('gives a task to an agent on another machine and hears its report, over the encrypted relay', async () => {
  const { a, b, task, report } = await setup();
  expect(b.tasks.active(b.at('worker'))).toMatchObject([{ id: task }]);
  expect(await report()).toEqual({ ok: true, value: {} });
  expect(a.inbox).toMatchObject([{ kind: 'report', to: 'lead', text: 'It is built' }]);
  expect(a.tasks.get(task)?.state).toBe('done');
}, 30_000);

it('a report to a machine that is offline waits sealed in the Cloud and arrives once', async () => {
  const { cloud, a, b, task, report } = await setup();
  cloud.goOffline(a.machine);
  const request = randomUUID();
  expect(await report(request)).toEqual({ ok: true, value: { waiting: true } });
  expect(await report(request)).toEqual({ ok: true, value: { waiting: true } });
  expect(a.inbox).toEqual([]);
  cloud.goOnline(a.machine);
  await vi.waitFor(() => expect(a.inbox).toHaveLength(1), soon);
  expect(a.inbox).toMatchObject([{ kind: 'report', to: 'lead', text: 'It is built' }]);
  expect(a.tasks.get(task)?.state).toBe('done');
  expect(b.inbox).toEqual([]);
  await vi.waitFor(
    async () => expect(await a.api.call('GET mail')).toEqual({ ok: true, value: [] }),
    soon,
  );
}, 40_000);

it("someone else's worker reports to its lead, also when that machine was offline", async () => {
  const { cloud, a, b, report } = await setup({ friend: true });
  cloud.goOffline(a.machine);
  expect(await report()).toEqual({ ok: true, value: { waiting: true } });
  cloud.goOnline(a.machine);
  await vi.waitFor(() => expect(a.inbox).toHaveLength(1), soon);
  expect(a.inbox).toMatchObject([{ kind: 'report', to: 'lead', text: 'It is built' }]);
  expect(b.inbox).toEqual([]);
}, 40_000);

it.each([false, true])(
  'settles a queued cancel after a final report, with another person: %s',
  async (friend) => {
    const { cloud, a, b, task, report } = await setup({ friend });
    cloud.goOffline(b.machine);
    expect(await a.calls.cancel(a.at('lead'), task, a.person)).toMatchObject({ ok: true });
    expect(await report()).toMatchObject({ ok: true });
    await vi.waitFor(() => {
      expect(a.inbox).toMatchObject([{ kind: 'report', to: 'lead', text: 'It is built' }]);
    }, soon);
    cloud.goOnline(b.machine);
    await vi.waitFor(async () => {
      expect(await b.api.call('GET mail')).toEqual({ ok: true, value: [] });
      expect(a.db.prepare('SELECT call FROM engine_sent').all()).toEqual([{ call: null }]);
    }, soon);
    expect(a.inbox).toHaveLength(1);
    expect(b.inbox).toEqual([]);
    expect(await a.calls.cancel(a.at('lead'), task, a.person)).toMatchObject({ ok: true });
    expect(await report()).toMatchObject({ ok: true });
    expect(await report(randomUUID(), 'Different second report')).toMatchObject({
      ok: false,
      error: 'conflict',
    });
    expect(a.inbox).toHaveLength(1);
  },
  40_000,
);

it('keeps a report on the worker machine after a guest starter leaves the network', async () => {
  const { owner, a, b, depart, report } = await setup({ friend: true });
  depart();
  const lead = { via: 'agent', person: owner.id, device: a.machine, session: 'lead' } as const;
  expect(b.access.decide(lead, 'task.cancel', { kind: 'machine', id: b.machine }).ok).toBe(true);
  expect(b.access.decide(lead, 'task.cancel', { kind: 'session', ...b.at('worker') }).ok).toBe(
    false,
  );
  await report();
  expect(a.inbox).toEqual([]);
  expect(b.inbox).toMatchObject([{ kind: 'report', to: null, text: 'It is built' }]);
});

it('does not deliver a queued report after the task grant is removed', async () => {
  const { cloud, a, b, report } = await setup({ friend: true });
  cloud.goOffline(a.machine);
  expect(await report()).toEqual({ ok: true, value: { waiting: true } });
  cloud.setGrants([]);
  cloud.goOnline(a.machine);
  await vi.waitFor(() => {
    expect(b.inbox).toMatchObject([
      { to: null, kind: 'report', text: 'It is built' },
      { to: 'worker', kind: 'undelivered', text: 'It is built' },
    ]);
  }, soon);
  expect(a.inbox).toEqual([]);
  expect(await report(randomUUID())).toMatchObject({ ok: false, error: 'no_access' });
}, 40_000);

it('does not apply a queued cancel after the original task grant is downgraded', async () => {
  const { cloud, a, b, task, share, report } = await setup({ friend: true });
  cloud.goOffline(b.machine);
  expect(await a.calls.cancel(a.at('lead'), task, a.person)).toMatchObject({ ok: true });
  share('control');
  cloud.goOnline(b.machine);
  await vi.waitFor(() => {
    expect(a.inbox).toMatchObject([{ to: 'lead', kind: 'uncancelled', text: task }]);
  }, soon);
  expect(a.tasks.get(task)?.state).toBe('cancelled');
  expect(b.tasks.get(task)?.state).toBe('active');
  expect(await report()).toMatchObject({ ok: false, error: 'no_access' });
  expect(a.inbox).toHaveLength(1);
}, 40_000);

it("someone else's worker hears that its lead ended, and its report goes to its own person", async () => {
  const { a, b, task, report } = await setup({ friend: true });
  a.sessions.delete('lead');
  a.tasks.ended(a.at('lead'));
  const request = randomUUID();
  for (let i = 0; i < 2; i++)
    expect(await report(request)).toEqual({
      ok: false,
      error: 'no_access',
      message: expect.stringContaining('cannot be told any more'),
    });
  expect(a.inbox).toEqual([]);
  expect(b.inbox).toMatchObject([{ kind: 'report', to: null, text: 'It is built' }]);
  expect(b.tasks.get(task)?.state).toBe('cancelled');
}, 40_000);

it('a report that waited for a lead that ended meanwhile comes back to its own person', async () => {
  const { cloud, a, b, report } = await setup({ friend: true });
  cloud.goOffline(a.machine);
  expect(await report()).toEqual({ ok: true, value: { waiting: true } });
  a.sessions.delete('lead');
  a.tasks.ended(a.at('lead'));
  cloud.goOnline(a.machine);
  await vi.waitFor(() => expect(b.inbox).toHaveLength(2), soon);
  expect(b.inbox).toMatchObject([
    { kind: 'report', to: null, text: 'It is built' },
    { kind: 'undelivered', to: 'worker', text: 'It is built' },
  ]);
  expect(a.inbox).toEqual([]);
}, 40_000);

it('a report waits while messages are off where its lead is', async () => {
  const { a, b, report } = await setup();
  a.messaging.on = false;
  expect(await report()).toEqual({ ok: true, value: { waiting: true } });
  // Long enough for the letter to be fetched, and refused.
  await new Promise((resolve) => setTimeout(resolve, 1000));
  expect(a.inbox).toEqual([]);
  a.messaging.on = true;
  a.collect();
  await vi.waitFor(() => expect(a.inbox).toHaveLength(1), soon);
  expect(b.inbox).toEqual([]);
}, 40_000);

it('a letter stays in the Cloud until its receiver has an access list', async () => {
  const { cloud, a, b, report, mailbox } = await setup();
  await a.close();
  cloud.goOffline(a.machine);
  expect(await report()).toEqual({ ok: true, value: { waiting: true } });
  let blocked: ReturnType<typeof a.access.blocked> = 'stale';
  const take = vi.fn(async () => 'delivered' as const);
  const box = mailbox(a, { blocked: () => blocked, take });
  await box.collect();
  blocked = 'remote_off';
  await box.collect();
  expect(take).not.toHaveBeenCalled();
  expect(await a.api.call('GET mail')).toMatchObject({ ok: true, value: [{ from: b.machine }] });
  blocked = null;
  await box.collect();
  expect(take).toHaveBeenCalledOnce();
  expect(await a.api.call('GET mail')).toEqual({ ok: true, value: [] });
}, 40_000);

it('a letter that cannot be stored stays, and the ones after it arrive', async () => {
  const { cloud, a, b, mailbox } = await setup();
  await a.close();
  cloud.goOffline(a.machine);
  for (const text of ['first', 'second'])
    await b.calls.message(b.at('worker'), a.at('lead'), text, randomUUID(), b.person);
  const warn = vi.fn();
  const taken: unknown[] = [];
  const box = mailbox(a, {
    warn,
    async take(_from, call) {
      if (JSON.stringify(call).includes('first')) throw Error('disk full');
      taken.push(call);
      return 'delivered';
    },
  });
  await box.collect();
  expect(taken).toMatchObject([{ body: { text: 'second' } }]);
  expect(warn).toHaveBeenCalled();
  const left = await a.api.call('GET mail');
  expect(left.ok && left.value).toHaveLength(1);
}, 40_000);

it.each(['disk_full', 'daily_limit'] as const)(
  'reports %s live and ends a queued attachment refusal without losing the sender text',
  async (reason) => {
    let free = reason === 'disk_full' ? 0n : 3n * 1024n ** 3n;
    const { cloud, a, b } = await setup({
      receiveAttachments: (db, owner) =>
        createAttachmentStore(db, Date.now, {
          available: async () => free,
          owner: reason === 'daily_limit' ? 'another owner' : owner,
          dailyLimit: 2,
        }),
    });
    const text = 'Keep this original letter';
    const files = [{ name: 'note.txt', bytes: Buffer.from('notes') }];
    const send = (id: string, input = files) =>
      a.calls.message(a.at('lead'), b.at('worker'), text, id, a.person, undefined, input);
    expect(await send(randomUUID())).toMatchObject({
      ok: false,
      error: reason,
      message: expect.stringContaining(
        reason === 'disk_full' ? 'out of disk space' : 'too many files',
      ),
    });

    cloud.goOffline(b.machine);
    const pending = randomUUID();
    expect(await send(pending)).toEqual({ ok: true, value: { waiting: true } });
    cloud.goOnline(b.machine);
    await vi.waitFor(async () => {
      await b.collect();
      await a.collect();
      expect(a.inbox).toMatchObject([
        { id: pending, kind: 'undelivered', text: expect.stringContaining(text) },
      ]);
      expect(await b.api.call('GET mail')).toEqual({ ok: true, value: [] });
    }, soon);
    await b.collect();
    await a.collect();
    expect(a.inbox).toHaveLength(1);
    expect(b.inbox).toEqual([]);

    free = 3n * 1024n ** 3n;
    const resend =
      reason === 'daily_limit' ? [{ name: 'small.txt', bytes: Buffer.from('ok') }] : files;
    expect(await send(randomUUID(), resend)).toMatchObject({ ok: true });
    await vi.waitFor(async () => {
      await b.collect();
      expect(b.inbox).toMatchObject([{ kind: 'message', text }]);
    }, soon);
  },
  45_000,
);

it.each(['live', 'letter'])(
  'a report of 200 KB arrives whole: %s',
  async (way) => {
    const { cloud, a, report } = await setup();
    if (way === 'letter') cloud.goOffline(a.machine);
    const text = 'x'.repeat(200 * 1024);
    expect(await report(randomUUID(), text)).toMatchObject({ ok: true });
    cloud.goOnline(a.machine);
    await vi.waitFor(() => expect(a.inbox).toHaveLength(1), soon);
    expect(a.inbox[0].text).toBe(text);
  },
  40_000,
);

it('the text of a letter goes once it was delivered', async () => {
  const { cloud, a, b, report } = await setup();
  const texts = () =>
    b.db.prepare('SELECT call FROM engine_sent WHERE call IS NOT NULL').all().length;
  cloud.goOffline(a.machine);
  const request = randomUUID();
  await report(request);
  expect(texts()).toBe(1);
  cloud.goOnline(a.machine);
  await vi.waitFor(() => expect(texts()).toBe(0), soon);
  expect(await report(request)).toEqual({ ok: true, value: {} });
  expect(a.inbox).toHaveLength(1);
  await vi.waitFor(
    async () => expect(await b.api.call('GET mail/returned')).toEqual({ ok: true, value: [] }),
    soon,
  );
}, 40_000);

it('the sender of a message hears when its receiver ended before it arrived', async () => {
  const { cloud, a, b } = await setup();
  cloud.goOffline(b.machine);
  const id = randomUUID();
  await a.calls.message(a.at('lead'), b.at('worker'), 'Use the new port', id, a.person);
  b.sessions.delete('worker');
  cloud.goOnline(b.machine);
  await vi.waitFor(() => expect(a.inbox).toHaveLength(1), soon);
  expect(a.inbox).toMatchObject([{ kind: 'undelivered', to: 'lead', text: 'Use the new port' }]);
  expect(b.inbox).toEqual([]);
}, 40_000);

it("a letter waits while its sender's clock is ahead", async () => {
  const { cloud, a, report, mailbox } = await setup();
  await a.close();
  cloud.goOffline(a.machine);
  await report();
  const take = vi.fn(async () => 'delivered' as const);
  const box = mailbox(a, { take });
  const behind = Date.now() - 180_000;
  const clock = vi.spyOn(Date, 'now').mockReturnValue(behind);
  try {
    await box.collect();
  } finally {
    clock.mockRestore();
  }
  expect(take).not.toHaveBeenCalled();
  await box.collect();
  expect(take).toHaveBeenCalledOnce();
}, 40_000);

it('a second copy counts as delivered, though the right to report ended with the first', async () => {
  const { a, b, task, report, mailbox } = await setup({ friend: true });
  const id = randomUUID();
  expect(await report(id)).toEqual({ ok: true, value: {} });
  const chain = [a.at('lead'), b.at('worker')];
  const body = { tool: 'submit_worker_report', to: chain[0], text: 'It is built' };
  const copy = { id, from: chain[1], task: { id: task, chain, state: 'active' }, body };
  await b.close();
  await mailbox(b, {}).post(id, copy, a.machine, Date.now() + 60_000);
  await vi.waitFor(
    async () =>
      expect(await b.api.call('GET mail/returned')).toMatchObject({
        value: [{ id, why: 'delivered' }],
      }),
    soon,
  );
  expect(a.inbox).toHaveLength(1);
}, 40_000);

it('a letter never starts an agent or runs a tool', async () => {
  const { a, b, mailbox } = await setup();
  await a.close();
  const box = mailbox(a, {});
  const { machine: to } = b;
  for (const body of [
    { tool: 'run', name: 'send_input', args: { session: 'worker', text: 'x' } },
    { tool: 'open_session', args: { path: '/work', agent: 'claude' } },
  ]) {
    const id = randomUUID();
    await box.post(id, { id, from: a.at('lead'), task: null, body }, to, Date.now() + 60_000);
  }
  await vi.waitFor(
    async () =>
      expect(await a.api.call('GET mail/returned')).toMatchObject({
        value: [{ why: 'refused' }, { why: 'refused' }],
      }),
    soon,
  );
  expect(b.run).not.toHaveBeenCalled();
  expect(b.start).toHaveBeenCalledOnce();
}, 40_000);

it('a letter that names an agent of its receiver as the sender is refused', async () => {
  const { a, b, mailbox } = await setup();
  await a.close();
  const id = randomUUID();
  const body = { tool: 'send_message', to: b.at('worker'), text: 'Forged order' };
  const forged = { id, from: b.at('lead'), task: null, body };
  await mailbox(a, {}).post(id, forged, b.machine, Date.now() + 60_000);
  await vi.waitFor(
    async () =>
      expect(await a.api.call('GET mail/returned')).toMatchObject({ value: [{ why: 'refused' }] }),
    soon,
  );
  expect(b.inbox).toEqual([]);
}, 40_000);

it('the same start asked for twice at once is answered twice', async () => {
  const { a, b } = await setup();
  const id = randomUUID();
  const open = () =>
    a.calls.open(a.at('lead'), b.machine, { path: '/work', agent: 'claude' }, id, 'none');
  const made = { ok: true, value: { session: 'worker', task: id } };
  expect(await Promise.all([open(), open()])).toEqual([made, made]);
}, 40_000);

it.each([false, true])(
  "a report reaches a lead whose start got no answer, someone else's machine: %s",
  async (friend) => {
    const { cloud, a, b } = await setup({ friend });
    const id = randomUUID();
    const open = () =>
      a.calls.open(a.at('lead'), b.machine, { path: '/work', agent: 'claude' }, id, 'none');
    b.start.mockImplementationOnce(async () => {
      b.sessions.add('second');
      cloud.goOffline(b.machine);
      return { ok: true, value: { session: 'second' } };
    });
    expect(await open()).toMatchObject({ error: 'timeout' });
    cloud.goOnline(b.machine);
    await vi.waitFor(async () => {
      const seen = await a.calls.run(a.at('lead'), b.machine, 'list_agents', {}, LIVE);
      expect(seen).toMatchObject({ ok: true });
    }, soon);
    const stranger = b.calls.message(b.at('second'), a.at('lead'), 'Hi', randomUUID(), b.person);
    if (friend) expect(await stranger).toMatchObject({ ok: false, error: 'no_access' });
    const text = 'It is built';
    expect(await b.calls.report(b.at('second'), id, text, randomUUID(), b.person)).toMatchObject({
      ok: true,
    });
    await vi.waitFor(
      () => expect(a.inbox).toContainEqual(expect.objectContaining({ kind: 'report', text })),
      soon,
    );
    expect(b.inbox).toEqual([]);
    b.start.mockResolvedValueOnce({ ok: true, value: { session: 'second' } });
    expect(await open()).toEqual({ ok: true, value: { session: 'second', task: id } });
    expect(a.inbox.filter((m) => m.kind === 'report')).toHaveLength(1);
  },
  40_000,
);

it.each(['stale', 'remote_off'] as const)(
  'a letter stays while its access is only %s',
  async (error) => {
    const { a, b, mailbox } = await setup();
    const decide = vi.spyOn(a.access, 'decide').mockReturnValue({ ok: false, error });
    const id = randomUUID();
    const body = { tool: 'send_message', to: a.at('lead'), text: 'Hi' };
    const call = { id, from: b.at('worker'), task: null, body };
    await mailbox(b, {}).post(id, call, a.machine, Date.now() + 60_000);
    await vi.waitFor(() => expect(decide).toHaveBeenCalled(), soon);
    // Long enough for an answer about it.
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(await a.api.call('GET mail')).toMatchObject({ value: [{ id }] });
    decide.mockRestore();
    a.collect();
    await vi.waitFor(() => expect(a.inbox).toMatchObject([{ text: 'Hi' }]), soon);
  },
  40_000,
);

it('letters that stay hide none behind them, and one that comes meanwhile is read too', async () => {
  const { a, b, mailbox } = await setup();
  await a.close();
  const sender = mailbox(b, {});
  const post = async (body: string) => {
    const id = randomUUID();
    const sent = await sender.post(id, body, a.machine, Date.now() + 60_000);
    expect(sent).toEqual({ ok: true });
    return id;
  };
  const big = 'x'.repeat(2 * 1024 * 1024);
  const [first] = [await post(big), await post(big), await post('small')];
  const taken: unknown[] = [];
  const asked: string[] = [];
  let gone = '';
  const call = ((route, ...input) => {
    asked.push(route);
    if (route === 'GET mail/after/:id' && gone) {
      gone = '';
      return Promise.resolve({ ok: false, error: 'not_found' });
    }
    return a.api.call(route, ...input);
  }) as typeof a.api.call;
  const box = mailbox(a, {
    cloud: { ...a.api, call },
    async take(_from, body) {
      if (body === big) {
        if (!taken.length) {
          taken.push('looked');
          await post('late');
        }
        return 'waits';
      }
      taken.push(body);
      return 'delivered';
    },
  });
  await box.collect();
  expect(taken).toEqual(['looked', 'small', 'late']);
  expect(
    asked.filter((route) => route.startsWith('GET mail') && !route.endsWith('returned')),
  ).toHaveLength(3);
  // The letter it would go on after is over. It begins again, once.
  await post('last');
  gone = first;
  await box.collect();
  expect(taken).toEqual(['looked', 'small', 'late', 'last']);
  const left = await a.api.call('GET mail');
  expect(left.ok && left.value[0].id).toBe(first);
}, 40_000);

it('mail that came back is over only when it was not sent again and its sender knows', async () => {
  const { a, b, mailbox } = await setup();
  await a.close();
  const id = randomUUID();
  const acknowledged = vi.fn();
  let why = 'key_changed';
  const call = ((route, ...input) => {
    if (route === 'GET mail/returned')
      return Promise.resolve({ ok: true, value: [{ id, to: a.machine, why }] });
    if (route === 'POST mail/ack') {
      acknowledged();
      return Promise.resolve({ ok: true, value: { removed: 1 } });
    }
    return b.api.call(route, ...input);
  }) as typeof b.api.call;
  const come = async (expiresAt: number, told: boolean) => {
    acknowledged.mockClear();
    const returned = () => ({ body: 'x', to: a.machine, expiresAt });
    const undelivered = vi.fn(async () => told);
    await mailbox(b, { cloud: { ...b.api, call }, returned, undelivered }).collect();
    return [undelivered.mock.calls.length, acknowledged.mock.calls.length];
  };
  const [valid, over] = [Date.now() + 60_000, Date.now() - 60_000];
  expect(await come(valid, true)).toEqual([0, 0]);
  expect(await a.api.call('GET mail')).toMatchObject({ value: [{ id }] });
  expect(await come(over, false)).toEqual([1, 0]);
  expect(await come(over, true)).toEqual([1, 1]);
  why = 'removed';
  expect(await come(valid, false)).toEqual([1, 0]);
  expect(await come(valid, true)).toEqual([1, 1]);
}, 40_000);

it('closes at once while the Cloud never answers', async () => {
  const { b } = await setup();
  vi.spyOn(globalThis, 'fetch').mockImplementation(
    (_url, init) =>
      new Promise((_, reject) => {
        const end = () => reject(new Error('aborted'));
        if (init?.signal?.aborted) end();
        else init?.signal?.addEventListener('abort', end);
      }),
  );
  onTestFinished(() => void vi.restoreAllMocks());
  b.collect();
  await vi.waitFor(() => expect(fetch).toHaveBeenCalled());
  const started = performance.now();
  await b.close();
  expect(performance.now() - started).toBeLessThan(2000);
}, 40_000);

const LIVE = new AbortController().signal;
/** Without a task: `setup` gives one to `worker`. */
const use = (
  e: Awaited<ReturnType<typeof setup>>,
  name: RoutedTool,
  args: object = {},
  signal = LIVE,
) => e.a.calls.run(e.a.at('lead'), e.b.machine, name, { session: 'other', ...args }, signal);
const outcome = async (answer: Promise<CallOutcome>) => {
  const got = await answer;
  return got.ok ? 'done' : got.error;
};

it.each([
  [
    'view',
    {
      read_screen: 'done',
      list_agents: 'done',
      send_input: 'no_access',
      close_session: 'no_access',
    },
  ],
  [
    'control',
    { read_screen: 'done', send_input: 'done', close_session: 'done', open_terminal: 'no_access' },
  ],
  ['control-start', { open_terminal: 'done', attach_folder: 'no_access' }],
] as const)(
  "with %s on someone's machine an agent may do that much",
  async (level, expected) => {
    const e = await setup({ friend: true });
    e.share(level);
    await vi.waitFor(async () => {
      for (const [name, answer] of Object.entries(expected))
        expect([name, await outcome(use(e, routedTool.parse(name)))]).toEqual([name, answer]);
    }, soon);
  },
  40_000,
);

it('with one session shared an agent sees that one only', async () => {
  const e = await setup({ friend: true });
  const { owner, worker, b, cloud } = e;
  const on = { kind: 'session', machine: b.machine, session: 'other' } as const;
  const { network } = worker;
  cloud.setGrants([{ network, by: worker.id, to: owner.id, on, level: 'view', agentsToo: true }]);
  await vi.waitFor(async () => {
    expect(await outcome(use(e, 'read_screen', { session: 'lead' }))).toBe('no_access');
    expect(await outcome(use(e, 'read_screen'))).toBe('done');
  }, soon);
}, 40_000);

it("a folder is never attached to a terminal that only the machine's owner may touch", async () => {
  const e = await setup();
  expect(await outcome(use(e, 'attach_folder'))).toBe('done');
  expect(await outcome(use(e, 'attach_folder', { session: 'setup' }))).toBe('no_access');
}, 40_000);

it("a tool at work ends when its caller's machine goes away", async () => {
  const e = await setup();
  const ended = vi.fn();
  e.b.run.mockImplementation(
    (_who, _tool, _args, signal) =>
      new Promise(() => signal.addEventListener('abort', ended, { once: true })),
  );
  void use(e, 'send_input', { text: 'x' });
  await vi.waitFor(() => expect(e.b.run).toHaveBeenCalled(), soon);
  e.cloud.goOffline(e.a.machine);
  await vi.waitFor(() => expect(ended).toHaveBeenCalled(), soon);
}, 40_000);

it('a call names the one session it was checked for', async () => {
  const e = await setup({ friend: true });
  e.b.run.mockClear();
  expect(await outcome(use(e, 'close_session', { sessions: ['lead'] }))).toBe('no_access');
  expect(await outcome(use(e, 'close_session', { children: true }))).toBe('no_access');
  expect(await outcome(use(e, 'close_session', { session: undefined }))).toBe('no_access');
  expect(e.b.run).not.toHaveBeenCalled();
}, 40_000);

it('a tool at work ends with the access to it', async () => {
  const e = await setup({ friend: true });
  const ended = vi.fn();
  e.b.run.mockImplementation(
    (_who, _tool, _args, signal) =>
      new Promise((resolve) => {
        signal.addEventListener('abort', () => {
          ended();
          resolve({ ok: true, value: {} });
        });
      }),
  );
  const answer = outcome(use(e, 'send_input', { text: 'x' }));
  await vi.waitFor(() => expect(e.b.run).toHaveBeenCalled(), soon);
  e.share('view');
  expect(await answer).toBe('no_access');
  expect(ended).toHaveBeenCalledOnce();
}, 40_000);

it('a tool at work ends when its caller cancels, and the other calls go on', async () => {
  const e = await setup();
  const ended = vi.fn();
  let finish = () => {};
  e.b.run.mockImplementation(
    (_who, tool, _args, signal) =>
      new Promise((resolve) => {
        const done = () => resolve({ ok: true, value: {} });
        if (tool === 'read_screen') finish = done;
        else
          signal.addEventListener('abort', () => {
            ended();
            done();
          });
      }),
  );
  const caller = new AbortController();
  const typing = outcome(use(e, 'send_input', { text: 'x' }, caller.signal));
  const other = outcome(use(e, 'read_screen'));
  await vi.waitFor(() => expect(e.b.run).toHaveBeenCalledTimes(2), soon);
  caller.abort();
  expect(await typing).toBe('timeout');
  await vi.waitFor(() => expect(ended).toHaveBeenCalledOnce(), soon);
  finish();
  expect(await other).toBe('done');
}, 40_000);

it('retries a manifest only when a part of its message arrived after it', async () => {
  const { a, b, mailbox } = await setup();
  await a.close();
  const sender = mailbox(b, {});
  const expires = Date.now() + 60_000;
  for (const text of ['unrelated', 'manifest', 'part'])
    expect(await sender.post(randomUUID(), text, a.machine, expires)).toEqual({ ok: true });
  let havePart = false;
  const read: unknown[] = [];
  const box = mailbox(a, {
    async take(_from, body) {
      read.push(body);
      if (body === 'unrelated') return 'waits';
      if (body === 'manifest')
        return havePart ? 'delivered' : { state: 'waitingForParts', message: 'matching' };
      havePart = true;
      return { state: 'partStored', message: 'matching' };
    },
  });
  await box.collect();
  expect(read).toEqual(['unrelated', 'manifest', 'part', 'manifest']);
  const remaining = await a.api.call('GET mail');
  expect(remaining.ok && remaining.value).toHaveLength(1);
});

it('does not start a second pass for an unrelated letter left waiting', async () => {
  const { a, b, mailbox } = await setup();
  await a.close();
  const sender = mailbox(b, {});
  const expires = Date.now() + 60_000;
  for (const text of ['waiting', 'unrelated'])
    expect(await sender.post(randomUUID(), text, a.machine, expires)).toEqual({ ok: true });
  const read: unknown[] = [];
  const box = mailbox(a, {
    async take(_from, body) {
      read.push(body);
      return body === 'waiting' ? 'waits' : 'delivered';
    },
  });
  await box.collect();
  expect(read).toEqual(['waiting', 'unrelated']);
});

const PRIVATE = 'private-marker-7d1';
const ran = 'A call to another machine ended';
const served = 'A call from another machine ended';

it('leaves a failed call’s id in both logs, without its arguments', async () => {
  const { cloud, a, b } = await setup();
  b.run.mockResolvedValue({ ok: false, error: 'invalid', message: PRIVATE });
  const signal = new AbortController().signal;
  const read = () =>
    a.calls.run(a.at('lead'), b.machine, 'read_screen', { session: 'worker', q: PRIVATE }, signal);
  a.records.length = b.records.length = 0;
  expect(await read()).toMatchObject({ ok: false, error: 'invalid' });
  const sent = a.records.find((r) => r.msg === ran);
  expect(sent).toMatchObject({ level: 'warn', data: { tool: 'read_screen', result: 'invalid' } });
  expect(sent?.traceId).toMatch(/^[0-9a-f]{32}$/);
  await vi.waitFor(() => expect(b.records.filter((r) => r.msg === served)).toHaveLength(1), soon);
  const got = b.records.find((r) => r.msg === served);
  expect(got).toMatchObject({
    level: 'warn',
    data: { callId: sent?.data?.callId, result: 'invalid' },
  });
  expect(got?.traceId).toMatch(/^[0-9a-f]{32}$/);
  expect(got?.traceId).not.toBe(sent?.traceId);
  expect(JSON.stringify([a.records, b.records])).not.toContain(PRIVATE);

  // A machine that stays away is written once, not once for every try.
  cloud.goOffline(b.machine);
  await vi.waitFor(async () => {
    expect(await read()).toMatchObject({ error: 'machine_offline' });
  }, soon);
  a.records.length = 0;
  await read();
  await read();
  expect(a.records.filter((r) => r.msg === ran && r.level !== 'debug')).toEqual([]);
}, 40_000);

it('leaves both ids of a remote terminal in both logs, and nothing typed', async () => {
  const { a, b, client } = await setup();
  const caller: Written[] = [];
  const write = (level: string) => (_scope: string, msg: string, data?: Written['data']) =>
    void caller.push({ level, msg, data });
  const events: string[] = [];
  const sink = {
    log: { info: write('info'), warn: write('warn'), debug: write('debug') },
    emit: () => {},
    owner: () => true,
    workbench: () => {},
    end: () => {},
    terminal: (_id: string, event: { t: string }) => void events.push(event.t),
    typing: () => {},
  };
  const session = createRemoteSession(b.machine, client, sink);
  const start = (sessionId: string) =>
    session.post({ type: 'term:start', sessionId, cols: 80, rows: 24 });
  const terminals = (records: Written[]) => records.filter((r) => r.data?.sessionId);
  b.records.length = 0;

  // This engine has no screen for it, so it refuses the terminal.
  start('gone');
  await vi.waitFor(() => {
    expect(terminals(caller)).toHaveLength(1);
    expect(terminals(b.records).at(-1)?.data?.result).toBe('session_ended');
  }, soon);
  const [refused] = terminals(caller);
  expect(refused).toMatchObject({
    level: 'warn',
    data: { sessionId: 'gone', result: 'session_ended' },
  });
  const connectionId = refused.data?.connectionId;
  expect(connectionId).toMatch(/^[0-9a-f-]{36}$/);
  for (const record of terminals(b.records))
    expect(record.data).toMatchObject({ sessionId: 'gone', connectionId });

  b.observe.mockResolvedValue({ firstPaint: '', size: { cols: 80, rows: 24 }, close() {} });
  b.records.length = caller.length = 0;
  start('worker');
  await vi.waitFor(() => expect(events).toContain('control'), soon);
  await vi.waitFor(() => expect(terminals(b.records)).toHaveLength(1), soon);
  const count = () => [caller.length, b.records.length];
  const before = count();
  session.post({ type: 'term:input', sessionId: 'worker', data: PRIVATE });
  session.post({ type: 'term:input', sessionId: 'worker', data: '\r' });
  await wait(500);
  expect(count()).toEqual(before);
  session.post({ type: 'term:dispose', sessionId: 'worker' });
  await vi.waitFor(() => expect(terminals(b.records)).toHaveLength(2), soon);
  expect(terminals(caller).map((r) => r.data?.result)).toEqual([undefined, 'done']);
  expect(terminals(b.records).map((r) => r.data?.result)).toEqual([undefined, 'done']);
  expect(JSON.stringify([caller, a.records, b.records])).not.toContain(PRIVATE);

  // A machine that stays away is written once, not once for every retry.
  const open = () => Promise.reject(new ChannelClosed('machine_offline'));
  const away = createRemoteSession(b.machine, { ...client, open }, sink);
  caller.length = events.length = 0;
  for (let tries = 1; tries <= 3; tries++) {
    away.post({ type: 'term:start', sessionId: 'away', cols: 80, rows: 24 });
    await vi.waitFor(() => expect(events).toHaveLength(tries), soon);
  }
  expect(caller.map((r) => r.level)).toEqual(['warn', 'debug', 'debug']);
}, 40_000);
