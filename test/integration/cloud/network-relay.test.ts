import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { relayTopics } from '@conduit/protocol/network/relay';
import { Aedes } from 'aedes';
import { connectAsync, type MqttClient } from 'mqtt';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { WebSocketServer } from 'ws';
import { captureCloudLog } from '../../helpers/cloud-log';
import { createFixture } from './network-fixture';

let f: Awaited<ReturnType<typeof createFixture>>;
const clients: MqttClient[] = [];
let broker: Aedes;
let heartbeat: (() => void) | undefined;
let summaries: (() => void)[];
beforeEach(async () => {
  const intervals = vi.spyOn(globalThis, 'setInterval');
  const listening = vi.spyOn(Aedes.prototype, 'listen');
  try {
    f = await createFixture();
    const instance = listening.mock.contexts[0];
    if (!(instance instanceof Aedes)) throw Error('Missing broker');
    broker = instance;
  } finally {
    heartbeat = intervals.mock.calls.find(([, ms]) => ms === 7500)?.[0] as (() => void) | undefined;
    summaries = intervals.mock.calls.flatMap(([run, ms]) =>
      ms === 300_000 || ms === 3_600_000 ? [run as () => void] : [],
    );
    intervals.mockRestore();
    listening.mockRestore();
  }
});
afterEach(async () => {
  await Promise.all(clients.splice(0).map((c) => c.endAsync(true)));
  await f.close();
});
async function connect(
  id: string,
  token: string,
  address = id,
  previous?: string,
  epoch = randomUUID(),
) {
  const record = await f.connection(id, epoch);
  const proof = await record();
  const c = await connectAsync(`${f.url.replace('http:', 'ws:')}/v2/relay`, {
    clientId: address,
    username: [proof, epoch, ...(previous ? [previous] : [])].join(':'),
    password: Buffer.from(token),
    clean: true,
    protocolVersion: 4,
    reconnectPeriod: 0,
    connectTimeout: 2000,
    wsOptions: { headers: { Host: 'cloud.test' } },
  });
  clients.push(c);
  await c.subscribeAsync(relayTopics.inbox(address), { qos: 1 });
  return { c, id, epoch, proof, record };
}
async function receive(client: MqttClient) {
  const payload = await new Promise<Buffer>((resolve) =>
    client.once('message', (_topic, data) => resolve(data)),
  );
  return JSON.parse(payload.toString());
}
const ciphertext = 'header..0123456789abcdef.ciphertext.0123456789abcdefghijkl';
it('puts its live connections, its refusals and the bytes it sent in the summaries', async () => {
  const { a } = f;
  using log = captureCloudLog();
  await connect(a.device, a.token);
  await expect(connect(a.machine, 'x'.repeat(43))).rejects.toThrow();
  for (const summary of summaries) summary();
  expect(log.of('health.summary')[0].attributes).toMatchObject({
    relayConnections: 1,
    relayRefused: 1,
  });
  // The least that MQTT sends: the answers to a connection and a subscription.
  expect(log.of('traffic.summary')[0].attributes?.relayBytes).toBeGreaterThanOrEqual(9);
});
it('refuses unknown paths, preserves the sender, rechecks grants and revokes a channel in under five seconds', async () => {
  const { a, b, invite, network } = f;
  await invite(b, 'Guest');
  const from = await connect(b.device, b.token),
    to = await connect(a.machine, a.computer.token);
  const own = await connect(a.device, a.token);
  const frame = { from: from.id, epoch: to.epoch, ciphertext };
  const send = (epoch: string) =>
    from.c.publishAsync(relayTopics.inbox(to.id), JSON.stringify({ ...frame, epoch }), { qos: 1 });
  const denied = receive(from.c);
  await send(to.epoch);
  expect(await denied).toMatchObject({ refused: 'no_access', to: to.id });
  expect((await b.call(`GET peers/${a.machine}`)).error).toBe('no_access');
  const grant = (
    await a.call('PUT grants', {
      network,
      on: { kind: 'machine', id: a.machine },
      to: b.id,
      level: 'view',
      agentsToo: false,
    })
  ).value;
  expect((await b.call(`GET peers/${a.machine}`)).value.epoch).toBe(to.epoch);
  const stale = receive(from.c);
  await send(randomUUID());
  expect((await stale).refused).toBe('stale');
  const forward = vi.spyOn(broker, 'authorizeForward');
  const delivered = receive(to.c);
  await send(to.epoch);
  expect(await delivered).toEqual(frame);
  const queued = forward.mock.calls.find(
    ([client, packet]) => client.id === to.id && packet.topic === relayTopics.inbox(to.id),
  );
  if (!queued) throw Error('Missing forwarded packet');
  expect(broker.authorizeForward(...queued)).toBeTruthy();
  expect(
    broker.authorizeForward(queued[0], {
      ...queued[1],
      payload: Buffer.from(JSON.stringify({ ...frame, epoch: randomUUID() })),
    }),
  ).toBeNull();
  const tabs = await Promise.all(
    [1, 2].map(() => connect(b.device, b.token, `${b.device}:${randomUUID()}`)),
  );
  for (const tab of tabs) {
    const received = receive(to.c);
    await tab.c.publishAsync(relayTopics.inbox(to.id), JSON.stringify(frame), { qos: 1 });
    expect(await received).toEqual({ ...frame, senderEpoch: tab.epoch });
  }
  const lost = tabs.map((tab) => receive(tab.c));
  const revoked = receive(from.c),
    start = performance.now();
  await a.call(`DELETE grants/${grant.id}`, {});
  expect((await revoked).refused).toBe('no_access');
  for (const loss of lost) expect((await loss).refused).toBe('no_access');
  expect(broker.authorizeForward(...queued)).toBeNull();
  expect(performance.now() - start).toBeLessThan(5000);
  expect(from.c.connected && own.c.connected).toBe(true);
  const closed = new Promise<void>((resolve) => to.c.once('close', () => resolve()));
  await a.call(`DELETE devices/${a.machine}`, {});
  await closed;
}, 15000);
it('renews admission on the live socket and refuses delivery after disconnect', async () => {
  const { a, admit, ctx } = f;
  const from = await connect(a.device, a.token),
    to = await connect(a.machine, a.computer.token);
  const token = admit(a.id, a.device);
  const records = async () => (await a.engine(`GET peers/${a.device}`)).value.connections;
  expect(await records()).toEqual([{ epoch: from.epoch, proof: from.proof }]);
  f.elapse(1000);
  const proof = await from.record();
  expect(proof).not.toBe(from.proof);
  await from.c.publishAsync(relayTopics.admission(a.device), JSON.stringify({ token, proof }), {
    qos: 1,
  });
  expect(await records()).toEqual([{ epoch: from.epoch, proof }]);
  ctx.db
    .prepare(
      'DELETE FROM sessions WHERE device=? AND rowid=(SELECT min(rowid) FROM sessions WHERE device=?)',
    )
    .run(a.device, a.device);
  f.tick();
  const delivered = receive(to.c);
  await from.c.publishAsync(
    relayTopics.inbox(to.id),
    JSON.stringify({ from: from.id, epoch: to.epoch, ciphertext }),
    { qos: 1 },
  );
  expect((await delivered).from).toBe(from.id);
  const refusal = receive(from.c);
  await to.c.endAsync(true);
  expect((await refusal).refused).toBe('machine_offline');
}, 12000);
it('pushes scoped directory changes and access revisions to live devices', async () => {
  const { a, b, invite, network } = f;
  await invite(b, 'Guest');
  const watcher = await connect(b.device, b.token);
  await watcher.c.subscribeAsync(relayTopics.notices(b.device), { qos: 1 });
  const before = (await b.call('GET directory')).value;
  const messages: unknown[] = [];
  watcher.c.on('message', (_topic, data) => messages.push(JSON.parse(data.toString())));
  await a.call('PUT grants', {
    network,
    to: b.id,
    on: { kind: 'machine', id: a.machine },
    level: 'view',
    agentsToo: false,
  });
  await vi.waitFor(
    () => {
      expect(messages).toContainEqual(expect.objectContaining({ t: 'access' }));
      expect(messages).toContainEqual(
        expect.objectContaining({
          t: 'directory',
          from: before.revision,
          changed: expect.objectContaining({
            machines: expect.arrayContaining([
              expect.objectContaining({ id: a.machine, access: 'view' }),
            ]),
          }),
        }),
      );
    },
    { timeout: 3000 },
  );
});
it('opens both directions for a granted engine and restricts engine peers to agentsToo', async () => {
  const { a, b, invite, network } = f;
  await invite(b, 'Member');
  const grant = (agentsToo: boolean) =>
    a.call('PUT grants', {
      network,
      on: { kind: 'machine', id: a.machine },
      to: b.id,
      level: 'view',
      agentsToo,
    });
  expect((await grant(false)).ok).toBe(true);
  expect((await b.call(`GET peers/${a.machine}`)).ok).toBe(true);
  expect((await a.engine(`GET peers/${b.device}`)).ok).toBe(true);
  expect((await a.call(`GET peers/${b.machine}`)).error).toBe('no_access');
  expect((await b.engine(`GET peers/${a.machine}`)).error).toBe('no_access');
  expect((await a.engine(`GET peers/${b.machine}`)).error).toBe('no_access');
  expect((await grant(true)).ok).toBe(true);
  expect((await a.engine(`GET peers/${b.machine}`)).ok).toBe(true);
  expect((await b.engine(`GET peers/${a.machine}`)).ok).toBe(true);
});

