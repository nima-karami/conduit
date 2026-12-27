import { MqttClient } from 'mqtt';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  channelNumber,
  closed,
  listen,
  online,
  opening,
  rawDevice,
  settle,
  until,
} from '../../test-support/network/peer-tests';
import {
  createTestCloud,
  type TestCloud,
  type TestDevice,
  type TestPerson,
} from '../../test-support/network/test-cloud';
import { connectNetworkPeer } from './connect-peer';
import type { NetworkEvent } from './directory';

let cloud: TestCloud;
let ana: TestPerson;
let laptop: TestDevice;
let engine: TestDevice;
beforeEach(async () => {
  cloud = await createTestCloud();
  await people();
});
async function people() {
  ana = cloud.person('Ana');
  laptop = await cloud.device(ana.id, 'client');
  engine = await cloud.device(ana.id, 'engine');
}
afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  await cloud.close();
});
async function pair() {
  const client = cloud.connect(laptop);
  const host = cloud.connect(engine);
  const accepted = listen(host);
  await online(client, host);
  return { client, host, accepted };
}
const lookups = () => cloud.requests.filter((route) => route === 'GET peers/:id').length;

describe('a connection', () => {
  it('carries messages both ways and says whose device is calling', async () => {
    const { client, accepted } = await pair();
    const out = await client.open(engine.id, 'terminal', 'abc');
    const back: string[] = [];
    out.onMessage((body) => {
      back.push(body);
    });
    await out.send('hello');
    expect(accepted[0].got).toEqual(['hello']);
    expect(accepted[0].from).toMatchObject({ sub: laptop.id, person: ana.id, kind: 'client' });
    expect(accepted[0].channel).toMatchObject({ kind: 'terminal', name: 'abc' });
    await accepted[0].channel.send('hi');
    expect(back).toEqual(['hi']);
  });

  it('one epoch request serves 1,000 frames', async () => {
    const { client, accepted } = await pair();
    const out = await client.open(engine.id, 'terminal', 'abc');
    await Promise.all(Array.from({ length: 1000 }, (_, i) => out.send(String(i))));
    expect(accepted[0].got).toHaveLength(1000);
    expect(accepted[0].got[999]).toBe('999');
    // One by each side.
    expect(lookups()).toBe(2);
    // It counts requests, so a busy computer may take as long as it needs.
  }, 120_000);

  it('eight full frames in flight keep the link', async () => {
    const client = cloud.connect(laptop);
    const host = cloud.connect(engine);
    let finish = () => {};
    const slow = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const accepted = listen(host, () => slow);
    await online(client, host);
    const states: string[] = [];
    client.onState(() => states.push(client.state()));
    host.onState(() => states.push(host.state()));
    const full = 'x'.repeat(255 * 1024);
    const channels = await Promise.all(
      ['a', 'b', 'c', 'd'].map((name) => client.open(engine.id, 'terminal', name)),
    );
    const sent = Promise.all(
      channels.flatMap((out) => Array.from({ length: 12 }, () => out.send(full))),
    );
    await until(() => accepted.length === 4 && accepted.every((entry) => entry.got.length === 1));
    await settle(300);
    // The listener still works on the first message, so nothing was dropped and nothing piled up.
    expect(accepted.map((entry) => entry.got.length)).toEqual([1, 1, 1, 1]);
    finish();
    await sent;
    expect(accepted.map((entry) => entry.got.length)).toEqual([12, 12, 12, 12]);
    expect(states).toEqual([]);
  });

  it('a long message of emoji arrives whole', async () => {
    const { client, accepted } = await pair();
    const out = await client.open(engine.id, 'terminal', 'abc');
    // With two characters in front, a cut by position falls inside an emoji.
    const texts = ['', 'a', 'aa'].map((start) => start + '😀'.repeat(200_000));
    await Promise.all(texts.map((text) => out.send(text)));
    expect(accepted[0].got.map((text, i) => text === texts[i])).toEqual([true, true, true]);
  });

  // The speed itself depends on the machine: tools/verification/network-peer-probe.mjs measures it.
  it('20 MB crosses whole, with little work for each megabyte', async () => {
    const { client, accepted } = await pair();
    const out = await client.open(engine.id, 'terminal', 'abc');
    const megabyte = 'terminal output 0123456789 \u001b[0m\r\n'
      .repeat(30_000)
      .slice(0, 1024 * 1024);
    await out.send('first');
    const sign = vi.spyOn(crypto.subtle, 'sign');
    const before = { ...cloud.relayed };
    await Promise.all(Array.from({ length: 20 }, () => out.send(megabyte)));
    const signatures = sign.mock.calls.length;
    sign.mockRestore();
    expect(accepted[0].got.slice(1).map((body) => body === megabyte)).toEqual(Array(20).fill(true));
    const frames = cloud.relayed.frames - before.frames;
    // Five parts, their acknowledgements and now and then a report, each signed once.
    expect(frames / 20).toBeLessThanOrEqual(12);
    expect(signatures).toBe(frames);
    // 1.53: base64 once, and the escapes in this text. A second round of base64 would make it 2.04.
    const megabytes = (cloud.relayed.bytes - before.bytes) / 1024 / 1024;
    expect(megabytes / 20).toBeLessThan(1.7);
  }, 120_000);
});

