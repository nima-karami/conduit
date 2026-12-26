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
import * as backoff from '../reconnect';
import type { ChannelFrame } from './channel';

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

const data = (ch: number, seq: number, body: string, more = false): ChannelFrame => ({
  t: 'data',
  ch,
  seq,
  more,
  body,
});
const refusedAs = (code: string) => expect.objectContaining({ code });

/** Changes or delays the Cloud's answers about one device. */
function onLookup(device: string, change: (answer: Response) => Promise<Response>) {
  const real = globalThis.fetch;
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const answer = await real(input, init);
    return String(input).endsWith(`/v2/peers/${device}`) ? change(answer) : answer;
  });
}
/** Errors thrown to nobody, which would fail the test run. */
async function uncaught(work: () => Promise<void>) {
  const usual = process.listeners('uncaughtException');
  const seen: string[] = [];
  process.removeAllListeners('uncaughtException');
  process.on('uncaughtException', (error) => seen.push(error.message));
  try {
    await work();
    await settle(20);
  } finally {
    process.removeAllListeners('uncaughtException');
    for (const listener of usual) process.on('uncaughtException', listener);
  }
  return seen;
}

describe('limits for each sender', () => {
  async function rawBesideFriend(sibling = false) {
    const { client, host, accepted } = await pair();
    const tablet = sibling ? laptop : await cloud.device(ana.id, 'client');
    const raw = await rawDevice(cloud, tablet, engine, sibling ? crypto.randomUUID() : undefined);
    const epoch = await raw.epoch();
    const certificate = await cloud.certificate(tablet.id);
    const ch = (n: number) => channelNumber(tablet, engine, n);
    const friend = await client.open(engine.id, 'terminal', 'friend');
    await friend.send('before');
    return { client, host, accepted, raw, epoch, certificate, ch, friend };
  }

  it('measures clock difference per connection and discards a held frame', async () => {
    const { accepted, raw, epoch, certificate, ch, friend } = await rawBesideFriend(true);
    const timing = (delay: number) => {
      const issuedAt = Date.now() - 90000 - delay;
      return { issuedAt, expiresAt: issuedAt + 30000 };
    };
    await raw.send(opening(ch(0)), epoch, { certificate, ...timing(0) });
    await until(() => accepted.length === 2);
    await raw.send(data(ch(0), 1, 'prompt'), epoch, timing(0));
    await raw.send(data(ch(0), 2, 'held'), epoch, timing(18000));
    await raw.send(opening(ch(1)), epoch, timing(0));
    await until(() => accepted.length === 3);
    expect(accepted[1].got).toEqual(['prompt']);
    await friend.send('still here');
    await raw.close();
  });
  it('closes an oversized partial events message without waiting for the last part', async () => {
    const { accepted, raw, epoch, certificate, ch, friend } = await rawBesideFriend();
    await raw.send(
      { t: 'open', ch: ch(0), protocol: 1, kind: 'events', name: crypto.randomUUID() },
      epoch,
      { certificate },
    );
    await until(() => accepted.length === 2);
    const ended = closed(accepted[1].channel);
    await raw.send(data(ch(0), 1, 'a'.repeat(65536), true), epoch);
    await raw.send(data(ch(0), 2, 'b', true), epoch);
    expect(await ended).toBe('limit');
    expect(accepted[1].got).toEqual([]);
    await friend.send('after');
    await raw.close();
  });

  it('a device that ignores the window is refused, and others go on', async () => {
    const { host, accepted, raw, epoch, certificate, ch, friend } = await rawBesideFriend();
    host.accept((_from, channel) => {
      // Never handled, so never acknowledged.
      channel.onMessage(() => new Promise(() => {}));
      accepted.push({ from: _from, channel, got: [] });
    });
    await raw.send(opening(ch(0)), epoch, { certificate });
    for (let seq = 1; seq <= 8; seq++) await raw.send(data(ch(0), seq, 'x'), epoch);
    await until(() => accepted.length === 2);
    await settle(100);
    const ending = closed(accepted[1].channel);
    await raw.send(data(ch(0), 9, 'x'), epoch);
    expect(await ending).toBe('limit');
    await raw.send(opening(ch(1)), epoch);
    await friend.send('after');
    expect(accepted[0].got).toEqual(['before', 'after']);
    await settle(100);
    expect(accepted).toHaveLength(2);
    await raw.close();
  });

  it('drops a frame whose relay stamp differs from its sealed sender', async () => {
    const host = cloud.connect(engine);
    const accepted = listen(host);
    await online(host);
    const first = await rawDevice(cloud, laptop, engine, crypto.randomUUID());
    const second = await rawDevice(cloud, laptop, engine, crypto.randomUUID());
    const epoch = await first.epoch(),
      certificate = await cloud.certificate(laptop.id);
    const ch = channelNumber(laptop, engine, 0);
    await first.send(opening(ch), epoch, { certificate, senderEpoch: second.senderEpoch });
    await first.send(opening(ch + 2), epoch, { certificate });
    await until(() => accepted.length > 0);
    expect(accepted.map((a) => a.channel.name)).toEqual([`s${ch + 2}`]);
    await Promise.all([first.close(), second.close()]);
  });
  it('a page gone at lookup time does not slow the next page', async () => {
    const host = cloud.connect(engine);
    const accepted = listen(host);
    await online(host);
    const first = await rawDevice(cloud, laptop, engine, crypto.randomUUID());
    const epoch = await first.epoch(),
      certificate = await cloud.certificate(laptop.id);
    let missing = true;
    let lookups = 0;
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    onLookup(laptop.id, async (answer) => {
      lookups++;
      if (!missing) return answer;
      missing = false;
      await held;
      const result = await answer.json();
      return Response.json({
        ...result,
        value: { ...result.value, epoch: null, connections: [] },
      });
    });
    const delay = vi.spyOn(backoff, 'reconnectDelay');
    const open = opening(channelNumber(laptop, engine, 0));
    await first.send(open, epoch, { certificate });
    await until(() => !missing);
    await first.send(open, epoch, { certificate });
    await first.send(open, epoch, { certificate });
    await first.close();
    // The notice arrives on the same socket, after the queued frames.
    const marker = vi.fn();
    host.onEvent(marker);
    cloud.notify(engine.id, { t: 'mail' });
    await until(() => marker.mock.calls.length > 0);
    release();
    const second = await rawDevice(cloud, laptop, engine, crypto.randomUUID());
    await second.send(open, epoch, { certificate });
    await until(() => accepted.length === 1);
    expect(delay).not.toHaveBeenCalled();
    expect(lookups).toBe(2);
    await second.close();
  });
  it('a tab with 16 MB waiting is refused and its sibling keeps its channels', async () => {
    const { host, accepted, raw, epoch, certificate, ch, friend } = await rawBesideFriend(true);
    // Its connection can't be looked up yet, so all it sends has to wait.
    cloud.fail('GET peers/:id', 'cloud_unreachable');
    await raw.send(opening(ch(0)), epoch, { certificate });
    const part = 'x'.repeat(250_000);
    for (let seq = 1; seq <= 55; seq++) await raw.send(data(ch(0), seq, part, true), epoch);
    await friend.send('after');
    expect(accepted[0].got).toEqual(['before', 'after']);
    expect(host.state()).toBe('online');
    cloud.fail('GET peers/:id', null);
    // What it sends is judged again once everything that waited is gone, which takes as long as the lookup.
    for (let n = 1; accepted.length === 1 && n <= 100; n++) {
      await raw.send(opening(ch(n)), epoch);
      await settle(100);
    }
    expect(accepted).toHaveLength(2);
    // Not the first channel: that one was dropped with all that waited.
    expect(accepted[1].channel.name).not.toBe(`s${ch(0)}`);
    await raw.close();
  });

  it('an honest device with twelve busy channels waits at its own side and loses nothing', async () => {
    const windowBytes = 2 * 1024 * 1024;
    const client = cloud.connect(laptop, { sendWindowBytes: windowBytes });
    const host = cloud.connect(engine);
    const accepted = listen(host);
    await online(client, host);
    const names = Array.from({ length: 12 }, (_, i) => `s${i}`);
    const channels = await Promise.all(
      names.map((name) => client.open(engine.id, 'terminal', name)),
    );
    cloud.fail('GET peers/:id', 'cloud_unreachable');
    // 36 messages expand to over 2.5 MiB on the wire, crossing the window once.
    const messages = ['a', 'b', 'c'].map((letter) => letter.repeat(56 * 1024));
    const sent = Promise.all(channels.flatMap((out) => messages.map((body) => out.send(body))));
    await until(() => cloud.relayed.bytes >= windowBytes);
    await settle(300);
    const pausedAt = cloud.relayed.bytes;
    cloud.fail('GET peers/:id', null);
    await sent;
    // Allow the last frame to cross the window, plus frame headers.
    expect(pausedAt).toBeLessThan(windowBytes + 160 * 1024);
    expect(cloud.relayed.bytes).toBeGreaterThan(2.5 * 1024 * 1024);
    expect(accepted).toHaveLength(names.length);
    for (const entry of accepted) expect(entry.got).toEqual(messages);
    expect([client.state(), host.state()]).toEqual(['online', 'online']);
  });

  it('made-up connections cost one lookup each, slower each time, and lock nobody out', async () => {
    const { client, accepted, raw, epoch, certificate, ch } = await rawBesideFriend();
    const before = lookups();
    const same = crypto.randomUUID();
    for (let sequence = 1; sequence <= 30; sequence++)
      await raw.send(opening(ch(0)), epoch, { certificate, sequence, senderEpoch: same });
    await settle(300);
    expect(lookups() - before).toBe(1);
    for (let i = 0; i < 100; i++)
      await raw.send(opening(ch(0)), epoch, { certificate, senderEpoch: crypto.randomUUID() });
    await settle(1200);
    expect(lookups() - before).toBeLessThan(5);
    await (await client.open(engine.id, 'terminal', 'second')).send('still heard');
    expect(accepted.map((entry) => entry.channel.name)).toEqual(['friend', 'second']);
    await raw.close();
  });

  it('gives the relay at most eight frames at once', async () => {
    const { client } = await pair();
    const channels = await Promise.all(
      ['a', 'b', 'c'].map((name) => client.open(engine.id, 'terminal', name)),
    );
    await Promise.all(channels.map((out) => out.send('hello')));
    const relay = cloud.stallRelay(laptop.id);
    const sends = channels.flatMap((out) => Array.from({ length: 6 }, () => out.send('x')));
    await until(() => relay.waiting() >= 8);
    await settle(100);
    expect(relay.waiting()).toBe(8);
    relay.end();
    await Promise.all(sends);
  });
});