import { once } from 'node:events';
import WebSocket from 'ws';

it('bounds anonymous sockets by IPv6 prefix separately from signed-in sockets', async () => {
  const sockets: WebSocket[] = [];
  async function open(ip: string) {
    const s = new WebSocket(`${f.url.replace('http:', 'ws:')}/v2/relay`, {
      headers: { Host: 'cloud.test', 'X-Forwarded-For': ip },
    });
    sockets.push(s);
    await once(s, 'open');
  }
  try {
    const live = await connect(f.a.device, f.a.token);
    await Promise.all(Array.from({ length: 30 }, (_, i) => open(`2001:db8::${i}`)));
    await expect(open('2001:db8::abcd')).rejects.toThrow('401');
    await open('2001:db8:1::1');
    expect(live.c.connected).toBe(true);
  } finally {
    for (const socket of sockets) socket.terminate();
  }
});
it('refuses wildcard and foreign subscriptions', async () => {
  const client = await connect(f.a.device, f.a.token);
  for (const topic of ['#', relayTopics.inbox(f.b.device)])
    await expect(client.c.subscribeAsync(topic, { qos: 1 })).rejects.toThrow();
});
it.each(['sender', 'qos', 'renewal'] as const)(
  'disconnects on invalid %s',
  async (kind) => {
    const client = await connect(f.a.device, f.a.token);
    const closed = new Promise<void>((resolve) => client.c.once('close', () => resolve()));
    if (kind === 'renewal')
      client.c.publish(
        relayTopics.admission(client.id),
        JSON.stringify({ token: f.b.token, proof: client.proof }),
        {
          qos: 1,
        },
      );
    else
      client.c.publish(
        relayTopics.inbox(f.a.machine),
        JSON.stringify({
          from: kind === 'sender' ? f.b.device : client.id,
          epoch: randomUUID(),
          ciphertext,
        }),
        { qos: kind === 'qos' ? 0 : 1 },
      );
    await closed;
  },
  8000,
);
it('disconnects when an admission expires or a signed-out notification arrives', async () => {
  const { a, ctx } = f;
  const client = await connect(a.device, a.token);
  const first = new Promise<void>((resolve) => client.c.once('close', () => resolve()));
  ctx.notify(a.device, { t: 'signed-out' });
  await first;
  const second = await connect(a.device, a.token);
  const closed = new Promise<void>((resolve) => second.c.once('close', () => resolve()));
  ctx.db.prepare('DELETE FROM sessions WHERE device=?').run(a.device);
  f.tick();
  await closed;
}, 8000);
it('only notifies readers of affected machines and pushes offline presence', async () => {
  const { a, c } = f;
  const visible = await connect(a.device, a.token);
  const hidden = await connect(c.device, c.token);
  const events: unknown[][] = [[], []];
  for (const [i, s] of [visible, hidden].entries()) {
    await s.c.subscribeAsync(relayTopics.notices(s.id), { qos: 1 });
    s.c.on('message', (_, data) => events[i].push(JSON.parse(data.toString())));
  }
  await a.call('GET directory');
  await c.call('GET directory');
  const page = {
    report: randomUUID(),
    last: true,
    sessions: [],
    connections: [],
    machine: { name: 'live', form: 'lite', agents: [], remoteAccess: true, version: '1' },
  };
  await a.engine('POST heartbeat', page);
  await vi.waitFor(
    () =>
      expect(events[0]).toContainEqual(expect.objectContaining({ t: 'presence', online: true })),
    { timeout: 3000 },
  );
  f.advance(45001);
  await vi.waitFor(
    () =>
      expect(events[0]).toContainEqual(expect.objectContaining({ t: 'presence', online: false })),
    { timeout: 3000 },
  );
  expect(events[1]).toEqual([]);
});