describe('losing the connection', () => {
  it('ends channels, sends nothing again, and works once it is back', async () => {
    const client = cloud.connect(laptop);
    const host = cloud.connect(engine);
    const accepted = listen(host, () => new Promise(() => {}));
    await online(client, host);
    const out = await client.open(engine.id, 'terminal', 'abc');
    const typed = expect(out.send('rm -r build\r')).rejects.toMatchObject({
      code: 'machine_offline',
    });
    const queued = expect(out.send('second\r')).rejects.toMatchObject({ code: 'machine_offline' });
    await until(() => accepted[0]?.got.length === 1);
    cloud.goOffline(laptop.id);
    await typed;
    await queued;
    await until(() => client.state() === 'offline');
    cloud.goOnline(laptop.id);
    await online(client);
    const again = await client.open(engine.id, 'terminal', 'abc');
    void again.send('new').catch(() => {});
    await until(() => accepted.length === 2 && accepted[1].got.length === 1);
    expect(accepted.map((entry) => entry.got)).toEqual([['rm -r build\r'], ['new']]);
  });

  it('a machine that comes back is reached again after one stale refusal', async () => {
    const { client, host, accepted } = await pair();
    const out = await client.open(engine.id, 'terminal', 'abc');
    await out.send('one');
    const ending = closed(out);
    cloud.goOffline(engine.id);
    expect(await ending).toBe('machine_offline');
    await expect(client.open(engine.id, 'terminal', 'abc')).rejects.toMatchObject({
      code: 'machine_offline',
    });
    cloud.goOnline(engine.id);
    await until(() => host.state() !== 'online');
    await online(host);
    const again = await client.open(engine.id, 'terminal', 'abc');
    await again.send('two');
    expect(accepted[1].got).toEqual(['two']);
    expect(client.state()).toBe('online');
  });

  it('a lookup that fails for a moment delays the first message and loses nothing', async () => {
    const { client, accepted } = await pair();
    const opening = client.open(engine.id, 'terminal', 'abc');
    const out = await opening;
    cloud.fail('GET peers/:id', 'cloud_unreachable');
    const sent = out.send('hello');
    await settle(200);
    expect(accepted).toHaveLength(0);
    cloud.fail('GET peers/:id', null);
    await sent;
    expect(accepted[0].got).toEqual(['hello']);
  });

  it('closing leaves no connection and ends what was open', async () => {
    const { client, accepted } = await pair();
    const out = await client.open(engine.id, 'terminal', 'abc');
    await out.send('hello');
    const ending = closed(out);
    const there = closed(accepted[0].channel);
    await client.close();
    expect(await ending).toBe('machine_offline');
    expect(await there).toBe('machine_offline');
    expect(client.state()).toBe('offline');
    await expect(client.open(engine.id, 'terminal', 'abc')).rejects.toMatchObject({
      code: 'cloud_unreachable',
    });
  });
});

