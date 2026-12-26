import { generateKeyPairSync, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { request } from 'node:http';
import { connect, type Socket } from 'node:net';
import { publicJwk } from '@conduit/protocol/network/identity';
import { signRegistration } from '@conduit/protocol/network/verify';
import { connectAsync, type MqttClient } from 'mqtt';
import { afterEach, expect, it, vi } from 'vitest';
import { createFixture } from './network-fixture';

type Fixture = Awaited<ReturnType<typeof createFixture>>;
const sockets: Socket[] = [];
const clients: MqttClient[] = [];
afterEach(async () => {
  for (const socket of sockets.splice(0)) socket.destroy();
  await Promise.all(clients.splice(0).map((c) => c.endAsync(true)));
});

/** A request that says more is coming and never sends it. Resolves with a refusal, if one comes. */
function unfinished(f: Fixture, address: string, sent = '{', length = 500) {
  const socket = connect(Number(new URL(f.url).port), '127.0.0.1');
  sockets.push(socket);
  socket.on('error', () => {});
  let answer = '';
  socket.on('data', (data) => {
    answer += data;
  });
  socket.write(
    `POST /v2/desktop/finish HTTP/1.1\r\nHost: cloud.test\r\nX-Forwarded-For: ${address}\r\nContent-Type: application/json\r\nContent-Length: ${length}\r\n\r\n${sent}`,
  );
  return () => answer;
}
/** `fetch` will not send the Cloud's `Host`. */
async function get(f: Fixture, address: string) {
  const req = request(`${f.url}/v2/keys`, {
    headers: { host: 'cloud.test', 'x-forwarded-for': address },
  });
  req.end();
  const [res] = await once(req, 'response');
  res.resume();
  return res.statusCode as number;
}
const post = (f: Fixture, url: string, address: string, body: unknown) =>
  f.app.inject({
    method: 'POST',
    url,
    headers: { host: 'cloud.test', 'x-forwarded-for': address, 'content-type': 'application/json' },
    payload: JSON.stringify(body),
  });
const settle = () => new Promise((resolve) => setTimeout(resolve, 300));

it('serves everyone while one address holds unfinished requests open', async () => {
  const f = await createFixture();
  for (let i = 0; i < 128; i++) unfinished(f, '203.0.113.9');
  await settle();
  expect(await get(f, '198.51.100.7')).toBe(200);
  expect(await get(f, '203.0.113.9')).toBe(200);
});

it('bounds the unfinished requests of one source, an IPv6 /64 being one', async () => {
  const f = await createFixture();
  for (let i = 0; i < 64; i++) unfinished(f, `2001:db8::${i + 1}`);
  await settle();
  const same = unfinished(f, '2001:db8::ffff');
  const other = unfinished(f, '2001:db8:1::1');
  await settle();
  expect(same()).toContain('429');
  expect(other()).toBe('');
  for (const socket of sockets.splice(0)) socket.destroy();
  await settle();
  const again = unfinished(f, '2001:db8::1');
  await settle();
  expect(again()).toBe('');
});

it('bounds the unfinished requests of all sources together', async () => {
  const f = await createFixture({ requestLimits: { unfinished: 2 } });
  unfinished(f, '203.0.113.1');
  unfinished(f, '203.0.113.2');
  await settle();
  const third = unfinished(f, '203.0.113.3');
  await settle();
  expect(third()).toContain('429');
  expect(await get(f, '203.0.113.3')).toBe(200);
});

it('bounds the body bytes held for one source and for all of them', async () => {
  const f = await createFixture({ requestLimits: { sourceBytes: 1000, bytes: 1500 } });
  const half = 'x'.repeat(600);
  const first = unfinished(f, '203.0.113.1', half, 5000);
  await settle();
  const sameSource = unfinished(f, '203.0.113.1', half, 5000);
  await settle();
  const second = unfinished(f, '203.0.113.2', half, 5000);
  await settle();
  const third = unfinished(f, '203.0.113.3', half, 5000);
  await settle();
  expect([first(), second()]).toEqual(['', '']);
  expect(sameSource()).toContain('429');
  expect(third()).toContain('429');
});

it('gives one source half of the running requests at most', async () => {
  const release = Promise.withResolvers<void>();
  let entered = 0;
  const f = await createFixture({
    modules: [
      () => ({
        migrations: [],
        async close() {},
        register(app) {
          app.post('/wait', async () => {
            entered++;
            await release.promise;
            return {};
          });
        },
      }),
    ],
  });
  const waiting = Array.from({ length: 64 }, () => post(f, '/wait', '203.0.113.9', {}).then());
  try {
    await vi.waitFor(() => expect(entered).toBe(64));
    expect(await get(f, '203.0.113.9')).toBe(429);
    expect(await get(f, '198.51.100.7')).toBe(200);
  } finally {
    release.resolve();
    await Promise.all(waiting);
  }
  expect(await get(f, '203.0.113.9')).toBe(200);
});

/** `count` requests from one address inside one flow lifetime, a minute apart where the rate limit asks. */
async function fill(
  f: Fixture,
  count: number,
  perMinute: number,
  send: () => PromiseLike<{ statusCode: number }>,
) {
  for (let i = 0; i < count; i++) {
    if (i && i % perMinute === 0) f.elapse(61_000);
    const { statusCode } = await send();
    if (statusCode >= 400) return { made: i, statusCode };
  }
  return { made: count, statusCode: 200 };
}

it('gives one address a share of the OAuth flows', async () => {
  const f = await createFixture({
    providers: { github: { clientId: 'id', clientSecret: 'secret' } },
  });
  const start = (address: string) => () =>
    f.app.inject({
      url: '/v2/auth/github/start',
      headers: { host: 'cloud.test', 'x-forwarded-for': address },
    });
  expect(await fill(f, 501, 300, start('203.0.113.9'))).toEqual({ made: 500, statusCode: 429 });
  expect((await start('198.51.100.7')()).statusCode).toBe(302);
}, 30_000);

it('gives one address, and one person, a share of the passkey flows', async () => {
  const f = await createFixture();
  const options = (address: string) => () => post(f, '/v2/auth/passkey/options', address, {});
  expect(await fill(f, 501, 300, options('203.0.113.9'))).toEqual({ made: 500, statusCode: 429 });
  expect((await options('198.51.100.7')()).statusCode).toBe(200);
  const purpose = {
    action: 'library-erase',
    network: f.network,
    target: 'x',
    digest: null,
  } as const;
  for (let i = 0; i < 100; i++) await f.ctx.passkeyOptions(f.a.id, purpose);
  await expect(f.ctx.passkeyOptions(f.a.id, purpose)).rejects.toThrow('limit');
  await f.ctx.passkeyOptions(f.b.id, purpose);
}, 30_000);

it.each(['/v2/join', '/v2/desktop/start'])(
  'gives one address a share of %s',
  async (url) => {
    const f = await createFixture();
    const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
      'sign',
      'verify',
    ]);
    const { x, y } = await crypto.subtle.exportKey('jwk', pair.publicKey);
    const sign = { kty: 'EC' as const, crv: 'P-256' as const, x: x as string, y: y as string };
    const encrypt = publicJwk.parse(
      generateKeyPairSync('ec', { namedCurve: 'P-256' }).publicKey.export({ format: 'jwk' }),
    );
    async function device() {
      return {
        name: 'machine',
        system: 'linux',
        version: '1',
        sign,
        encrypt,
        proof: await signRegistration(
          { signKey: pair.privateKey, encrypt },
          f.origin,
          f.ctx.clock(),
        ),
      };
    }
    const send = (address: string) => async () => {
      const details = await device();
      return post(
        f,
        url,
        address,
        url === '/v2/join'
          ? { ...details, form: 'lite' }
          : { client: details, engine: null, codeChallenge: 'a'.repeat(43) },
      );
    };
    expect(await fill(f, 201, 60, send('203.0.113.9'))).toEqual({ made: 200, statusCode: 429 });
    expect((await send('198.51.100.7')()).statusCode).toBe(200);
  },
  30_000,
);