// A read made after the 45 s and before the tick already says offline and becomes what the next
// change is compared with.
it('tells a reader its machine went offline even when the device read just before the tick', async () => {
  const { a } = f;
  const reader = await connect(a.device, a.token);
  const events: unknown[] = [];
  await reader.c.subscribeAsync(relayTopics.notices(reader.id), { qos: 1 });
  reader.c.on('message', (_, data) => events.push(JSON.parse(data.toString())));
  await a.call('GET directory');
  await a.engine('POST heartbeat', {
    report: randomUUID(),
    last: true,
    sessions: [],
    connections: [],
    machine: { name: 'live', form: 'lite', agents: [], remoteAccess: true, version: '1' },
  });
  await vi.waitFor(
    () => expect(events).toContainEqual(expect.objectContaining({ t: 'presence', online: true })),
    { timeout: 3000 },
  );
  f.elapse(45001);
  // Another reader on the same device: a second tab, or Desktop's main process.
  const read = await a.call('GET directory');
  expect(read.value.machines).toContainEqual(
    expect.objectContaining({ id: a.machine, online: false }),
  );
  f.advance(0);
  await vi.waitFor(
    () => expect(events).toContainEqual(expect.objectContaining({ t: 'presence', online: false })),
    { timeout: 3000 },
  );
});