describe('access', () => {
  it('can’t reach a stranger’s machine, online or not, or one that doesn’t exist', async () => {
    const client = cloud.connect(laptop);
    const ben = cloud.person('Ben');
    const theirs = await cloud.device(ben.id, 'engine');
    await online(client);
    const refused = { code: 'no_access' };
    await expect(client.open(theirs.id, 'terminal', 'abc')).rejects.toMatchObject(refused);
    await online(cloud.connect(theirs));
    await expect(client.open(theirs.id, 'terminal', 'abc')).rejects.toMatchObject(refused);
    await expect(client.open(crypto.randomUUID(), 'terminal', 'abc')).rejects.toMatchObject(
      refused,
    );
    await expect(client.open(laptop.id, 'terminal', 'abc')).rejects.toMatchObject({
      code: 'invalid',
    });
  });

  it('removing a grant ends the channel on both ends', async () => {
    const ben = cloud.person('Ben');
    const phone = await cloud.device(ben.id, 'client');
    cloud.addMember(ana.network, ben.id);
    const on = { kind: 'session', machine: engine.id, session: 'abc' } as const;
    const share = { network: ana.network, to: ben.id, on, agentsToo: false, by: ana.id };
    cloud.setGrants([{ ...share, level: 'view' }]);
    const client = cloud.connect(phone);
    const host = cloud.connect(engine);
    const accepted = listen(host);
    await online(client, host);
    const out = await client.open(engine.id, 'terminal', 'abc');
    await out.send('hello');
    const ends = [closed(out), closed(accepted[0].channel)];
    cloud.setGrants([]);
    expect(await Promise.all(ends)).toEqual(['machine_offline', 'machine_offline']);
    await expect(client.open(engine.id, 'terminal', 'abc')).rejects.toMatchObject({
      code: 'no_access',
    });
    cloud.setGrants([{ ...share, level: 'control' }]);
    const again = await client.open(engine.id, 'terminal', 'abc');
    await again.send('back');
    expect(accepted[1].got).toEqual(['back']);
  });

  it('an engine stops hearing a device its snapshot revokes, before the Cloud acts', async () => {
    const revoked = new Set<string>();
    const client = cloud.connect(laptop);
    const host = cloud.connect(engine, { revoked: (device) => revoked.has(device) });
    const accepted = listen(host);
    await online(client, host);
    const out = await client.open(engine.id, 'terminal', 'abc');
    await out.send('hello');
    const there = closed(accepted[0].channel);
    revoked.add(laptop.id);
    void out.send('more').catch(() => {});
    expect(await there).toBe('machine_offline');
    expect(accepted[0].got).toEqual(['hello']);
    await expect(host.open(laptop.id, 'terminal', 'abc')).rejects.toMatchObject({
      code: 'no_access',
    });
  });

  it('gets the Cloud’s notices', async () => {
    const { client } = await pair();
    const events: unknown[] = [];
    client.onEvent((event) => events.push(event));
    cloud.notify(laptop.id, { t: 'requests', count: 3 });
    await until(() => events.length === 1);
    expect(events).toEqual([{ t: 'requests', count: 3 }]);
  });

  // Stands for a released machine hearing an event added after it shipped, such as `load-wanted`.
  it('drops a notice of a type it doesn’t know and stays connected', async () => {
    const { client } = await pair();
    const events: unknown[] = [];
    client.onEvent((event) => events.push(event));
    cloud.notify(laptop.id, { t: 'added-later' } as unknown as NetworkEvent);
    cloud.notify(laptop.id, { t: 'requests', count: 3 });
    await until(() => events.length === 1);
    expect(events).toEqual([{ t: 'requests', count: 3 }]);
    expect(client.state()).toBe('online');
  });
});