it('gives one person a share of the live relay connections', async () => {
  const f = await createFixture();
  async function open(device: string, token: string) {
    const id = `${device}:${randomUUID()}`,
      epoch = randomUUID();
    const proof = await (await f.connection(device, epoch))();
    const client = await connectAsync(`${f.url.replace('http:', 'ws:')}/v2/relay`, {
      clientId: id,
      username: `${proof}:${epoch}`,
      password: Buffer.from(token),
      clean: true,
      protocolVersion: 4,
      reconnectPeriod: 0,
      connectTimeout: 5000,
      wsOptions: { headers: { Host: 'cloud.test' } },
    });
    clients.push(client);
    return client;
  }
  const devices = [f.a];
  for (let i = 0; i < 10; i++)
    devices.push({ ...f.a, ...(await f.addDevice(f.a.id, `page ${i}`, false)) });
  const ids = [f.a.device, ...devices.slice(1).map((d) => d.machine)];
  const tokens = devices.map((d) => d.token);
  for (let i = 0; i < 10; i++)
    await Promise.all(Array.from({ length: 10 }, () => open(ids[i], tokens[i])));
  await expect(open(ids[10], tokens[10])).rejects.toThrow();
  await open(f.b.device, f.b.token);
  await clients[0].endAsync(true);
  await vi.waitFor(() => open(ids[10], tokens[10]));
}, 30_000);