it('tells a reader its machine went offline when the 45 s end while the device reads', async () => {
  const { a } = f;
  const reader = await connect(a.device, a.token);
  const events: unknown[] = [];
  await reader.c.subscribeAsync(relayTopics.notices(reader.id), { qos: 1 });
  reader.c.on('message', (_, data) => events.push(JSON.parse(data.toString())));
  await a.call('GET directory');
  const hears = (online: boolean) =>
    vi.waitFor(
      () => expect(events).toContainEqual(expect.objectContaining({ t: 'presence', online })),
      { timeout: 3000 },
    );
  const now = f.ctx.clock;
  // Time passes with every look at the clock, so each round ends the 45 s at another step of the read.
  for (let left = 1; left <= 8; left++) {
    events.length = 0;
    await a.engine('POST heartbeat', {
      report: randomUUID(),
      last: true,
      sessions: [],
      connections: [],
      machine: { name: 'live', form: 'lite', agents: [], remoteAccess: true, version: '1' },
    });
    await hears(true);
    f.elapse(45_000 - left);
    let passed = 0;
    f.ctx.clock = () => now() + passed++;
    await a.call('GET directory');
    f.ctx.clock = now;
    f.advance(left);
    await hears(false);
  }
}, 15_000);

import { createNetworkRelay, createPacer, createPendingSockets } from '../../../apps/cloud/relay';

