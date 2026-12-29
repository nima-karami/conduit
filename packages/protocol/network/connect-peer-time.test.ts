import { once } from 'node:events';
import { connect, createServer, type Socket } from 'node:net';
import type { Channel } from '@conduit/protocol/network/channel';
import { MqttClient } from 'mqtt';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  closed,
  fakeClock,
  listen,
  moving,
  online,
  pass,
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

let cloud: TestCloud;
let ana: TestPerson;
let laptop: TestDevice;
let engine: TestDevice;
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

describe('time', () => {
  async function begin(options?: Parameters<typeof createTestCloud>[0]) {
    fakeClock();
    cloud = await createTestCloud({ ...options, observeWork: true });
    await people();
  }

  function networkChange() {
    let wake = () => {};
    return {
      subscribe(fn: () => void) {
        wake = fn;
        return () => {};
      },
      wake: () => wake(),
    };
  }

  it('passes the relay admission before announcing online, including after a reconnect', async () => {
    await begin();
    const admitted = vi.fn();
    const host = cloud.connect(engine, { onRelayOnline: admitted });
    const counts: number[] = [];
    host.onState(() => {
      if (host.state() === 'online') counts.push(admitted.mock.calls.length);
    });
    await online(host);
    cloud.goOffline(engine.id);
    await until(() => host.state() === 'offline');
    cloud.goOnline(engine.id);
    await online(host);
    expect(counts).toEqual([1, 2]);
    for (const [entry] of admitted.mock.calls)
      expect(entry).toMatchObject({
        device: engine.id,
        person: ana.id,
        expiresAt: expect.any(Number),
      });
    expect(admitted.mock.calls[0][0].token === admitted.mock.calls[1][0].token).toBe(false);
  });
  it('keeps a terminal open through repeated address changes and browser online events', async () => {
    await begin();
    const target = new EventTarget();
    vi.stubGlobal('addEventListener', target.addEventListener.bind(target));
    vi.stubGlobal('removeEventListener', target.removeEventListener.bind(target));
    try {
      const { subscribe, wake } = networkChange();
      const client = cloud.connect(laptop);
      const host = cloud.connect(engine, { onNetworkChange: subscribe });
      const accepted = listen(host);
      await online(client, host);
      const out = await moving(client.open(engine.id, 'terminal', 'abc'));
      await moving(out.send('before'));
      const changes = vi.fn();
      host.onState(changes);
      client.onState(changes);
      const ping = vi.spyOn(MqttClient.prototype, 'sendPing');
      const before = cloud.requests.filter((r) => r === 'POST admissions').length;
      for (let i = 0; i < 6; i++) {
        wake();
        target.dispatchEvent(new Event('online'));
        await pass(cloud, 2000);
      }
      expect(changes).not.toHaveBeenCalled();
      expect(ping).toHaveBeenCalledTimes(6);
      expect(cloud.requests.filter((r) => r === 'POST admissions')).toHaveLength(before);
      await moving(out.send('after'));
      await until(() => accepted[0]?.got.length === 2);
      expect(accepted[0].got).toEqual(['before', 'after']);
    } finally {
      vi.unstubAllGlobals();
    }
  });
  it.each([40, 300])('keeps an upload connected through a wake at %i KB/s', async (rate) => {
    await begin();
    const host = cloud.connect(engine);
    const accepted = listen(host);
    await online(host);
    // Throttle the WebSocket uplink only. Admission and relay replies use the normal loopback path.
    let limit = false;
    let pending = Buffer.alloc(0);
    let upstream: Socket | undefined;
    const proxy = createServer((socket) => {
      const relay = connect(Number(new URL(cloud.origin).port), '127.0.0.1');
      upstream = relay;
      relay.pipe(socket);
      socket.on('data', (chunk) => {
        if (limit)
          pending = Buffer.concat([
            pending,
            typeof chunk === 'string' ? Buffer.from(chunk) : chunk,
          ]);
        else relay.write(chunk);
      });
      socket.on('close', () => relay.destroy());
      relay.on('error', () => socket.destroy());
      socket.on('error', () => relay.destroy());
    });
    proxy.listen(0, '127.0.0.1');
    await once(proxy, 'listening');
    try {
      const address = proxy.address();
      if (!address || typeof address === 'string') throw Error('No loopback port');
      const dial = MqttClient.prototype.connect;
      vi.spyOn(MqttClient.prototype, 'connect').mockImplementationOnce(function (this: MqttClient) {
        this.options.port = address.port;
        return dial.call(this);
      });
      const { subscribe, wake } = networkChange();
      const client = cloud.connect(laptop, { onNetworkChange: subscribe });
      await online(client);
      const out = await moving(client.open(engine.id, 'terminal', 'abc'));
      await moving(out.send('start'));
      const changes = vi.fn();
      client.onState(changes);
      limit = true;
      const body = 'x'.repeat(250000);
      const sending = Promise.allSettled(Array.from({ length: 6 }, () => out.send(body)));
      await until(() => pending.length > 250000);
      // Hold past the wake deadline but release before ten-second-old input expires.
      for (let i = 0; i < 36; i++) {
        if (i === 8) wake();
        const bytes = rate * 250;
        if (pending.length) upstream?.write(pending.subarray(0, bytes));
        pending = pending.subarray(bytes);
        await vi.advanceTimersByTimeAsync(250);
        await settle(4);
      }
      expect(changes).not.toHaveBeenCalled();
      limit = false;
      upstream?.write(pending);
      expect((await moving(sending)).every((result) => result.status === 'fulfilled')).toBe(true);
      expect(accepted[0].got).toHaveLength(7);
      await moving(client.close());
    } finally {
      upstream?.destroy();
      proxy.close();
    }
  });
  it('accepts fresh relay traffic even if the wake pong is still queued', async () => {
    await begin();
    const { subscribe, wake } = networkChange();
    const host = cloud.connect(engine, { onNetworkChange: subscribe });
    listen(host);
    const client = cloud.connect(laptop);
    await online(client, host);
    const out = await moving(client.open(engine.id, 'terminal', 'abc'));
    await moving(out.send('start'));
    vi.spyOn(MqttClient.prototype, 'sendPing').mockImplementation(() => {});
    const changed = vi.fn();
    host.onState(changed);
    wake();
    await moving(out.send('alive'));
    await pass(cloud, 4000);
    expect(changed).not.toHaveBeenCalled();
  });
  it('bounds a draining wake probe to one keepalive', async () => {
    await begin();
    const { subscribe, wake } = networkChange();
    const dial = vi.spyOn(MqttClient.prototype, 'connect');
    const host = cloud.connect(engine, { onNetworkChange: subscribe });
    await online(host);
    const socket = dial.mock.contexts[0];
    if (!(socket instanceof MqttClient)) throw Error('No socket');
    vi.spyOn(socket, 'sendPing').mockImplementation(() => {});
    const start = Date.now();
    Object.defineProperty(socket.stream, 'writableLength', {
      configurable: true,
      get: () => 20000 - (Date.now() - start),
    });
    const states: string[] = [];
    host.onState(() => states.push(host.state()));
    wake();
    await vi.advanceTimersByTimeAsync(14999);
    expect(states).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(states[0]).toBe('offline');
  });
  it('runs the last change at the end of the five-second gap', async () => {
    await begin();
    const { subscribe, wake } = networkChange();
    const host = cloud.connect(engine, { onNetworkChange: subscribe });
    await online(host);
    const ping = vi.spyOn(MqttClient.prototype, 'sendPing');
    wake();
    await pass(cloud, 2000);
    ping.mockImplementation(() => {});
    wake();
    wake();
    await vi.advanceTimersByTimeAsync(2999);
    expect(ping).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(1);
    expect(ping).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(3000);
    expect(host.state()).not.toBe('online');
  });
  it('ignores a pong for a ping already sent before the wake', async () => {
    await begin();
    const { subscribe, wake } = networkChange();
    const dial = vi.spyOn(MqttClient.prototype, 'connect');
    const host = cloud.connect(engine, { onNetworkChange: subscribe });
    await online(host);
    const socket = dial.mock.contexts[0];
    if (!(socket instanceof MqttClient)) throw Error('No socket');
    socket.stream.pause();
    socket.sendPing();
    await until(() => socket.stream.readableLength > 0);
    vi.spyOn(socket, 'sendPing').mockImplementation(() => {});
    const states: string[] = [];
    host.onState(() => states.push(host.state()));
    wake();
    socket.stream.resume();
    await pass(cloud, 2999);
    expect(states).toEqual([]);
    await pass(cloud, 1);
    expect(states[0]).toBe('offline');
  });
  it('clears the probe deadline when its connection ends', async () => {
    await begin();
    const { subscribe, wake } = networkChange();
    const host = cloud.connect(engine, { onNetworkChange: subscribe });
    await online(host);
    vi.spyOn(MqttClient.prototype, 'sendPing').mockImplementation(() => {});
    const schedule = vi.spyOn(globalThis, 'setTimeout');
    const clear = vi.spyOn(globalThis, 'clearTimeout');
    wake();
    const deadline =
      schedule.mock.results[schedule.mock.calls.findIndex(([, ms]) => ms === 3000)]?.value;
    expect(deadline).toBeDefined();
    await moving(host.close());
    expect(clear).toHaveBeenCalledWith(deadline);
  });
  it('lets a six second dial finish through repeated network changes', async () => {
    await begin();
    const { subscribe, wake } = networkChange();
    const release = Promise.withResolvers<void>();
    const original = globalThis.fetch;
    const challenge = vi.fn();
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      if (String(input).endsWith('/challenges')) {
        challenge();
        await release.promise;
      }
      return original(input, init);
    });
    const host = cloud.connect(engine, { onNetworkChange: subscribe });
    await until(() => challenge.mock.calls.length > 0);
    for (let i = 0; i < 3; i++) {
      await pass(cloud, 2000);
      wake();
    }
    release.resolve();
    await online(host);
    expect(challenge).toHaveBeenCalledOnce();
  });
  it('retries after three seconds without an answer to the wake ping', async () => {
    await begin();
    const { subscribe, wake } = networkChange();
    const host = cloud.connect(engine, { onNetworkChange: subscribe });
    await online(host);
    const ping = vi.spyOn(MqttClient.prototype, 'sendPing').mockImplementationOnce(() => {});
    const states: string[] = [];
    host.onState(() => states.push(host.state()));
    wake();
    await vi.advanceTimersByTimeAsync(2999);
    expect(ping).toHaveBeenCalledOnce();
    expect(states).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(states.slice(0, 2)).toEqual(['offline', 'connecting']);
    await online(host);
  });
  it('notices a silent relay with no network event within the MQTT deadline', async () => {
    await begin();
    const client = cloud.connect(laptop);
    await online(client);
    const start = Date.now();
    const ping = vi.spyOn(MqttClient.prototype, 'sendPing').mockImplementation(() => {});
    let lost = 0;
    client.onState(() => {
      if (client.state() === 'offline') lost = Date.now() - start;
    });
    await vi.advanceTimersByTimeAsync(22500);
    expect(ping).toHaveBeenCalledOnce();
    expect(lost).toBeGreaterThan(20000);
    expect(lost).toBeLessThanOrEqual(22500);
  });
  it('never announces a dial cancelled by its owner during admission handoff', async () => {
    await begin();
    const owner = new AbortController();
    const host = cloud.connect(engine, {
      signal: owner.signal,
      onRelayOnline: () => owner.abort(),
    });
    const states: string[] = [];
    host.onState(() => states.push(host.state()));
    await until(() => owner.signal.aborted);
    await moving(host.close());
    expect(states).not.toContain('online');
  });
  it('starts with a short retry again when a wake interrupts a long backoff', async () => {
    await begin();
    cloud.fail('POST challenges', 'cloud_unreachable');
    const { subscribe, wake } = networkChange();
    const host = cloud.connect(engine, { onNetworkChange: subscribe });
    const attempts = () => cloud.requests.filter((r) => r === 'POST challenges').length;
    for (let n = 1; n <= 4; n++) {
      await until(() => host.state() === 'offline' && attempts() === n);
      if (n < 4) await pass(cloud, 1000 * 2 ** (n - 1));
    }
    wake();
    await until(() => host.state() === 'offline' && attempts() === 5);
    cloud.fail('POST challenges', null);
    await vi.advanceTimersByTimeAsync(1000);
    expect(host.state()).not.toBe('offline');
    await online(host);
  });
  it('ignores hidden and repeated visibility events, and leaves online pages alone', async () => {
    await begin();
    const page = Object.assign(new EventTarget(), { visibilityState: 'hidden' });
    vi.stubGlobal('document', page);
    try {
      cloud.fail('POST challenges', 'cloud_unreachable');
      const client = cloud.connect(laptop);
      await until(() => client.state() === 'offline');
      const change = () => page.dispatchEvent(new Event('visibilitychange'));
      change();
      await vi.advanceTimersByTimeAsync(0);
      expect(client.state()).toBe('offline');
      page.visibilityState = 'visible';
      change();
      await vi.advanceTimersByTimeAsync(0);
      expect(client.state()).toBe('connecting');
      await until(() => client.state() === 'offline');
      for (let i = 0; i < 50; i++) change();
      await vi.advanceTimersByTimeAsync(0);
      expect(client.state()).toBe('offline');
      cloud.fail('POST challenges', null);
      await online(client);
      await pass(cloud, 5000);
      const ping = vi.spyOn(MqttClient.prototype, 'sendPing');
      change();
      expect(ping).not.toHaveBeenCalled();
      await moving(client.close());
    } finally {
      vi.unstubAllGlobals();
    }
  });
  it('interrupts the recovery pause on a network change and detaches on close', async () => {
    await begin();
    let wake = () => {};
    const off = vi.fn();
    cloud.fail('POST challenges', 'cloud_unreachable');
    const client = cloud.connect(laptop, {
      onNetworkChange(fn) {
        wake = fn;
        return off;
      },
    });
    await until(() => client.state() === 'offline');
    cloud.fail('POST challenges', null);
    wake();
    expect(client.state()).toBe('offline');
    await vi.advanceTimersByTimeAsync(0);
    expect(client.state()).toBe('connecting');
    await online(client);
    await moving(client.close());
    expect(off).toHaveBeenCalledOnce();
  });
  it.each(['online', 'pageshow'])('retries immediately on browser %s', async (event) => {
    await begin();
    const target = new EventTarget();
    vi.stubGlobal('addEventListener', target.addEventListener.bind(target));
    vi.stubGlobal('removeEventListener', target.removeEventListener.bind(target));
    try {
      cloud.fail('POST challenges', 'cloud_unreachable');
      const client = cloud.connect(laptop);
      await until(() => client.state() === 'offline');
      cloud.fail('POST challenges', null);
      target.dispatchEvent(new Event(event));
      await vi.advanceTimersByTimeAsync(0);
      expect(client.state()).toBe('connecting');
      await online(client);
      await moving(client.close());
    } finally {
      vi.unstubAllGlobals();
    }
  });
  it('bounds a stalled relay admission to ten seconds', async () => {
    await begin();
    const original = globalThis.fetch;
    let pending: AbortSignal | null | undefined;
    const spy = vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
      if (!String(input).endsWith('/challenges')) return original(input, init);
      pending = init?.signal;
      return new Promise((_, reject) =>
        pending?.addEventListener('abort', () => reject(Error('aborted')), { once: true }),
      );
    });
    const client = cloud.connect(laptop);
    await until(() => !!pending);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(pending?.aborted).toBe(true);
    expect(client.state()).toBe('offline');
    spy.mockRestore();
    await moving(client.close());
  });
  /** The computer slept: its clock moved on and no timer ran, while the socket still looks open. */
  const sleep = (ms: number) => vi.setSystemTime(Date.now() + ms);
  it('opens a terminal on a machine that stayed awake, with an admission that ended in a sleep', async () => {
    await begin({ closesExpired: false });
    const { client, accepted } = await pair();
    const signedOut = vi.fn();
    client.onEvent(signedOut);
    cloud.endAdmissions(laptop.id);
    const out = await moving(client.open(engine.id, 'terminal', 'abc'));
    await moving(out.send('awake'));
    expect(accepted[0].got).toEqual(['awake']);
    expect(signedOut).not.toHaveBeenCalled();
  });
  it('calls a machine that slept too neither signed out nor without access', async () => {
    await begin({ closesExpired: false });
    const { client, host, accepted } = await pair();
    const event = vi.fn();
    client.onEvent(event);
    host.onEvent(event);
    sleep(394_000);
    const failures: unknown[] = [];
    let out: Channel | undefined;
    for (let tries = 0; !out && tries < 30; tries++) {
      out = await moving(client.open(engine.id, 'terminal', 'abc')).catch((error) => {
        failures.push(error.code);
        return undefined;
      });
      if (!out) await pass(cloud, 1000);
    }
    if (!out) throw Error(`Never opened: ${failures}`);
    expect(failures).not.toContain('signed_out');
    expect(failures).not.toContain('no_access');
    await moving(out.send('awake'));
    expect(accepted.at(-1)?.got).toEqual(['awake']);
    expect(event).not.toHaveBeenCalled();
  });
  it('ends at once when the device was removed during the sleep', async () => {
    await begin({ closesExpired: false, tellsWhenGone: false });
    const { client } = await pair();
    const event = vi.fn();
    client.onEvent(event);
    sleep(394_000);
    cloud.fail('POST challenges', 'no_access');
    await expect(moving(client.open(engine.id, 'terminal', 'abc'))).rejects.toThrow();
    expect(event).toHaveBeenCalledExactlyOnceWith({ t: 'signed-out' });
    expect(client.state()).toBe('offline');
  });
  it('takes nobody for signed out while the Cloud can’t be asked after a sleep', async () => {
    await begin({ closesExpired: false });
    const { client, accepted } = await pair();
    const event = vi.fn();
    client.onEvent(event);
    sleep(394_000);
    cloud.fail('POST challenges', 'cloud_unreachable');
    await expect(moving(client.open(engine.id, 'terminal', 'abc'))).rejects.toMatchObject({
      code: 'cloud_unreachable',
    });
    expect(event).not.toHaveBeenCalled();
    cloud.fail('POST challenges', null);
    await pass(cloud, 30_000);
    await moving((await moving(client.open(engine.id, 'terminal', 'abc'))).send('awake'));
    expect(accepted.at(-1)?.got).toEqual(['awake']);
  });
  it('renews in time although the clock was set back', async () => {
    await begin();
    const client = cloud.connect(laptop);
    await online(client);
    const admissions = () => cloud.requests.filter((route) => route === 'POST admissions').length;
    let steady = performance.now();
    vi.spyOn(performance, 'now').mockImplementation(() => steady);
    const ticking = setInterval(() => {
      steady += 1000;
    }, 1000);
    const before = admissions();
    sleep(-600_000);
    await pass(cloud, 160_000);
    clearInterval(ticking);
    expect(admissions()).toBeGreaterThan(before);
    expect(client.state()).toBe('online');
    await moving(client.close());
  });
  it('ends the peer when the Cloud refuses its device at renewal', async () => {
    await begin();
    const client = cloud.connect(laptop);
    await online(client);
    const event = vi.fn();
    client.onEvent(event);
    cloud.fail('POST challenges', 'no_access');
    await pass(cloud, 160000);
    expect(event).toHaveBeenCalledWith({ t: 'signed-out' });
    expect(client.state()).toBe('offline');
    cloud.fail('POST challenges', null);
    await pass(cloud, 60000);
    expect(client.state()).toBe('offline');
  });
  it('a session lasts six minutes without a break', async () => {
    await begin({
      async beforeReply({ url }) {
        if (url === '/v2/challenges' || url?.startsWith('/v2/peers/')) await settle(250);
      },
    });
    const { client, host, accepted } = await pair();
    const states: string[] = [];
    client.onState(() => states.push(client.state()));
    host.onState(() => states.push(host.state()));
    const out = await moving(client.open(engine.id, 'terminal', 'abc'));
    for (let minute = 0; minute < 6; minute++) {
      await moving(out.send(`minute ${minute}`));
      await pass(cloud, 60_000);
    }
    await moving(out.send('still here'));
    expect(accepted).toHaveLength(1);
    expect(accepted[0].got).toHaveLength(7);
    expect(states).toEqual([]);
    expect(cloud.requests.filter((route) => route === 'POST admissions').length).toBeGreaterThan(4);
    // Both ends refresh their five-minute key records once.
    expect(lookups()).toBe(4);
  });

  it.each([
    [270_000, 310_000],
    [230_000, 270_000],
  ])(
    'keeps a quiet terminal across a peer directory outage from %i to %i ms',
    async (start, end) => {
      await begin();
      const { client, accepted } = await pair();
      const out = await moving(client.open(engine.id, 'terminal', 'abc'));
      await moving(out.send('before'));
      const lost = vi.fn();
      out.onClose(lost);
      await pass(cloud, start);
      cloud.fail('GET peers/:id', 'cloud_unreachable');
      await pass(cloud, end - start);
      cloud.fail('GET peers/:id', null);
      await pass(cloud, 320_000 - end);
      expect(lost).not.toHaveBeenCalled();
      await moving(out.send('after'));
      expect(accepted).toHaveLength(1);
      expect(accepted[0].got).toEqual(['before', 'after']);
      if (start === 230_000) expect(lookups()).toBeGreaterThan(4);
    },
  );
  it.each(['no_access', 'machine_offline', 'cloud_unreachable'] as const)(
    'ends open channels on peer refusal or at the proof deadline for %s',
    async (error) => {
      await begin();
      const { client, accepted } = await pair();
      const out = await moving(client.open(engine.id, 'terminal', 'abc'));
      await moving(out.send('before'));
      const lost = vi.fn();
      out.onClose(lost);
      accepted[0].channel.onClose(lost);
      cloud.fail('GET peers/:id', error);
      await pass(cloud, 260_000);
      if (error === 'cloud_unreachable') {
        expect(lost).not.toHaveBeenCalled();
        await pass(cloud, 45_000);
      }
      expect(lost).toHaveBeenCalledTimes(2);
      expect(client.state()).toBe('online');
    },
  );

  it('keeps trying to renew while the Cloud can’t answer, and keeps the link', async () => {
    await begin();
    const { client, host, accepted } = await pair();
    const out = await moving(client.open(engine.id, 'terminal', 'abc'));
    cloud.fail('POST challenges', 'cloud_unreachable');
    await pass(cloud, 240_000);
    cloud.fail('POST challenges', null);
    await pass(cloud, 120_000);
    await moving(out.send('after'));
    expect(accepted[0].got).toEqual(['after']);
    expect([client.state(), host.state()]).toEqual(['online', 'online']);
  });

  it('a renewed certificate replaces the old one without a new connection', async () => {
    await begin();
    const first = await cloud.certificate(laptop.id);
    const client = cloud.connect(laptop, { certificate: () => cloud.certificate(laptop.id) });
    const host = cloud.connect(engine);
    const accepted = listen(host);
    await online(client, host);
    const open = async (name: string) =>
      (await client.open(engine.id, 'terminal', name)).send('hello');
    await moving(open('a'));
    expect(await cloud.renewCertificate(laptop.id)).not.toBe(first);
    await pass(cloud, 155_000);
    await moving(open('b'));
    expect(accepted).toHaveLength(2);
    expect(accepted[1].from.serial).not.toBe(accepted[0].from.serial);
    expect(lookups()).toBe(2);
  });

  it('outlives the certificates it began with', async () => {
    await begin({ certificateMs: 360_000 });
    const { client, host, accepted } = await pair();
    const states: string[] = [];
    client.onState(() => states.push(client.state()));
    host.onState(() => states.push(host.state()));
    const out = await moving(client.open(engine.id, 'terminal', 'abc'));
    out.onMessage(() => {});
    await moving(out.send('first'));
    for (let time = 0; time < 480_000; time += 120_000) {
      await cloud.renewCertificate(laptop.id);
      await cloud.renewCertificate(engine.id);
      await pass(cloud, 120_000);
    }
    await moving(out.send('later'));
    await moving(accepted[0].channel.send('back'));
    expect(accepted[0].got).toEqual(['first', 'later']);
    expect(states).toEqual([]);
  });

  it('stops when its own certificate ends, and returns with a new one', async () => {
    await begin({ certificateMs: 200_000 });
    const { client, host, accepted } = await pair();
    const out = await moving(client.open(engine.id, 'terminal', 'abc'));
    await moving(out.send('first'));
    const ending = closed(out);
    await cloud.renewCertificate(engine.id);
    await pass(cloud, 206_000);
    // Nothing was sent meanwhile: it notices by itself.
    expect(await ending).toBe('machine_offline');
    expect(client.state()).not.toBe('online');
    await cloud.renewCertificate(laptop.id);
    await cloud.renewCertificate(engine.id);
    // Drive the retry timers at a deterministic pace, then let each real dial settle.
    const connected = () => [client, host].every((peer) => peer.state() === 'online');
    for (let elapsed = 0; elapsed < 15_000 && !connected(); elapsed += 1000)
      await pass(cloud, 1000);
    expect(connected()).toBe(true);
    const again = await moving(client.open(engine.id, 'terminal', 'abc'));
    await moving(again.send('new'));
    expect(accepted.map((entry) => entry.got)).toEqual([['first'], ['new']]);
  });

  it('stops a send when its own certificate ended between timer checks', async () => {
    await begin();
    const exp = Date.now() + 60_000;
    const brief = await cloud.forgeCertificate(laptop.id, { exp });
    const client = cloud.connect(laptop, { certificate: async () => brief });
    const raw = await rawDevice(cloud, engine, laptop);
    await online(client);
    const lane = await moving(client.open(engine.id, 'terminal', 'abc'));
    await until(() => cloud.relayed.frames === 1);
    vi.setSystemTime(exp);
    const ended = closed(lane);
    void lane.send('late').catch(() => {});
    await until(() => client.state() === 'offline', 1500);
    expect(await ended).toBe('machine_offline');
    expect(cloud.relayed.frames).toBe(1);
    await raw.close();
  });

  it('sends nothing to a machine whose certificate has ended', async () => {
    await begin({ certificateMs: 200_000 });
    const lasting = await cloud.forgeCertificate(laptop.id, { exp: Date.now() + 3_600_000 });
    const client = cloud.connect(laptop, { certificate: async () => lasting });
    // An engine that never says anything, so nothing newer than the Cloud's answer is known of it.
    const raw = await rawDevice(cloud, engine, laptop);
    await online(client);
    const first = await moving(client.open(engine.id, 'terminal', 'abc'));
    await until(() => cloud.relayed.frames === 1);
    first.close();
    await until(() => cloud.relayed.frames === 2);
    await pass(cloud, 200_000);
    cloud.fail('GET peers/:id', 'cloud_unreachable');
    const late = await moving(client.open(engine.id, 'terminal', 'abc'));
    expect(await moving(closed(late))).toBe('machine_offline');
    expect(cloud.relayed.frames).toBe(2);
    await raw.close();
  });

  it('gives up on a relay that acknowledges nothing for 30 seconds, not on a slow one', async () => {
    await begin();
    const { client } = await pair();
    const out = await moving(client.open(engine.id, 'terminal', 'abc'));
    await moving(out.send('hello'));
    let gaveUp = false;
    const ending = closed(out).finally(() => {
      gaveUp = true;
    });
    const relay = cloud.stallRelay(laptop.id);
    // Isolate publish acknowledgements. Delivering 20-second-old input would reset the link.
    cloud.loseFrames(5);
    for (let i = 0; i < 5; i++) void out.send(String(i)).catch(() => {});
    for (let i = 0; i < 3; i++) {
      await pass(cloud, 20_000);
      relay.next();
    }
    await pass(cloud, 20_000);
    // Being online isn't enough: it could have given up and come back.
    expect(gaveUp).toBe(false);
    await pass(cloud, 11_000);
    expect(await ending).toBe('machine_offline');
    relay.end();
  });

  it.each(['sender back', 'receiver forward'])(
    'recovers from a clock step (%s) before the silent-peer check',
    async (direction) => {
      await begin();
      let step = 0;
      const client = cloud.connect(laptop, {
        frameClock: () => Date.now() - (direction === 'sender back' ? step : 0),
      });
      const host = cloud.connect(engine, {
        frameClock: () => Date.now() + (direction === 'receiver forward' ? step : 0),
      });
      const accepted = listen(host);
      await online(client, host);
      const lane = await moving(client.open(engine.id, 'terminal', 'abc'));
      await moving(lane.send('before'));
      const start = Date.now();
      step = 20_000;
      const ended = closed(accepted[0].channel);
      const lost = lane.send('discard').catch((error: unknown) => error);
      expect(accepted[0].got).toEqual(['before']);
      expect(await moving(ended)).toBe('machine_offline');
      expect(await moving(lost)).toMatchObject({ code: 'machine_offline' });
      const next = await moving(client.open(engine.id, 'terminal', 'abc'));
      await moving(next.send('after'));
      expect(accepted[1].got).toEqual(['after']);
      expect(Date.now() - start).toBeLessThan(5000);
      expect([client.state(), host.state()]).toEqual(['online', 'online']);
    },
  );
  it('a quiet channel notices a lost connection by itself', async () => {
    await begin({ tellsWhenGone: false });
    const { client } = await pair();
    const out = await moving(client.open(engine.id, 'terminal', 'abc'));
    await moving(out.send('hello'));
    const ending = closed(out);
    cloud.goOffline(engine.id);
    await pass(cloud, 30_000);
    expect(await ending).toBe('machine_offline');
  });

  it('a lost last frame is noticed though nothing follows it', async () => {
    await begin();
    const { client, host, accepted } = await pair();
    const out = await moving(client.open(engine.id, 'terminal', 'abc'));
    await moving(out.send('one'));
    cloud.loseFrames(1);
    const lost = expect(out.send('two')).rejects.toMatchObject({ code: 'machine_offline' });
    const there = closed(accepted[0].channel);
    await pass(cloud, 25_000);
    await lost;
    expect(await there).toBe('machine_offline');
    expect([client.state(), host.state()]).toEqual(['online', 'online']);
  });

  it('a machine that never answers is given up, and the connection kept', async () => {
    await begin();
    const client = cloud.connect(laptop);
    const raw = await rawDevice(cloud, engine, laptop);
    await online(client);
    const out = await moving(client.open(engine.id, 'terminal', 'abc'));
    const lost = expect(out.send('hello')).rejects.toMatchObject({ code: 'machine_offline' });
    await pass(cloud, 35_000);
    let over = false;
    out.onClose(() => {
      over = true;
    });
    // Slow is not lost: it has had half a minute from the ping, not from the message.
    expect(over).toBe(false);
    await pass(cloud, 20_000);
    await lost;
    expect(client.state()).toBe('online');
    await raw.close();
  });

  it('ends when its admission does, even if the relay keeps the socket', async () => {
    await begin({ closesExpired: false });
    const { client } = await pair();
    cloud.fail('POST challenges', 'cloud_unreachable');
    await pass(cloud, 290_000);
    expect(client.state()).toBe('online');
    await pass(cloud, 25_000);
    expect(client.state()).not.toBe('online');
  });

  it('leaves no timer behind', async () => {
    await begin();
    const running = new Set<unknown>();
    const [start, stop] = [globalThis.setInterval, globalThis.clearInterval];
    vi.spyOn(globalThis, 'setInterval').mockImplementation(((...args: Parameters<typeof start>) => {
      const timer = start(...args);
      running.add(timer);
      return timer;
    }) as typeof start);
    vi.spyOn(globalThis, 'clearInterval').mockImplementation((timer) => {
      running.delete(timer);
      stop(timer);
    });
    const client = cloud.connect(laptop);
    await online(client);
    expect(running.size).toBeGreaterThan(0);
    await moving(client.close());
    await pass(cloud, 1000);
    expect(running.size).toBe(0);
  });
});