describe('a device that cheats', () => {
  it('a certificate for another person, another device, another issuer or a revoked device is refused', async () => {
    const host = cloud.connect(engine);
    const accepted = listen(host);
    await online(host);
    const raw = await rawDevice(cloud, laptop, engine);
    const epoch = await raw.epoch();
    const ben = cloud.person('Ben');
    const tablet = await cloud.device(ana.id, 'client');
    const forged = [
      await cloud.forgeCertificate(laptop.id, { person: ben.id }),
      await cloud.certificate(tablet.id),
      await cloud.forgeCertificate(laptop.id, { iss: 'https://other.test' }),
      await cloud.forgeCertificate(laptop.id, { iat: 1, exp: 2 }),
    ];
    for (const [n, certificate] of forged.entries())
      await raw.send(opening(channelNumber(laptop, engine, n)), epoch, { certificate });
    await settle(200);
    expect(accepted).toHaveLength(0);
    await raw.send(opening(channelNumber(laptop, engine, 9)), epoch, {
      certificate: await cloud.certificate(laptop.id),
    });
    await until(() => accepted.length === 1);
    expect(accepted[0].channel.name).toBe(`s${channelNumber(laptop, engine, 9)}`);
    await raw.close();

    cloud.revoke(tablet.id);
    await expect(rawDevice(cloud, tablet, engine)).rejects.toThrow('no_access');
    await expect(host.open(tablet.id, 'terminal', 'abc')).rejects.toMatchObject({
      code: 'no_access',
    });
  });

  it('a replayed frame is refused after a reconnect', async () => {
    const host = cloud.connect(engine);
    const accepted = listen(host);
    await online(host);
    const raw = await rawDevice(cloud, laptop, engine);
    const epoch = await raw.epoch();
    const certificate = await cloud.certificate(laptop.id);
    const ch = channelNumber(laptop, engine, 0);
    const first = await raw.send(opening(ch), epoch, { certificate });
    const typed = await raw.send({ t: 'data', ch, seq: 1, more: false, body: 'yes\r' }, epoch);
    await until(() => accepted[0]?.got.length === 1);
    // Heard twice, the second would arrive out of order and close the channel.
    await raw.deliver(typed, epoch);
    await settle(100);
    let ended = false;
    accepted[0].channel.onClose(() => {
      ended = true;
    });
    expect(ended).toBe(false);
    await raw.close();
    await until(() => ended);

    const again = await rawDevice(cloud, laptop, engine);
    await again.deliver(first, epoch);
    await again.deliver(typed, epoch);
    await settle(100);
    expect(accepted).toHaveLength(1);

    cloud.goOffline(engine.id);
    cloud.goOnline(engine.id);
    await until(() => host.state() !== 'online');
    await online(host);
    const next = await again.epoch();
    expect(next).not.toBe(epoch);
    await again.deliver(first, next);
    await again.deliver(typed, next);
    await settle(100);
    expect(accepted).toHaveLength(1);
    await again.send(opening(ch), next, { certificate });
    await until(() => accepted.length === 2);
    await again.close();
  });
});

it('stops at once when its signal is already aborted', async () => {
  const peer = connectNetworkPeer({
    origin: cloud.origin,
    keys: laptop.keys,
    certificate: () => cloud.certificate(laptop.id),
    cloudKeys: async () => cloud.cloudKeys,
    signal: AbortSignal.abort(),
  });
  await peer.close();
  expect(peer.state()).toBe('offline');
  expect(cloud.requests).toEqual([]);
});
it('announces final refusal when a revoked device starts with a cached certificate', async () => {
  const certificate = await cloud.certificate(laptop.id);
  cloud.revoke(laptop.id);
  const peer = connectNetworkPeer({
    origin: cloud.origin,
    keys: laptop.keys,
    certificate: async () => certificate,
    cloudKeys: async () => cloud.cloudKeys,
  });
  const event = vi.fn();
  peer.onEvent(event);
  try {
    await vi.waitFor(() => expect(event).toHaveBeenCalledWith({ t: 'signed-out' }));
    await expect(peer.open(engine.id, 'rpc', 'workbench')).rejects.toMatchObject({
      code: 'no_access',
    });
  } finally {
    await peer.close();
  }
});

it('isolates simultaneous tabs of a client on the broker, including the same terminal', async () => {
  const host = cloud.connect(engine);
  const incoming = listen(host);
  const tabs = [cloud.connect(laptop), cloud.connect(laptop), cloud.connect(laptop)];
  await online(host, ...tabs);
  const replies: string[][] = [[], [], []];
  const channels = await Promise.all(
    tabs.map(async (tab, i) => {
      const c = await tab.open(engine.id, 'terminal', 'abc');
      c.onMessage((m) => {
        replies[i].push(m);
      });
      await c.send(String(i));
      return c;
    }),
  );
  expect(incoming).toHaveLength(3);
  for (const { channel, got } of incoming) await channel.send(`reply ${got[0]}`);
  expect(replies).toEqual([['reply 0'], ['reply 1'], ['reply 2']]);
  await tabs[1].close();
  await channels[0].send('still here');
  await channels[2].send('me too');
  expect(incoming.flatMap((c) => c.got)).toEqual(expect.arrayContaining(['still here', 'me too']));
}, 15000);