it('gives back its upgrade listener and timers when closed', async () => {
  const server = createServer();
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  try {
    const relay = await createNetworkRelay(server, f.ctx, f.origin, () => false);
    expect(server.listenerCount('upgrade')).toBe(1);
    await relay.close();
    expect(server.listenerCount('upgrade')).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    vi.useRealTimers();
  }
});
it('paces for a full minute at eight outstanding publishes and recovers after idle', () => {
  const charge = createPacer();
  const mib = 1024 * 1024;
  expect(charge(8 * mib, 0)).toBe(0);
  // Each of eight slots is reused only after its preceding publish was acknowledged.
  for (let i = 0; i < 8; i++) expect(charge(mib, 0, i)).toBe(125 * (i + 1));
  for (let i = 1; i <= 480; i++) expect(charge(mib, i * 125, 7)).toBe(1000);
  expect(charge(mib, 65000)).toBe(0);
  expect(charge(mib, 65000, 16)).toBe(null);
});
it('caps 500 anonymous sockets and releases each reservation once', () => {
  const pool = createPendingSockets();
  const releases = Array.from({ length: 500 }, (_, i) => pool.reserve(String(i)));
  expect(pool.reserve('new')).toBeNull();
  releases[0]?.();
  releases[0]?.();
  expect(pool.reserve('new')).toBeTruthy();
  expect(pool.reserve('more')).toBeNull();
});
it('sends access reductions to engines even after reading a directory with no visible changes', async () => {
  const { a, b, network, invite } = f;
  await invite(b, 'Member');
  const share = (level: string) =>
    a.call('PUT grants', {
      network,
      on: { kind: 'machine', id: a.machine },
      to: b.id,
      level,
      agentsToo: false,
    });
  expect((await share('control')).ok).toBe(true);
  const { c } = await connect(a.machine, a.computer.token);
  await c.subscribeAsync(relayTopics.notices(a.machine), { qos: 1 });
  expect((await a.engine('GET directory')).ok).toBe(true);
  const events: string[] = [];
  c.on('message', (_, data) => events.push(JSON.parse(data.toString()).t));
  const grant = await share('view');
  await vi.waitFor(() => expect(events).toEqual(['access']));
  await a.call(`DELETE grants/${grant.value.id}`, {});
  await vi.waitFor(() => expect(events).toEqual(['access', 'access']));
});
it('paces real QoS 1 publishes after the first 8 MiB on the same socket', async () => {
  const { a } = f;
  const from = await connect(a.device, a.token);
  const to = await connect(a.machine, a.computer.token);
  const payload = JSON.stringify({
    from: from.id,
    epoch: to.epoch,
    ciphertext: ciphertext.replace('ciphertext', 'a'.repeat(900000)),
  });
  const send = () => from.c.publishAsync(relayTopics.inbox(to.id), payload, { qos: 1 });
  for (let i = 0; i < 10; i++) await send();
  const check = vi.spyOn(broker, 'authorizePublish');
  const timers = vi.spyOn(globalThis, 'setTimeout');
  try {
    const start = performance.now();
    await send();
    const delay = Math.ceil(((11 * Buffer.byteLength(payload)) / (8 * 1024 * 1024) - 1) * 1000);
    expect(timers.mock.calls.some(([, ms]) => ms === delay)).toBe(true);
    expect(performance.now() - start).toBeGreaterThanOrEqual(delay - 5);
  } finally {
    timers.mockRestore();
  }
  expect(from.c.connected).toBe(true);
  const [client, packet] = check.mock.calls[0];
  check.mockRestore();
  // Completed paced publishes return their slots even when most are still waiting.
  const pending = Array.from({ length: 15 }, () => vi.fn());
  for (const callback of pending)
    broker.authorizePublish(
      client,
      {
        ...packet,
        payload: Buffer.from(JSON.stringify({ from: from.id, epoch: to.epoch, ciphertext })),
      },
      callback,
    );
  for (const callback of pending) expect(callback).not.toHaveBeenCalled();
  await vi.waitFor(() => {
    for (const callback of pending) expect(callback).toHaveBeenCalledWith(null);
  });
  const done = vi.fn();
  broker.authorizePublish(client, packet, done);
  expect(done).not.toHaveBeenCalled();
  f.ctx.db.prepare('DELETE FROM sessions WHERE device=?').run(a.device);
  await vi.waitFor(() => expect(done).toHaveBeenCalledWith(expect.any(Error)), { timeout: 3000 });
}, 30000);
// A reader that finds a gap in a link's frames ends every channel on that link.
it('forwards a sender’s frames in the order they came while holding it to its rate', async () => {
  const { a } = f;
  const from = await connect(a.device, a.token);
  const to = await connect(a.machine, a.computer.token);
  const got: number[] = [];
  to.c.on('message', (_topic, data) => got.push(JSON.parse(data.toString()).ciphertext.length));
  const check = vi.spyOn(broker, 'authorizePublish');
  const sent: Promise<unknown>[] = [];
  const lengths: number[] = [];
  const send = (size: number) => {
    const sealed = ciphertext.replace('ciphertext', 'a'.repeat(size));
    lengths.push(sealed.length);
    const frame = JSON.stringify({ from: from.id, epoch: to.epoch, ciphertext: sealed });
    sent.push(from.c.publishAsync(relayTopics.inbox(to.id), frame, { qos: 1 }));
  };
  // Past the burst allowance, so the last ones are held back.
  for (let i = 0; i < 12; i++) send(900_000 + i);
  await vi.waitFor(() => expect(check).toHaveBeenCalledTimes(12), { interval: 5 });
  // By the relay's clock the sender's debt is paid, so it would hold this one not at all.
  f.elapse(10_000);
  send(10);
  await Promise.all(sent);
  await vi.waitFor(() => expect(got).toHaveLength(lengths.length));
  expect(got).toEqual(lengths);
});
it('refuses a QoS zero notice subscription', async () => {
  const { c, id } = await connect(f.a.device, f.a.token);
  await expect(c.subscribeAsync(relayTopics.notices(id), { qos: 0 })).rejects.toThrow();
});