describe('a link that loses something', () => {
  it('ends its channels on both ends, and works again', async () => {
    const { client, host, accepted } = await pair();
    const [one, two] = await Promise.all(
      ['one', 'two'].map((name) => client.open(engine.id, 'terminal', name)),
    );
    await Promise.all([one.send('hello'), two.send('hello')]);
    const ends = [closed(one), closed(two), ...accepted.map((entry) => closed(entry.channel))];
    cloud.loseFrames(1);
    const lost = expect(one.send('lost')).rejects.toMatchObject({ code: 'machine_offline' });
    void two.send('after').catch(() => {});
    await lost;
    expect(await Promise.all(ends)).toEqual(Array(4).fill('machine_offline'));
    await (await client.open(engine.id, 'terminal', 'three')).send('hello');
    expect(accepted[2].got).toEqual(['hello']);
    expect([client.state(), host.state()]).toEqual(['online', 'online']);
  });

  it('a lost answer is noticed too', async () => {
    const { client, accepted } = await pair();
    const out = await client.open(engine.id, 'terminal', 'abc');
    out.onMessage(() => {});
    await out.send('hello');
    cloud.loseFrames(1);
    const there = closed(accepted[0].channel);
    void accepted[0].channel.send('lost').catch(() => {});
    void accepted[0].channel.send('after').catch(() => {});
    expect(await closed(out)).toBe('machine_offline');
    expect(await there).toBe('machine_offline');
  });

  it('channels dropped on one side alone end on the other as soon as it hears more', async () => {
    const revoked = new Set<string>();
    const client = cloud.connect(laptop, { revoked: (device) => revoked.has(device) });
    const host = cloud.connect(engine);
    const accepted = listen(host);
    await online(client, host);
    const out = await client.open(engine.id, 'terminal', 'old');
    await out.send('hello');
    const there = closed(accepted[0].channel);
    revoked.add(engine.id);
    await expect(out.send('no')).rejects.toMatchObject({ code: 'machine_offline' });
    revoked.clear();
    await (await client.open(engine.id, 'terminal', 'new')).send('hello');
    expect(await there).toBe('machine_offline');
  });

  it('a frame that can’t be sealed ends the channels instead of leaving a hole', async () => {
    const { client } = await pair();
    const out = await client.open(engine.id, 'terminal', 'abc');
    await out.send('hello');
    const sign = vi.spyOn(crypto.subtle, 'sign').mockRejectedValueOnce(new Error('No key'));
    await expect(out.send('lost')).rejects.toMatchObject({ code: 'machine_offline' });
    sign.mockRestore();
    await (await client.open(engine.id, 'terminal', 'again')).send('hello');
  });

  it('frames still waiting when a refusal comes are never sent', async () => {
    const { client } = await pair();
    const channels = await Promise.all(
      ['a', 'b', 'c'].map((name) => client.open(engine.id, 'terminal', name)),
    );
    await Promise.all(channels.map((out) => out.send('hello')));
    const relay = cloud.stallRelay(laptop.id);
    const sends = channels.flatMap((out) =>
      Array.from({ length: 6 }, () => out.send('typed').catch((error) => error.code)),
    );
    await until(() => relay.waiting() === 8);
    cloud.goOffline(engine.id);
    expect(await Promise.all(sends)).toEqual(Array(18).fill('machine_offline'));
    const before = { ...cloud.relayed };
    relay.end();
    await settle(300);
    // The eight had been judged before the machine went; nothing came after them.
    expect(cloud.relayed).toEqual(before);
  });

  it('a refusal for an older connection changes nothing', async () => {
    const { client } = await pair();
    const out = await client.open(engine.id, 'terminal', 'abc');
    await out.send('hello');
    cloud.refuseTo(laptop.id, { refused: 'stale', to: engine.id, epoch: crypto.randomUUID() });
    await settle(100);
    await out.send('still here');
  });
});