it('stops a refused page and lets existing pages reconnect when a laptop wakes', async () => {
  const tabs = Array.from({ length: 10 }, () => cloud.connect(laptop));
  await online(...tabs);
  const onConnectionLimit = vi.fn();
  const id = crypto.randomUUID();
  const connections = vi.spyOn(MqttClient.prototype, 'connect');
  let wake = () => {};
  const extra = cloud.connect(laptop, {
    onConnectionLimit,
    connectionId: id,
    onNetworkChange(fn) {
      wake = fn;
      return () => {};
    },
  });
  await until(() => onConnectionLimit.mock.calls.length > 0);
  await tabs[0].close();
  const beforeWake = connections.mock.calls.length;
  wake();
  await settle();
  expect(extra.state()).toBe('offline');
  expect(connections).toHaveBeenCalledTimes(beforeWake);
  cloud.goOffline(laptop.id);
  await until(() => tabs.every((t) => t.state() !== 'online'));
  cloud.goOnline(laptop.id);
  await online(...tabs.slice(1));
  expect(extra.state()).toBe('offline');
  expect(onConnectionLimit).toHaveBeenCalledTimes(1);
  const retry = onConnectionLimit.mock.calls[0][0];
  const before = connections.mock.calls.length;
  retry();
  retry();
  await online(extra);
  expect(connections.mock.calls.length).toBe(before + 1);
  const fresh = connections.mock.contexts[before];
  if (!(fresh instanceof MqttClient)) throw Error('Missing retry');
  expect(fresh.options.clientId).not.toBe(`${laptop.id}:${id}`);
  expect(fresh.options.username?.split(':')).toHaveLength(2);
  // The refused wake must not consume the new page's first chance to check its connection.
  const ping = vi.spyOn(fresh, 'sendPing');
  wake();
  expect(ping).toHaveBeenCalledOnce();
}, 20000);

it('reconnects when the relay accepted a page but its reply was lost', async () => {
  const sockets: MqttClient[] = [];
  const connect = MqttClient.prototype.connect;
  vi.spyOn(MqttClient.prototype, 'connect').mockImplementation(function (this: MqttClient) {
    sockets.push(this);
    connect.call(this);
    if (sockets.length === 2) this.stream.pause();
    return this;
  });
  const limit = vi.fn();
  const page = cloud.connect(laptop, { onConnectionLimit: limit });
  await online(page);
  sockets[0].stream.destroy();
  await until(() => sockets.length === 2 && sockets[1].stream.readableLength > 0);
  // The page gives up while the relay still sees a live socket.
  const lost = sockets[1];
  vi.spyOn(lost, 'endAsync').mockResolvedValueOnce(undefined);
  try {
    lost.emit('close');
    await until(() => page.state() === 'online' || limit.mock.calls.length > 0);
    expect(limit).not.toHaveBeenCalled();
    expect(sockets[2].options.username?.split(':').slice(2)).toEqual([
      sockets[0].options.username?.split(':')[1],
      lost.options.username?.split(':')[1],
    ]);
  } finally {
    await lost.endAsync(true);
  }
}, 20000);

it('requires the live key proof and refuses a proof from a previous connection', async () => {
  const { client, host } = await pair();
  const fetcher = globalThis.fetch;
  let previous: string | undefined;
  let substitute = false;
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, options) => {
    const response = await fetcher(input, options);
    if (!String(input).endsWith(`/v2/peers/${engine.id}`)) return response;
    const result = await response.json();
    const live = result.value.connections[0];
    if (!previous) previous = live.proof;
    else if (substitute) live.proof = previous;
    return Response.json(result);
  });
  await (await client.open(engine.id, 'terminal', 'one')).send('before');
  cloud.goOffline(engine.id);
  await until(() => host.state() !== 'online');
  cloud.goOnline(engine.id);
  await online(host);
  substitute = true;
  await expect(client.open(engine.id, 'terminal', 'two')).rejects.toMatchObject({
    code: 'no_access',
  });
  substitute = false;
  await (await client.open(engine.id, 'terminal', 'three')).send('after');
});