it('keeps two and three tabs online for a minute and routes only to the intended tab', async () => {
  const { a, b, ctx } = f;
  const engine = await connect(a.machine, a.computer.token);
  const tabs = await Promise.all(
    [a, a, a, b, b].map((p) => connect(p.device, p.token, `${p.device}:${randomUUID()}`)),
  );
  const heard = tabs.map(({ c }) => {
    const frames: string[] = [];
    c.on('message', (_topic, bytes) => frames.push(bytes.toString()));
    return frames;
  });
  for (const { c, id } of tabs) await c.subscribeAsync(relayTopics.notices(id), { qos: 1 });
  const send = async (i: number) => {
    const { epoch, id } = tabs[i];
    const payload = JSON.stringify({ from: engine.id, epoch, ciphertext });
    await engine.c.publishAsync(relayTopics.inbox(id), payload, { qos: 1 });
    await vi.waitFor(() => expect(heard[i]).toContain(payload));
  };
  await send(1);
  expect(heard[0]).toHaveLength(0);
  expect(heard[2]).toHaveLength(0);
  ctx.notify(a.device, { t: 'access', revision: 123 });
  await vi.waitFor(() => {
    for (const inbox of heard.slice(0, 3))
      expect(inbox.some((frame) => frame.includes('"revision":123'))).toBe(true);
  });
  await new Promise((resolve) => setTimeout(resolve, 60000));
  expect(tabs.every((t) => t.c.connected)).toBe(true);
  await tabs[1].c.endAsync(true);
  await send(2);
  expect(tabs[0].c.connected).toBe(true);
  expect((await a.call('POST auth/sign-out', {})).ok).toBe(true);
  await vi.waitFor(() => expect(tabs.slice(0, 3).every((t) => !t.c.connected)).toBe(true));
  expect(tabs.slice(3).every((t) => t.c.connected)).toBe(true);
  expect((await b.call(`DELETE devices/${b.device}`)).ok).toBe(true);
  await vi.waitFor(() => expect(tabs.slice(3).every((t) => !t.c.connected)).toBe(true));
}, 90000);
it('allows ten client connections, replaces a waking tab and keeps engines single', async () => {
  const { a } = f;
  const ids = Array.from({ length: 10 }, () => `${a.device}:${randomUUID()}`);
  const all = await Promise.all(ids.map((id) => connect(a.device, a.token, id)));
  await expect(connect(a.device, a.token, `${a.device}:${randomUUID()}`)).rejects.toMatchObject({
    code: 2,
  });
  await expect(connect(a.device, a.token, ids[0], undefined, all[1].epoch)).rejects.toMatchObject({
    code: 2,
  });
  const next = await connect(a.device, a.token, ids[0], all[0].epoch);
  await vi.waitFor(() => expect(all[0].c.connected).toBe(false));
  await expect(connect(a.device, a.token, ids[0], all[0].epoch)).rejects.toMatchObject({ code: 2 });
  const recovered = await connect(
    a.device,
    a.token,
    ids[0],
    [all[0].epoch, next.epoch, randomUUID()].join(':'),
  );
  expect(all.slice(1).every((t) => t.c.connected) && recovered.c.connected).toBe(true);
  await expect(
    connect(a.machine, a.computer.token, `${a.machine}:${randomUUID()}`),
  ).rejects.toThrow();
}, 10000);

it('closes only the page that supplies its own relay stamp', async () => {
  const { a } = f;
  const engine = await connect(a.machine, a.computer.token);
  const page = () => connect(a.device, a.token, `${a.device}:${randomUUID()}`);
  const first = await page();
  const second = await page();
  const topic = relayTopics.inbox(engine.id);
  const frame = { from: a.device, epoch: engine.epoch, ciphertext };
  first.c.publish(topic, JSON.stringify({ ...frame, senderEpoch: second.epoch }), { qos: 1 });
  await vi.waitFor(() => expect(first.c.connected).toBe(false));
  const heard = receive(engine.c);
  await second.c.publishAsync(topic, JSON.stringify(frame), { qos: 1 });
  expect(await heard).toEqual({ ...frame, senderEpoch: second.epoch });
});

it('isolates a stalled receiver and frees the connection when its queue fills', async () => {
  const { a, b } = f;
  const upgrades = vi.spyOn(WebSocketServer.prototype, 'handleUpgrade');
  const slow = await connect(a.machine, a.computer.token);
  const server = upgrades.mock.contexts[0];
  upgrades.mockRestore();
  if (!(server instanceof WebSocketServer)) throw Error('Missing socket server');
  const socket = [...server.clients][0];
  // Hold the first transport write, including its completion callback.
  const held = vi.spyOn(socket, 'send').mockImplementation(() => {});
  try {
    const sender = await connect(a.device, a.token);
    const other = await connect(b.device, b.token);
    const reading = await connect(b.machine, b.computer.token);
    const frame = { from: other.id, epoch: reading.epoch, ciphertext };
    const check = async () => {
      const heard = receive(reading.c);
      await other.c.publishAsync(relayTopics.inbox(reading.id), JSON.stringify(frame), { qos: 1 });
      expect(await heard).toEqual(frame);
    };
    const payload = JSON.stringify({
      from: sender.id,
      epoch: slow.epoch,
      ciphertext: ciphertext.replace('ciphertext', 'a'.repeat(900000)),
    });
    for (let i = 0; i < 20; i++) {
      f.elapse(125);
      await sender.c.publishAsync(relayTopics.inbox(slow.id), payload, { qos: 1 });
      if (i === 6) await check();
    }
    await vi.waitFor(() => expect(slow.c.connected).toBe(false), { timeout: 2000 });
    expect(sender.c.connected).toBe(true);
    await check();
  } finally {
    held.mockRestore();
    socket.terminate();
  }
}, 15000);

