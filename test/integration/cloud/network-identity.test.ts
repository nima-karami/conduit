import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PROOF_TYPE, REGISTRATION_TYPE } from '@conduit/protocol/network/identity';
import { verifyDeviceCertificate } from '@conduit/protocol/network/verify';
import { CompactSign, decodeJwt } from 'jose';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { startCloud } from '../../../apps/cloud/main';
import { startMailSink } from '../../../packages/test-support/network/mail-sink';
import { startTestProvider } from '../../../packages/test-support/network/test-provider';
import { captureCloudLog } from '../../helpers/cloud-log';

const origin = 'https://localhost';
let cloud: Awaited<ReturnType<typeof startCloud>>,
  provider: Awaited<ReturnType<typeof startTestProvider>>,
  data: string,
  cookie: string,
  now: number,
  mail: Awaited<ReturnType<typeof startMailSink>>;
async function registration(key: ReturnType<typeof pair>) {
  const encrypt = engine.encrypt;
  return {
    sign: key.publicKey.export({ format: 'jwk' }),
    proof: await new CompactSign(Buffer.from(JSON.stringify({ origin, encrypt, at: now })))
      .setProtectedHeader({ alg: 'ES256', typ: REGISTRATION_TYPE })
      .sign(key.privateKey),
  };
}
async function desktop() {
  const { form: _, ...client } = { ...engine, ...(await registration(pair())) };
  const verifier = enc(randomBytes(32));
  return { verifier, client, body: { client, engine, codeChallenge: enc(sha(verifier)) } };
}
beforeEach(async () => {
  data = await mkdtemp(join(tmpdir(), 'identity-'));
  now = Date.now();
  cookie = '';
  mail = await startMailSink();
  Object.assign(engine, await registration(keys));
  provider = await startTestProvider();
  const config = { issuer: provider.issuer, clientId: 'client', clientSecret: 'secret' };
  cloud = await startCloud({
    origin,
    data,
    port: 0,
    smtpUrl: mail.smtpUrl,
    providers: { github: config, google: config },
    clock: () => now,
  });
});
afterEach(async () => {
  await cloud?.close();
  await provider?.close();
  await mail?.close();
  await rm(data, { recursive: true });
});
function request(url: string, body?: unknown, method = body ? 'POST' : 'GET', host = origin) {
  return cloud.app.inject({
    method: method as 'POST' | 'GET' | 'DELETE',
    url: `/v2/${url}`,
    headers: { cookie, host: new URL(host).host, origin: host },
    payload: body === undefined ? undefined : JSON.stringify(body),
    ...(body
      ? {
          headers: {
            cookie,
            host: new URL(host).host,
            origin: host,
            'content-type': 'application/json',
          },
        }
      : {}),
  });
}
async function call(...args: Parameters<typeof request>) {
  return (await request(...args)).json();
}
async function login(
  which = 'github',
  email = 'alice@example.org',
  id = email,
  verified = true,
  name = 'Alice Chen',
  target = '/',
) {
  provider.addUser({ id, name, email, verified });
  const start = await request(`auth/${which}/start?return=${target}`);
  const auth = await fetch(String(start.headers.location), { redirect: 'manual' });
  const callback = new URL(String(auth.headers.get('location')));
  const state = `__Host-state=${start.cookies.find((c) => c.name === '__Host-state')?.value}`;
  const finish = () =>
    cloud.app.inject({
      url: callback.pathname + callback.search,
      headers: { host: 'localhost', cookie: [state, cookie].filter(Boolean).join('; ') },
    });
  const result = await finish();
  const session = result.cookies.findLast((c) => c.name === '__Host-session');
  if (session) cookie = `${session.name}=${session.value}`;
  return { result, finish };
}
it.each(['github', 'google'])(
  'creates one personal network via %s and consumes state once',
  async (which) => {
    const { finish, result } = await login(which);
    expect(result.headers.location).toBe('/');
    expect((await finish()).headers.location).toContain('expired');
    expect((await call('account')).value.owned).toMatchObject([
      { name: "Alice's network", members: 1 },
    ]);
    expect((await request('account', undefined, 'GET', 'https://preview.test')).statusCode).toBe(
      403,
    );
    now += 31 * 86400000;
    expect((await call('account')).error).toBe('signed_out');
  },
);
it('same email opens nothing before first provider proof', async () => {
  await login();
  cookie = '';
  const { result } = await login('google');
  expect((await call('account')).error).toBe('signed_out');
  expect(result.headers.location).toContain('github');
  const pending = result.cookies.findLast((c) => c.name === '__Host-link');
  cookie = `${pending?.name}=${pending?.value}`;
  await login();
  expect((await call('account')).value.providers.sort()).toEqual(['github', 'google']);
});
const pair = () => generateKeyPairSync('ec', { namedCurve: 'P-256' });
const keys = pair();
const engine = {
  proof: '',
  sign: keys.publicKey.export({ format: 'jwk' }),
  encrypt: pair().publicKey.export({ format: 'jwk' }),
  system: 'linux',
  name: 'Laptop',
  version: '1',
  form: 'lite',
};
it('connect twice joins once, refuses another owner and prevents renewal after removal', async () => {
  await login();
  const { code, secret } = (await call('join', engine)).value;
  const connect = () => call(`join/${code}/connect`, {});
  const [one, two] = await Promise.all([connect(), connect()]);
  expect(one.value.machine).toBe(two.value.machine);
  const { machine } = one.value;
  expect((await connect()).value.machine).toBe(machine);
  const { certificate } = (await call('join/poll', { secret })).value;
  expect(
    (
      await verifyDeviceCertificate(certificate, (await call('keys')).value, {
        issuer: origin,
        device: machine,
        now,
        skew: 0,
      })
    ).ok,
  ).toBe(true);
  expect(decodeJwt(certificate).sub).toBe(machine);
  expect(
    (await call('account')).value.devices.filter((d: { kind: string }) => d.kind === 'engine'),
  ).toHaveLength(1);
  const other = (await call('join', engine)).value;
  const alice = cookie;
  cookie = '';
  await login('google', 'bob@example.org');
  expect((await call(`join/${other.code}/connect`, {})).ok).toBe(false);
  expect((await call('join/poll', { secret: other.secret })).value).toEqual({
    state: 'owned',
    owner: 'Alice Chen',
  });
  cookie = alice;
  const { id, nonce } = (await call('challenges', { device: machine })).value;
  const proof = await new CompactSign(
    Buffer.from(
      JSON.stringify({ device: machine, origin, nonce, challenge: id, use: 'certificate' }),
    ),
  )
    .setProtectedHeader({ alg: 'ES256', typ: PROOF_TYPE })
    .sign(keys.privateKey);
  expect((await call(`devices/${machine}`, {}, 'DELETE')).ok).toBe(true);
  expect((await call(`devices/${machine}/certificate`, { proof })).ok).toBe(false);
});
it('deletion leaves no identifiable rows', async () => {
  await login();
  const { id } = (await call('account')).value;
  expect((await call('account', {}, 'DELETE')).ok).toBe(true);
  for (const { name } of cloud.ctx.db
    .prepare("select name from sqlite_master where type='table'")
    .all()) {
    const rows = JSON.stringify(cloud.ctx.db.prepare(`SELECT * FROM "${name}"`).all());
    expect(rows).not.toContain(id);
    expect(rows).not.toContain('alice@example.org');
  }
});
const sha = (b: Buffer | string) => createHash('sha256').update(b).digest();
const enc = (b: Buffer) => b.toString('base64url');
it('registers a discoverable passkey, refuses another origin and accepts an assertion once', async () => {
  await login();
  const id = randomBytes(32),
    key = pair(),
    { x, y } = key.publicKey.export({ format: 'jwk' });
  const client = (challenge: string, type: string, site = origin) =>
    Buffer.from(JSON.stringify({ type, challenge, origin: site }));
  const auth = (flags: number) =>
    Buffer.concat([sha('localhost'), Buffer.from([flags, 0, 0, 0, 0])]);
  const hex = (s: string) => Buffer.from(s, 'hex');
  const att = Buffer.concat([
    hex('a363666d74646e6f6e656761747453746d74a068617574684461746158a4'),
    auth(69),
    Buffer.alloc(16),
    hex('0020'),
    id,
    hex('a5010203262001215820'),
    Buffer.from(String(x), 'base64url'),
    hex('225820'),
    Buffer.from(String(y), 'base64url'),
  ]);
  const base = { id: enc(id), rawId: enc(id), type: 'public-key', clientExtensionResults: {} };
  const options = (await call('passkeys/options', {})).value;
  expect(
    (
      await call('passkeys', {
        name: 'Touch',
        attestation: {
          ...base,
          response: {
            clientDataJSON: enc(client(options.challenge, 'webauthn.create')),
            attestationObject: enc(att),
          },
        },
      })
    ).ok,
  ).toBe(true);
  const join = (await call('join', engine)).value;
  const desk = (await call('desktop/start', (await desktop()).body)).value;
  for (const path of [`join/${join.code}/connect`, `desktop/${desk.id}/approve`, 'account'])
    expect((await call(path, {}, path === 'account' ? 'DELETE' : 'POST')).error).toBe('no_access');
  async function assertion(site: string, path = 'auth/passkey/options', counter = 1) {
    const { challenge } = (await call(path, {})).value;
    const bytes = auth(5);
    bytes.writeUInt32BE(counter, 33);
    const data = client(challenge, 'webauthn.get', site);
    return {
      assertion: {
        ...base,
        response: {
          clientDataJSON: enc(data),
          authenticatorData: enc(bytes),
          signature: enc(sign('sha256', Buffer.concat([bytes, sha(data)]), key.privateKey)),
        },
      },
    };
  }
  expect((await call('auth/passkey/verify', await assertion('https://wrong.test'))).ok).toBe(false);
  const wrong = await assertion(origin, 'account/delete-options');
  expect((await call(`join/${join.code}/connect`, wrong)).ok).toBe(false);
  const proof = await assertion(origin, `join/${join.code}/options`, 1);
  const connect = () => call(`join/${join.code}/connect`, proof);
  const [one, two] = await Promise.all([connect(), connect()]);
  expect(one.ok).toBe(true);
  expect(two).toEqual(one);
  const good = await assertion(origin, 'auth/passkey/options', 2);
  expect((await call('auth/passkey/verify', good)).ok).toBe(true);
  expect((await call('auth/passkey/verify', good)).ok).toBe(false);
  expect((await call('auth/passkey/verify', await assertion(origin))).ok).toBe(false);
  expect(
    (await call('auth/passkey/verify', await assertion(origin, 'auth/passkey/options', 3))).ok,
  ).toBe(true);
});
it('desktop hand-back binds the verifier, returns the same certificates and expires in ten minutes', async () => {
  await login();
  const verifier = enc(randomBytes(32));
  const client = { ...engine, ...(await registration(pair())) };
  const { form: _, ...request } = client;
  const start = () =>
    call('desktop/start', { codeChallenge: enc(sha(verifier)), client: request, engine });
  const { id } = (await start()).value;
  const { code } = (await call(`desktop/${id}/approve`, {})).value;
  // The link is used up, so its page must say so before offering anything.
  expect((await call(`desktop/${id}`)).error).toBe('expired');
  const finish = (key: string) => call('desktop/finish', { id, verifier: key, code });
  expect((await finish(enc(randomBytes(32)))).ok).toBe(false);
  const [first, concurrent] = await Promise.all([finish(verifier), finish(verifier)]);
  expect(first.value.engine).toBeTruthy();
  expect(concurrent).toEqual(first);
  for (let i = 0; i < 6; i++) expect(await finish(verifier)).toEqual(first);
  expect((await finish(enc(randomBytes(32)))).ok).toBe(false);
  expect((await call('desktop/finish', { id, verifier, code: 'wrong' })).ok).toBe(false);
  const second = (await start()).value;
  const removed = decodeJwt(first.value.engine).sub;
  expect((await call(`devices/${removed}`, {}, 'DELETE')).ok).toBe(true);
  expect((await finish(verifier)).error).toBe('expired');
  now += 600000;
  expect((await call(`desktop/${second.id}`)).error).toBe('expired');
  expect((await finish(verifier)).error).toBe('expired');
});
it('rejects untrusted redirects, wrong origins and expired enrollment', async () => {
  expect((await request('auth/github/start?return=//other.test')).statusCode).toBe(400);
  await login();
  expect((await request('passkeys/options', {}, 'POST', 'https://preview.test')).statusCode).toBe(
    403,
  );
  now += 300000;
  expect((await call('passkeys/options', {})).error).toBe('no_access');
  for (let i = 0; i < 5; i++) expect((await call('join/wrong')).error).toBe('expired');
  expect((await call('join/wrong')).error).toBe('limit');
});
it.each(['google', 'github'])(
  'rejects unverified %s email and preserves return on cancellation',
  async (which) => {
    const { result } = await login(which, 'bad@example.org', 'bad', false);
    expect(result.headers.location).toContain('/sign-in?error=');
    expect((await call('account')).error).toBe('signed_out');
    const start = await request(`auth/${which}/start?return=/invite/link`);
    const state = start.cookies[0].value;
    cookie = `__Host-state=${state}`;
    const cancelled = await request(`auth/${which}/callback?error=access_denied&state=${state}`);
    expect(new URL(String(cancelled.headers.location), origin).searchParams.get('return')).toBe(
      '/invite/link',
    );
  },
);
it('updates a verified address without merging accounts or linking a second identity at one provider', async () => {
  await login('github', 'a@example.org', 'first', true, '  ');
  expect((await call('account')).value.name).toBe('first');
  await login('github', 'b@example.org', 'first');
  expect((await call('account')).value.email).toBe('b@example.org');
  cookie = '';
  const duplicate = await login('github', 'b@example.org', 'second');
  expect(duplicate.result.headers.location).toContain('already');
  expect(duplicate.result.cookies.some((c) => c.name === '__Host-link')).toBe(false);
  await login('google', 'c@example.org', 'third');
  await login('github', 'c@example.org', 'first');
  expect((await call('account')).value.email).toBe('b@example.org');
});
it('sets secure cookies, sends mail, retires previous sessions and signs out', async () => {
  const { result } = await login();
  expect(result.cookies[0]).toMatchObject({
    name: '__Host-session',
    httpOnly: true,
    secure: true,
    path: '/',
    sameSite: 'Lax',
    maxAge: 2592000,
  });
  await vi.waitFor(() => expect(mail.messages()[0]).toContain('New Conduit sign-in'), {
    timeout: 3000,
  });
  const first = cookie;
  await login();
  const second = cookie;
  cookie = first;
  expect((await call('account')).error).toBe('signed_out');
  cookie = second;
  expect((await call('account')).value.devices).toHaveLength(1);
  expect((await call('auth/sign-out', {})).ok).toBe(true);
  expect((await call('account')).error).toBe('signed_out');
});
it('retires oldest browser at capacity', async () => {
  await login();
  const { db } = cloud.ctx;
  const { id } = (await call('account')).value;
  const old = cookie;
  for (let i = 0; i < 49; i++)
    db.prepare(
      "INSERT INTO devices(id,person,kind,name,seen) VALUES(?,?,'client','Browser',?)",
    ).run(crypto.randomUUID(), id, now + i);
  cookie = '';
  await login();
  expect((await call('account')).value.devices).toHaveLength(50);
  cookie = old;
  expect((await call('account')).error).toBe('signed_out');
});
it('only a recent provider login removes passkeys, even at capacity and with long ids', async () => {
  await login();
  const person = (await call('account')).value.id;
  const ids = Array.from({ length: 50 }, () => enc(randomBytes(96)));
  for (const id of ids)
    cloud.ctx.db.prepare("INSERT INTO passkeys VALUES(?,?,'Key',?,NULL,0)").run(id, person, now);
  expect((await call(`passkeys/${ids[0]}`, {}, 'DELETE')).ok).toBe(true);
  now += 300000;
  expect((await call(`passkeys/${ids[1]}`, {}, 'DELETE')).error).toBe('no_access');
});
it('verifies registration before storing joins, clients or desktop requests', async () => {
  await login();
  const { client, body } = await desktop();
  const invalid = { ...engine, proof: client.proof };
  for (const [path, value] of [
    ['join', invalid],
    ['desktop/start', { ...body, engine: invalid }],
    ['desktop/start', { ...body, client: { ...client, proof: engine.proof } }],
    ['devices', { ...client, proof: engine.proof }],
  ] as const) {
    expect((await call(path, value)).error).toBe('no_access');
  }
  for (const table of ['joins', 'desktop'])
    expect(cloud.ctx.db.prepare(`SELECT * FROM ${table}`).all()).toHaveLength(0);
});
it('shows where and when a join started, honors refusal and expiry', async () => {
  await login();
  const first = (await call('join', engine)).value;
  expect((await call(`join/${first.code}`)).value).toMatchObject({
    startedAt: now,
    from: { same: false, address: 'unknown' },
  });
  await call(`join/${first.code}/refuse`, {});
  expect((await call('join/poll', { secret: first.secret })).value.state).toBe('refused');
  expect((await call(`join/${first.code}/connect`, {})).ok).toBe(false);
  const engines = async () =>
    (await call('account')).value.devices
      .filter((device: { kind: string }) => device.kind === 'engine')
      .map((device: { id: string }) => device.id);
  const before = await engines();
  const second = (await call('join', engine)).value;
  now += 600000;
  expect((await call('join/poll', { secret: second.secret })).value.state).toBe('expired');
  expect((await call(`join/${second.code}/connect`, {})).error).toBe('expired');
  expect(await engines()).toEqual(before);
});
it('five failed hand-backs consume Desktop approval and another engine owner is named', async () => {
  await login();
  const { body, verifier } = await desktop();
  const { id } = (await call('desktop/start', body)).value;
  const { code } = (await call(`desktop/${id}/approve`, {})).value;
  for (let i = 0; i < 5; i++)
    expect((await call('desktop/finish', { code: 'wrong', id, verifier })).ok).toBe(false);
  expect((await call('desktop/finish', { id, verifier, code })).error).toBe('expired');
  const join = (await call('join', engine)).value;
  await call(`join/${join.code}/connect`, {});
  cookie = '';
  await login('google', 'b@example.org');
  const second = (await call('desktop/start', body)).value;
  expect(await call(`desktop/${second.id}/approve`, {})).toMatchObject({
    error: 'conflict',
    current: { owner: 'Alice Chen' },
  });
});
it('checks challenge purpose and reuse, renews and revokes device certificates', async () => {
  await login();
  const join = (await call('join', engine)).value;
  const device = (await call(`join/${join.code}/connect`, {})).value.machine;
  async function prove(use: string) {
    const { id, nonce } = (await call('challenges', { device })).value;
    const proof = await new CompactSign(
      Buffer.from(JSON.stringify({ origin, device, nonce, use, challenge: id })),
    )
      .setProtectedHeader({ alg: 'ES256', typ: PROOF_TYPE })
      .sign(keys.privateKey);
    return { proof };
  }
  const admission = await prove('admission');
  const renew = `devices/${device}/certificate`;
  expect((await call(renew, admission)).error).toBe('invalid');
  expect((await call('admissions', admission)).value.device).toBe(device);
  expect((await call('admissions', admission)).error).toBe('expired');
  expect((await call(renew, await prove('certificate'))).value.certificate).toBeTruthy();
  await call(`devices/${device}`, {}, 'DELETE');
  now += 86400001;
  cloud.tick();
  expect(cloud.ctx.db.prepare('SELECT id FROM devices WHERE id=?').get(device)).toBeUndefined();
});
it('limits challenges per source and device, anonymous writes by address and caps pending rows', async () => {
  await login();
  const join = (await call('join', engine)).value;
  const device = (await call(`join/${join.code}/connect`, {})).value.machine;
  for (let i = 0; i < 20; i++) await call('challenges', { device });
  expect((await call('challenges', { device })).error).toBe('limit');
  expect(
    (
      await cloud.app.inject({
        url: '/v2/challenges',
        method: 'POST',
        headers: { host: 'localhost', 'x-forwarded-for': '192.0.2.1' },
        payload: { device },
      })
    ).json().ok,
  ).toBe(true);
  for (let i = 0; i < 300; i++) await call('auth/passkey/options', {});
  expect((await call('auth/passkey/options', {})).error).toBe('limit');
  expect(cloud.app.server.maxConnections).toBe(2000);
  expect(cloud.ctx.db.prepare('PRAGMA busy_timeout').get()?.timeout).toBe(5000);
});
it('database faults are reported safely and tick survives', async () => {
  await login();
  using log = captureCloudLog();
  cloud.ctx.db.exec('DROP TABLE flows');
  expect(() => cloud.tick()).not.toThrow();
  expect((await request('auth/github/start')).statusCode).toBe(503);
  expect(log.of('tick.fault')).not.toEqual([]);
  expect(log.of('handler.fault')).not.toEqual([]);
  expect(log.text()).not.toContain('flows');
});
it('refuses deletion with other members and anonymizes activity after a member deletes their account', async () => {
  await login();
  const net = `networks/${(await call('account')).value.owned[0].id}`;
  const role = (await call(`${net}/roles`)).value.find(
    (r: { name: string }) => r.name === 'Member',
  );
  const link = (await call(`${net}/invites`, { role: role.id, email: null, shares: [] })).value.url;
  const alice = cookie;
  cookie = '';
  await login('google', 'bob@example.org');
  const member = cookie,
    id = (await call('account')).value.id;
  expect((await call(`invites/${link.split('/').pop()}/answer`, { accept: true })).ok).toBe(true);
  cookie = alice;
  expect((await call('account', {}, 'DELETE')).error).toBe('conflict');
  cookie = member;
  expect((await call('account', {}, 'DELETE')).ok).toBe(true);
  cookie = alice;
  const history = (await call(`${net}/activity`)).value;
  expect(history).toContainEqual(expect.objectContaining({ what: 'joined', who: null }));
  expect(JSON.stringify(history)).not.toContain(id);
  expect(cloud.ctx.db.prepare('PRAGMA secure_delete').get()?.secure_delete).toBe(1);
});
it('keeps the invite through linking and refuses proof by a different person', async () => {
  await login();
  cookie = '';
  const { result } = await login('google', undefined, undefined, true, undefined, '/invite/x');
  const link = result.cookies.find((c) => c.name === '__Host-link');
  cookie = `__Host-link=${link?.value}`;
  await login('github', 'bob@example.org');
  expect((await call('account')).value.providers).toEqual(['github']);
  expect(new URL(String(result.headers.location), origin).searchParams.get('return')).toBe(
    '/invite/x',
  );
});
it('checks host and origin independently', async () => {
  await login();
  for (const [host, site] of [
    ['localhost', 'https://wrong.test'],
    ['wrong.test', origin],
  ]) {
    expect(
      (
        await cloud.app.inject({
          url: '/v2/passkeys/options',
          method: 'POST',
          headers: { cookie, host, origin: site },
          payload: {},
        })
      ).statusCode,
    ).toBe(403);
  }
});
it('does not consume a valid state cookie on a mismatched callback', async () => {
  const start = await request('auth/github/start');
  const state = start.cookies[0].value;
  cookie = `__Host-state=${state}`;
  expect((await request('auth/github/callback?state=wrong')).headers.location).toContain(
    'sign-in?error=',
  );
  expect(
    (await request(`auth/github/callback?state=${state}&error=access_denied`)).headers.location,
  ).toContain('cancelled');
});
it('checks revocation even when the session row remains', async () => {
  await login();
  cloud.ctx.db.exec('UPDATE devices SET revoked=1');
  expect((await call('account')).error).toBe('signed_out');
});
it('retires a browser key after cookie loss, reenrollment and logout', async () => {
  await login();
  const { client } = await desktop();
  const register = async () => decodeJwt((await call('devices', client)).value.certificate).sub;
  const old = await register();
  cookie = '';
  await login();
  const current = await register();
  await call('auth/sign-out', {});
  for (const device of [old, current])
    expect((await call('challenges', { device })).error).toBe('no_access');
});
it('rejects malformed passkeys without reporting a server fault', async () => {
  using log = captureCloudLog();
  expect((await call('auth/passkey/verify', { assertion: { id: 5 } })).error).toBe('invalid');
  expect(log.records().filter((r) => r.severity === 'ERROR')).toEqual([]);
});
it('reports a missing proxy address once and compares known addresses', async () => {
  using log = captureCloudLog();
  await login();
  await call('join', engine);
  expect(log.of('proxy.fault')).toHaveLength(1);
  const headers = { host: 'localhost', origin, cookie, 'x-forwarded-for': '192.0.2.2' };
  const { code } = (
    await cloud.app.inject({ url: '/v2/join', method: 'POST', headers, payload: engine })
  ).json().value;
  expect((await cloud.app.inject({ url: `/v2/join/${code}`, headers })).json().value.from).toEqual({
    address: '192.0.2.2',
    same: true,
  });
});
it('counts IPv6 by /64 and admits 300 sign-in starts per minute', async () => {
  const start = (ip: string) =>
    cloud.app.inject({
      url: '/v2/auth/github/start',
      headers: { host: 'localhost', 'x-forwarded-for': ip },
    });
  for (let i = 0; i < 300; i++) expect((await start(`2001:db8::${i}`)).statusCode).toBe(302);
  expect((await start('2001:db8:0:0::abc')).statusCode).toBe(429);
  expect((await start('2001:db8:0:1::abc')).statusCode).toBe(302);
});
it('logs a failed exchange without content and redirects expired state', async () => {
  const start = async () => {
    const state = (await request('auth/github/start?return=/invite/x')).cookies[0].value;
    cookie = `__Host-state=${state}`;
    return `auth/github/callback?state=${state}&code=sensitive`;
  };
  const path = await start();
  using log = captureCloudLog();
  expect((await request(path)).headers.location).toContain('provider');
  expect(log.of('sign_in.fault').map((r) => r.error?.code)).toEqual(['TOKEN_EXCHANGE']);
  expect(log.records()).toHaveLength(1);
  expect(log.text()).not.toContain('sensitive');
  const late = await start();
  now += 600001;
  expect((await request(late)).headers.location).toContain('expired');
});
it('uses the email prefix for blank Google names', async () => {
  await login('google', undefined, undefined, true, '  ');
  expect((await call('account')).value?.name).toBe('alice');
});
it('forbids a local issuer with a public origin', async () => {
  const launch = async () => {
    const server = await startCloud({
      origin: 'https://public.example.org',
      data: join(data, 'public'),
      port: 0,
      providers: { github: { issuer: provider.issuer, clientId: 'test', clientSecret: 'secret' } },
    });
    await server.close();
  };
  await expect(launch()).rejects.toThrow('Invalid test issuer');
});
it('evicts the oldest source at capacity instead of blocking a new address', async () => {
  const attempt = (ip: string) =>
    cloud.app.inject({
      url: '/v2/join',
      method: 'POST',
      headers: { host: 'localhost', 'x-forwarded-for': ip },
      payload: {},
    });
  for (let i = 0; i < 60; i++) await attempt('192.0.2.1');
  expect((await attempt('192.0.2.1')).statusCode).toBe(429);
  for (let i = 0; i < 10000; i++) {
    const result = await attempt(`10.0.${Math.floor(i / 256)}.${i % 256}`);
    if (result.statusCode !== 400) throw Error(`Rejected fresh address ${i}`);
  }
  expect((await attempt('192.0.2.1')).statusCode).toBe(400);
}, 30000);
async function connectProvider(email = 'other@example.org', subject = 'google-2') {
  provider.addUser({ email, id: subject, name: 'Other', verified: true });
  const start = await request('auth/google/start?connect=1&return=/invite/x');
  expect(start.statusCode).toBe(302);
  const auth = await fetch(String(start.headers.location), { redirect: 'manual' });
  const callback = new URL(String(auth.headers.get('location')));
  const state = start.cookies.find((c) => c.name === '__Host-state')?.value;
  return () =>
    cloud.app.inject({
      url: callback.pathname + callback.search,
      headers: {
        host: 'localhost',
        cookie: [cookie, `__Host-state=${state}`].filter(Boolean).join('; '),
      },
    });
}
it('connects a different verified email to the current person without switching sessions', async () => {
  await login();
  const before = (await call('account')).value;
  const finish = await connectProvider();
  const result = await finish();
  expect(result.headers.location).toBe('/invite/x');
  expect(result.cookies.find((c) => c.name === '__Host-session')?.value).toBe(cookie.split('=')[1]);
  expect((await call('account')).value).toEqual({ ...before, providers: ['github', 'google'] });
  expect(cloud.ctx.db.prepare('SELECT id FROM persons').all()).toHaveLength(1);
  expect((await finish()).headers.location).toContain('expired');
  await call('auth/sign-out', {});
  cookie = '';
  await login('google', 'other@example.org', 'google-2');
  expect((await call('account')).value).toMatchObject({ id: before.id, email: before.email });
});
it('connect requires a current browser sign-in within five minutes', async () => {
  const start = () => request('auth/google/start?connect=1');
  expect((await start()).headers.location).toContain('error=signed_out');
  await login();
  now += 300000;
  expect((await start()).headers.location).toContain('error=no_access');
  expect(cloud.ctx.db.prepare("SELECT * FROM flows WHERE kind='oauth'").all()).toEqual([]);
});
it.each(['signed out', 'different person', 'too late'])(
  'does not attach a provider if the callback is %s',
  async (reason) => {
    await login();
    const finish = await connectProvider();
    if (reason === 'signed out') await call('auth/sign-out', {});
    else if (reason === 'different person') await login('github', 'bob@example.org');
    else now += 300000;
    const result = await finish();
    expect(result.headers.location).toContain('error=');
    expect(cloud.ctx.db.prepare("SELECT * FROM providers WHERE provider='google'").all()).toEqual(
      [],
    );
  },
);
it('returns conflict without switching to or editing the other provider owner', async () => {
  await login('google', 'bob@example.org', 'bob');
  await login();
  const before = (await call('account')).value;
  const finish = await connectProvider('changed@example.org', 'bob');
  expect((await finish()).headers.location).toContain('error=conflict');
  expect((await call('account')).value).toEqual(before);
  expect(
    cloud.ctx.db
      .prepare('SELECT email FROM persons ORDER BY email')
      .all()
      .map((r) => r.email),
  ).toEqual(['alice@example.org', 'bob@example.org']);
});