describe('the Cloud’s answers', () => {
  it('waits for the Cloud’s keys when they can’t be had for a moment', async () => {
    let failing = false;
    let asked = 0;
    const client = cloud.connect(laptop);
    const host = cloud.connect(engine, {
      cloudKeys: async () => {
        if (failing && ++asked === 1) throw new Error('offline');
        return cloud.cloudKeys;
      },
    });
    const accepted = listen(host);
    await online(client, host);
    failing = true;
    await (await client.open(engine.id, 'terminal', 'abc')).send('hello');
    expect(asked).toBeGreaterThan(1);
    expect(accepted[0].got).toEqual(['hello']);
  });

  it('refuses a device that comes back as someone else’s', async () => {
    const { client, host } = await pair();
    await (await client.open(engine.id, 'terminal', 'abc')).send('hello');
    cloud.goOffline(engine.id);
    cloud.goOnline(engine.id);
    await until(() => host.state() !== 'online');
    await online(host);
    const certificate = await cloud.forgeCertificate(engine.id, { person: crypto.randomUUID() });
    onLookup(engine.id, async (answer) => {
      const { value } = await answer.json();
      return Response.json({ ok: true, value: { ...value, certificate } });
    });
    await expect(client.open(engine.id, 'terminal', 'abc')).rejects.toMatchObject({
      code: 'no_access',
    });
  });

  it('doesn’t judge a new connection by an answer from before it', async () => {
    const host = cloud.connect(engine);
    const accepted = listen(host);
    await online(host);
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let first = true;
    onLookup(laptop.id, async (answer) => {
      if (first) {
        first = false;
        await held;
      }
      return answer;
    });
    const early = host.open(laptop.id, 'terminal', 'abc').catch((error) => error);
    await until(() => !first);
    const client = cloud.connect(laptop);
    await online(client);
    const sent = (await client.open(engine.id, 'terminal', 'abc')).send('hello');
    await settle(100);
    release();
    expect(await early).toEqual(refusedAs('machine_offline'));
    await sent;
    expect(accepted[0].got).toEqual(['hello']);
  });

  it('revoking a device in the Cloud ends a live channel on both ends', async () => {
    const { client, accepted } = await pair();
    const out = await client.open(engine.id, 'terminal', 'abc');
    await out.send('hello');
    const ends = [closed(out), closed(accepted[0].channel)];
    cloud.revoke(laptop.id);
    expect(await Promise.all(ends)).toEqual(['machine_offline', 'machine_offline']);
  });
});