async function guestOnEngine(b = f.b) {
  const { a, invite, network } = f;
  await invite(b, 'Guest');
  const granted = await a.call('PUT grants', {
    network,
    on: { kind: 'machine', id: a.machine },
    to: b.id,
    level: 'view',
    agentsToo: false,
  });
  expect(granted.ok).toBe(true);
}
const bulk = (from: string, epoch: string) =>
  JSON.stringify({
    from,
    epoch,
    ciphertext: ciphertext.replace('ciphertext', 'a'.repeat(900000)),
  });
it('drops a guest that floods a slow engine, not the engine', async () => {
  const { a, b } = f;
  await guestOnEngine();
  const upgrades = vi.spyOn(WebSocketServer.prototype, 'handleUpgrade');
  const engine = await connect(a.machine, a.computer.token);
  const server = upgrades.mock.contexts[0];
  upgrades.mockRestore();
  if (!(server instanceof WebSocketServer)) throw Error('Missing socket server');
  const socket = [...server.clients][0];
  // The engine reads, slowly: each write still completes, one every 400 ms.
  const send = socket.send.bind(socket);
  let line = Promise.resolve();
  let taken = 0;
  const slow = vi.spyOn(socket, 'send').mockImplementation(((chunk: Buffer, done: () => void) => {
    line = line
      .then(
        () => new Promise<void>((resolve) => setTimeout(resolve, chunk.length < 1000 ? 0 : 400)),
      )
      .then(() => {
        taken += chunk.length;
        send(chunk, done);
      });
  }) as typeof socket.send);
  try {
    const guests = await Promise.all(
      Array.from({ length: 3 }, () => connect(b.device, b.token, `${b.device}:${randomUUID()}`)),
    );
    for (let i = 0; i < 8; i++)
      for (const guest of guests) {
        if (!guest.c.connected) continue;
        f.elapse(125);
        guest.c.publish(relayTopics.inbox(engine.id), bulk(b.device, engine.epoch), { qos: 1 });
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
    await vi.waitFor(() => expect(guests.some((g) => !g.c.connected)).toBe(true));
    expect(engine.c.connected).toBe(true);
    expect(taken).toBeGreaterThan(0);
  } finally {
    slow.mockRestore();
    socket.terminate();
  }
}, 15000);

/** Connects `a`'s Engine and then stops its socket taking anything, so queued bytes only add up. */
async function stuckEngine() {
  const upgrades = vi.spyOn(WebSocketServer.prototype, 'handleUpgrade');
  const engine = await connect(f.a.machine, f.a.computer.token);
  const server = upgrades.mock.contexts[0];
  upgrades.mockRestore();
  if (!(server instanceof WebSocketServer)) throw Error('Missing socket server');
  const socket = [...server.clients][0];
  const held = vi.spyOn(socket, 'send').mockImplementation(() => {});
  return {
    ...engine,
    restore() {
      held.mockRestore();
      socket.terminate();
    },
  };
}
async function twoGuests() {
  await guestOnEngine(f.b);
  await guestOnEngine(f.c);
  const engine = await stuckEngine();
  async function tab(who: typeof f.b) {
    const guest = await connect(who.device, who.token, `${who.device}:${randomUUID()}`);
    async function push() {
      f.elapse(125);
      guest.c.publish(relayTopics.inbox(engine.id), bulk(who.device, engine.epoch), { qos: 1 });
      await new Promise((resolve) => setTimeout(resolve, 40));
    }
    return { ...guest, push };
  }
  return { engine, first: await tab(f.b), second: await tab(f.c) };
}

it('keeps the engine when one guest floods it after another', async () => {
  const { engine, first, second } = await twoGuests();
  try {
    for (const guest of [first, second])
      for (let i = 0; i < 20 && guest.c.connected; i++) await guest.push();
    await vi.waitFor(() => expect([first.c.connected, second.c.connected]).toEqual([false, false]));
    expect(engine.c.connected).toBe(true);
  } finally {
    engine.restore();
  }
}, 15000);

it('closes the guest with the most queued, not the one whose frame passed the bound', async () => {
  const { engine, first: flooder, second: honest } = await twoGuests();
  try {
    for (let i = 0; i < 13; i++) await flooder.push();
    expect(flooder.c.connected).toBe(true);
    await honest.push();
    await vi.waitFor(() => expect(flooder.c.connected).toBe(false));
    await honest.push();
    expect([honest.c.connected, engine.c.connected]).toEqual([true, true]);
  } finally {
    engine.restore();
  }
}, 15000);

it('lets a guest send any amount to an engine that keeps up', async () => {
  const { a, b } = f;
  await guestOnEngine();
  const engine = await connect(a.machine, a.computer.token);
  const guest = await connect(b.device, b.token);
  for (let i = 0; i < 20; i++) {
    f.elapse(125);
    const heard = receive(engine.c);
    await guest.c.publishAsync(relayTopics.inbox(engine.id), bulk(b.device, engine.epoch), {
      qos: 1,
    });
    await heard;
  }
  expect(guest.c.connected).toBe(true);
}, 15000);

it('counts partial uploads as life and closes a silent socket on the next unanswered ping', async () => {
  const upgrades = vi.spyOn(WebSocketServer.prototype, 'handleUpgrade');
  const ws = new WebSocket(`${f.url.replace('http:', 'ws:')}/v2/relay`, {
    autoPong: false,
    headers: { Host: 'cloud.test' },
  });
  try {
    await once(ws, 'open');
    if (!heartbeat) throw Error('Expected a heartbeat every 7.5 seconds');
    const ping = once(ws, 'ping');
    heartbeat();
    await ping;
    const socket = upgrades.mock.calls[0][0].socket;
    const data = once(socket, 'data');
    ws.send(Buffer.alloc(128), { fin: false });
    await data;
    const next = Promise.race([
      once(ws, 'ping').then(() => true),
      once(ws, 'close').then(() => false),
    ]);
    heartbeat();
    expect(await next).toBe(true);
    const closed = once(ws, 'close');
    heartbeat();
    await closed;
  } finally {
    upgrades.mockRestore();
    ws.terminate();
  }
});

it('releases completed sends as a reading receiver takes more than 16 MiB', async () => {
  const { a } = f;
  const from = await connect(a.device, a.token);
  const to = await connect(a.machine, a.computer.token);
  const body = 'a'.repeat(900000);
  let bytes = 0;
  for (let index = 0; index < 20; index++) {
    f.elapse(125);
    const frame = {
      from: from.id,
      epoch: to.epoch,
      ciphertext: ciphertext.replace('ciphertext', body + index),
    };
    const payload = JSON.stringify(frame);
    const delivery = new Promise<Buffer | undefined>((resolve) => {
      const close = () => resolve(undefined);
      to.c.once('close', close);
      to.c.once('message', (_topic, bytes) => {
        to.c.off('close', close);
        resolve(bytes);
      });
    });
    await from.c.publishAsync(relayTopics.inbox(to.id), payload, { qos: 1 });
    const received = await delivery;
    if (!received) throw Error('Receiver disconnected');
    expect(received.toString() === payload).toBe(true);
    bytes += received.length;
  }
  expect(bytes).toBeGreaterThan(16 * 1024 * 1024);
  expect(to.c.connected).toBe(true);
});

it('keeps a slow reader alive while writes complete even when a pong waits behind them', async () => {
  const handle = vi.spyOn(broker, 'handle');
  const ws = new WebSocket(`${f.url.replace('http:', 'ws:')}/v2/relay`, {
    autoPong: false,
    headers: { Host: 'cloud.test' },
  });
  try {
    await once(ws, 'open');
    if (!heartbeat) throw Error('No heartbeat');
    const [stream] = handle.mock.calls[0];
    const ping = once(ws, 'ping');
    heartbeat();
    await ping;
    const received = once(ws, 'message');
    stream.write(Buffer.alloc(65536));
    await received;
    const next = Promise.race([
      once(ws, 'ping').then(() => true),
      once(ws, 'close').then(() => false),
    ]);
    heartbeat();
    expect(await next).toBe(true);
    const closed = once(ws, 'close');
    heartbeat();
    await closed;
  } finally {
    handle.mockRestore();
    ws.terminate();
  }
});

it('requires a signed record with the connection admission', async () => {
  const { a } = f;
  await expect(
    connectAsync(`${f.url.replace('http:', 'ws:')}/v2/relay`, {
      clientId: a.device,
      username: randomUUID(),
      password: Buffer.from(a.token),
      clean: true,
      protocolVersion: 4,
      reconnectPeriod: 0,
      connectTimeout: 2000,
      wsOptions: { headers: { Host: 'cloud.test' } },
    }),
  ).rejects.toMatchObject({ code: 5 });
});