describe('what arrives before the first revoked list', () => {
  /** An engine without its list yet, and a client whose first message waits there. */
  async function early() {
    const known = Promise.withResolvers<void>();
    let revoked: string[] | null = null;
    let ahead = 0;
    const client = cloud.connect(laptop);
    const host = cloud.connect(engine, {
      revoked: (device) => revoked?.includes(device) ?? true,
      revokedKnown: known.promise,
      frameClock: () => Date.now() + ahead,
    });
    const accepted = listen(host);
    await online(client, host);
    const out = await client.open(engine.id, 'terminal', 'abc');
    void out.send('hello').catch(() => {});
    await settle(200);
    expect(accepted).toHaveLength(0);
    return {
      accepted,
      from: () => accepted.map((a) => a.from.sub),
      list(devices: string[] = [], after = 0) {
        ahead = after;
        revoked = devices;
        known.resolve();
      },
    };
  }
  it('waits for it', async () => {
    const { accepted, list } = await early();
    list();
    await until(() => accepted[0]?.got.length > 0);
    expect(accepted[0].got).toEqual(['hello']);
  });
  it('is dropped once it is too old to act on', async () => {
    const { accepted, list } = await early();
    list([], 10_000);
    await settle(200);
    expect(accepted).toHaveLength(0);
  });
  it('is refused from a device on the list and from one with a forged certificate', async () => {
    const { from, list } = await early();
    const phone = await cloud.device(ana.id, 'client');
    const tablet = await cloud.device(ana.id, 'client');
    const [good, bad] = await Promise.all(
      [phone, tablet].map((device) => rawDevice(cloud, device, engine)),
    );
    const epoch = await good.epoch();
    const ben = cloud.person('Ben');
    await bad.send(opening(channelNumber(tablet, engine, 0)), epoch, {
      certificate: await cloud.forgeCertificate(tablet.id, { person: ben.id }),
    });
    await good.send(opening(channelNumber(phone, engine, 0)), epoch, {
      certificate: await cloud.certificate(phone.id),
    });
    await settle(200);
    list([laptop.id]);
    await until(() => from().includes(phone.id));
    await settle(200);
    expect(from()).toEqual([phone.id]);
    await Promise.all([good.close(), bad.close()]);
  });
  it('is dropped from a device that sends more than may wait, and only from that one', async () => {
    const { from, list } = await early();
    const phone = await cloud.device(ana.id, 'client');
    const flood = await rawDevice(cloud, phone, engine);
    const epoch = await flood.epoch();
    const whole = await flood.send(opening(channelNumber(phone, engine, 0)), epoch, {
      certificate: await cloud.certificate(phone.id),
    });
    const parts = whole.split('.');
    parts[3] = 'A'.repeat(200_000);
    for (let sent = 0; sent <= 16 * 1024 * 1024; sent += parts[3].length)
      await flood.deliver(parts.join('.'), epoch);
    await settle(200);
    list();
    await until(() => from().includes(laptop.id));
    await settle(200);
    expect(from()).toEqual([laptop.id]);
    await flood.close();
  });
});

describe('a device its snapshot revokes', () => {
  it('gets nothing more, on a channel that is open or a new one', async () => {
    const revoked = new Set<string>();
    const client = cloud.connect(laptop);
    const host = cloud.connect(engine, { revoked: (device) => revoked.has(device) });
    const accepted = listen(host);
    await online(client, host);
    const out = await client.open(engine.id, 'terminal', 'abc');
    const got: string[] = [];
    out.onMessage((body) => {
      got.push(body);
    });
    await out.send('hello');
    revoked.add(laptop.id);
    // Asked before anything arrives from that device, while its link still looks current.
    await expect(host.open(laptop.id, 'terminal', 'abc')).rejects.toMatchObject({
      code: 'no_access',
    });
    await expect(accepted[0].channel.send('secret')).rejects.toMatchObject({
      code: 'machine_offline',
    });
    await settle(100);
    expect(got).toEqual([]);
  });
});

describe('the code around it', () => {
  it('a listener that throws stops neither the connection nor the other listeners', async () => {
    const client = cloud.connect(laptop);
    const seen: string[] = [];
    const errors = await uncaught(async () => {
      client.onState(() => {
        throw new Error(`mistake on ${client.state()}`);
      });
      client.onState(() => seen.push(client.state()));
      client.onEvent(() => {
        throw new Error('mistake on event');
      });
      await online(client);
      cloud.notify(laptop.id, { t: 'requests', count: 1 });
      cloud.goOffline(laptop.id);
      await until(() => client.state() === 'offline');
      cloud.goOnline(laptop.id);
      await online(client);
      await client.close();
    });
    expect(seen.slice(0, 3)).toEqual(['online', 'offline', 'connecting']);
    expect(errors).toContain('mistake on online');
    expect(errors).toContain('mistake on offline');
  });

  it('a listener that fails to take a channel closes it', async () => {
    const { client, host } = await pair();
    host.accept(() => {
      throw new Error('mistake');
    });
    expect(await closed(await client.open(engine.id, 'terminal', 'abc'))).toBe('invalid');
  });

  it('closes although a certificate or the Cloud’s keys never come', async () => {
    const never = () => new Promise<never>(() => {});
    for (const missing of [{ certificate: never }, { cloudKeys: never }]) {
      const client = cloud.connect(laptop, missing);
      await settle(50);
      const done = client.close().then(() => 'closed');
      expect(await Promise.race([done, settle(3000).then(() => 'hangs')])).toBe('closed');
    }
  });
});
