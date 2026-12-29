import { randomUUID } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { networkInterfaces, tmpdir } from 'node:os';
import { join } from 'node:path';
import { CERTIFICATE_TYPE, publicJwk } from '@conduit/protocol/network/identity';
import { signJws, verifyRegistration } from '@conduit/protocol/network/verify';
import { calculateJwkThumbprint } from 'jose';
import { expect, it, vi } from 'vitest';
import { openPrivateDatabase } from '../private-storage';
import * as stores from './key-store';
import { createNetworkIdentity } from './module';

vi.mock('node:os', async (importOriginal) => {
  const os = await importOriginal<typeof import('node:os')>();
  return { ...os, networkInterfaces: vi.fn(os.networkInterfaces) };
});

const origin = 'http://127.0.0.1:9900';
async function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'conduit-id-'));
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
    'sign',
    'verify',
  ]);
  const { kty, crv, x, y } = await crypto.subtle.exportKey('jwk', pair.publicKey);
  const publicKey = publicJwk.parse({ kty, crv, x, y });
  const kid = await calculateJwkThumbprint(publicKey);
  const owner = randomUUID(),
    machine = randomUUID(),
    secret = 'a'.repeat(43);
  let certificate = '';
  const calls: string[] = [];
  const fetcher = vi.fn(async (input: RequestInfo | URL) => {
    const url = new URL(String(input));
    expect(url.origin).toBe(origin);
    calls.push(url.pathname);
    const value =
      url.pathname === '/v2/keys'
        ? { keys: [{ ...publicKey, kid }] }
        : url.pathname === '/v2/join'
          ? {
              secret,
              code: 'ABCD-EFGH',
              verifyUrl: origin + '/join',
              expiresAt: Date.now() + 600000,
              pollMs: 1000,
            }
          : url.pathname === '/v2/join/poll'
            ? { state: 'connected', certificate }
            : null;
    return Response.json({ ok: true, value });
  });
  vi.stubGlobal('fetch', fetcher);
  const leaving = vi.fn(async (_person: string | undefined) => {});
  const failed = vi.fn();
  const make = () =>
    createNetworkIdentity({
      failed,
      leaving,
      dir,
      origin,
      name: 'machine',
      system: 'linux',
      version: '1',
      form: 'lite',
    });
  const identity = make();
  await identity.start();
  const prepare = await identity.handle('network.state', { prepare: true }, 1);
  if (
    !prepare?.ok ||
    !prepare.value ||
    !('state' in prepare.value) ||
    prepare.value.state !== 'signed_out' ||
    !prepare.value.engine
  )
    throw new Error('Missing prepared device');
  const request = prepare.value.engine;
  expect(await verifyRegistration(request, { origin, now: Date.now(), skew: 120000 })).toEqual({
    ok: true,
    value: undefined,
  });
  const sign = (overrides: Record<string, unknown> = {}) =>
    signJws(
      {
        iss: origin,
        sub: machine,
        person: owner,
        kind: 'engine',
        sign: request.sign,
        encrypt: request.encrypt,
        iat: Date.now(),
        exp: Date.now() + 3600000,
        serial: randomUUID(),
        ...overrides,
      },
      CERTIFICATE_TYPE,
      pair.privateKey,
      kid,
    );
  certificate = await sign();
  return {
    failed,
    make,
    request,
    dir,
    identity,
    owner,
    machine,
    certificate,
    sign,
    calls,
    leaving,
    close: async () => {
      await identity.close();
      vi.unstubAllGlobals();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}
it('refuses remote targets and foreign certificates, adopts after restart and leaves locally', async ({
  onTestFinished,
}) => {
  const f = await fixture();
  onTestFinished(f.close);
  expect(f.identity.handle('network.remote', {}, 1)).toBeNull();
  expect(await f.identity.handle('network.join', { origin, machine: f.machine }, 1)).toMatchObject({
    ok: false,
  });
  expect(
    await f.identity.handle('network.join', { origin: 'https://other.test' }, 1),
  ).toMatchObject({ ok: false });
  expect(f.calls).toEqual([]);
  expect(
    await f.identity.handle(
      'network.adopt',
      { origin, certificate: await f.sign({ kind: 'client' }) },
      1,
    ),
  ).toMatchObject({ ok: false });
  expect(
    await f.identity.handle('network.adopt', { origin, certificate: f.certificate }, 1),
  ).toMatchObject({ ok: true });
  await f.identity.close();
  const next = f.make();
  onTestFinished(() => next.close());
  await next.start();
  expect(next.state()).toEqual({ state: 'connected', machine: f.machine, person: f.owner, origin });
  expect(next.certificate()).toBe(f.certificate);
  await next.leave();
  expect(next.state()).toEqual({ state: 'signed_out' });
});
it('clears its identity only after what it kept for the person is gone, once for every reason to leave', async ({
  onTestFinished,
}) => {
  const f = await fixture();
  onTestFinished(f.close);
  const adopt = () => f.identity.handle('network.adopt', { origin, certificate: f.certificate }, 1);
  await adopt();
  let removed = () => {};
  f.leaving.mockImplementationOnce(() => {
    // Whoever removes it finds the connection still there, so that it knows whose it was.
    expect(f.identity.connection()).not.toBeNull();
    return new Promise((resolve) => {
      removed = resolve;
    });
  });
  const asked = f.identity.handle('network.leave', {}, 1);
  const revoked = f.identity.leave();
  expect(f.leaving).toHaveBeenCalledExactlyOnceWith(f.owner);
  expect(f.identity.connection()).toBeNull();
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(f.identity.state().state).toBe('connected');
  expect(await adopt()).toMatchObject({ ok: false });
  removed();
  await Promise.all([asked, revoked]);
  expect(f.identity.state()).toEqual({ state: 'signed_out' });
  await f.identity.leave();
  expect(f.leaving).toHaveBeenCalledOnce();
  await f.identity.close();
  const next = f.make();
  onTestFinished(() => next.close());
  await next.start();
  expect(next.state()).toEqual({ state: 'signed_out' });
});
it('leaves although what it kept could not be removed', async ({ onTestFinished }) => {
  const f = await fixture();
  onTestFinished(f.close);
  await f.identity.handle('network.adopt', { origin, certificate: f.certificate }, 1);
  f.leaving.mockRejectedValueOnce(Error('locked'));
  expect(await f.identity.handle('network.leave', {}, 1)).toEqual({
    ok: true,
    remaining: ['library', 'letters', 'installed settings'],
  });
  expect(f.identity.state()).toEqual({ state: 'signed_out' });
});
it('stopping the engine removes nothing', async ({ onTestFinished }) => {
  const f = await fixture();
  onTestFinished(f.close);
  await f.identity.handle('network.adopt', { origin, certificate: f.certificate }, 1);
  await f.identity.close();
  expect(f.leaving).not.toHaveBeenCalled();
});
it('keeps the join secret private, polls once and stops after connection', async ({
  onTestFinished,
}) => {
  vi.useFakeTimers();
  onTestFinished(() => {
    vi.useRealTimers();
  });
  const f = await fixture();
  onTestFinished(f.close);
  const result = await f.identity.handle('network.join', { origin }, 1);
  expect(result).toEqual({
    ok: true,
    value: { code: 'ABCD-EFGH', verifyUrl: origin + '/join', expiresAt: Date.now() + 600000 },
  });
  await vi.advanceTimersByTimeAsync(1000);
  await vi.waitFor(() => expect(f.identity.state().state).toBe('connected'));
  await vi.advanceTimersByTimeAsync(10000);
  expect(f.calls.filter((x) => x.endsWith('/poll'))).toHaveLength(1);
});

it('cancels a waiting join on leave and never polls again', async ({ onTestFinished }) => {
  vi.useFakeTimers();
  onTestFinished(() => {
    vi.useRealTimers();
  });
  const f = await fixture();
  onTestFinished(f.close);
  await f.identity.handle('network.join', { origin }, 1);
  await f.identity.handle('network.leave', {}, 1);
  await vi.advanceTimersByTimeAsync(610000);
  expect(f.identity.state()).toEqual({ state: 'signed_out' });
  expect(f.calls).toEqual(['/v2/join']);
});
it('does not bind an engine certificate carrying different public keys', async ({
  onTestFinished,
}) => {
  const f = await fixture();
  onTestFinished(f.close);
  const pair = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, [
    'deriveBits',
  ]);
  const { kty, crv, x, y } = await crypto.subtle.exportKey('jwk', pair.publicKey);
  const certificate = await f.sign({ encrypt: { kty, crv, x, y } });
  expect(await f.identity.handle('network.adopt', { origin, certificate }, 1)).toMatchObject({
    ok: false,
  });
  expect(f.identity.certificate()).toBeNull();
});

it('gets one new admission for all callers when the Cloud takes the old one no more', async ({
  onTestFinished,
}) => {
  const f = await fixture();
  onTestFinished(f.close);
  await f.identity.handle('network.adopt', { origin, certificate: f.certificate }, 1);
  const connection = f.identity.connection();
  if (!connection) throw Error('No connection');
  let admissions = 0;
  let valid = 1;
  const token = (n: number) => String(n).repeat(43);
  const done = vi.fn();
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init: RequestInit) => {
    const { pathname } = new URL(String(input));
    const expiresAt = Date.now() + 300000;
    if (pathname === '/v2/challenges')
      return Response.json({
        ok: true,
        value: { nonce: 'a'.repeat(43), id: randomUUID(), expiresAt },
      });
    if (pathname === '/v2/admissions') {
      const value = { token: token(++admissions), person: f.owner, device: f.machine, expiresAt };
      return Response.json({ ok: true, value });
    }
    if (new Headers(init.headers).get('authorization') !== `Bearer ${token(valid)}`)
      return Response.json({ ok: false, error: 'signed_out' });
    done();
    return Response.json({ ok: true, value: {} });
  });
  const call = () =>
    connection.cloud.call('POST engine-activity', {
      body: { id: randomUUID(), session: 'abc', who: f.owner, what: 'control-given' },
    });
  expect((await call()).ok).toBe(true);
  valid = 2;
  expect((await Promise.all([call(), call(), call()])).every((r) => r.ok)).toBe(true);
  expect(admissions).toBe(2);
  expect(done).toHaveBeenCalledTimes(4);
});
it('shares a single admission across callers and drops it immediately on leave', async ({
  onTestFinished,
}) => {
  const f = await fixture();
  onTestFinished(f.close);
  expect(f.identity.connection()).toBeNull();
  await f.identity.handle('network.adopt', { origin, certificate: f.certificate }, 1);
  const connection = f.identity.connection();
  if (!connection) throw Error('No connection');
  const fetcher = vi.fn(async (input: RequestInfo | URL) => {
    const { pathname } = new URL(String(input));
    const value =
      pathname === '/v2/challenges'
        ? { nonce: 'a'.repeat(43), id: randomUUID(), expiresAt: Date.now() + 60000 }
        : pathname === '/v2/admissions'
          ? {
              token: 'b'.repeat(43),
              person: f.owner,
              device: f.machine,
              expiresAt: Date.now() + 300000,
            }
          : {};
    return Response.json({ ok: true, value });
  });
  vi.stubGlobal('fetch', fetcher);
  const call = () =>
    connection.cloud.call('POST engine-activity', {
      body: { id: randomUUID(), session: 'abc', who: f.owner, what: 'control-given' },
    });
  expect((await Promise.all([call(), call(), call()])).every((r) => r.ok)).toBe(true);
  expect(fetcher).toHaveBeenCalledTimes(5);
  expect(connection.keys.signKey.extractable).toBe(false);
  await f.identity.leave();
  expect(connection.signal.aborted).toBe(true);
  expect(f.identity.connection()).toBeNull();
  expect((await call()).ok).toBe(false);
  expect(fetcher).toHaveBeenCalledTimes(5);
});

it('a failed restart keeps stored membership and refuses rejoining without cancelling renewal', async ({
  onTestFinished,
}) => {
  vi.useFakeTimers();
  onTestFinished(() => {
    vi.useRealTimers();
  });
  const f = await fixture();
  onTestFinished(f.close);
  await f.identity.handle('network.adopt', { origin, certificate: f.certificate }, 1);
  await f.identity.close();
  const offline = vi.fn(async () => {
    throw Error('offline');
  });
  vi.stubGlobal('fetch', offline);
  const next = f.make();
  onTestFinished(() => next.close());
  await next.start();
  expect(next.state()).toEqual({ state: 'connected', origin, machine: f.machine, person: f.owner });
  expect(next.connection()).toBeNull();
  expect(await next.join(origin)).toEqual({ ok: false, error: 'no_access' });
  await vi.advanceTimersByTimeAsync(4000);
  await vi.waitFor(() => expect(offline.mock.calls.length).toBeGreaterThan(1));
});
it('rejects an off-origin verification URL', async ({ onTestFinished }) => {
  const f = await fixture();
  onTestFinished(f.close);
  vi.stubGlobal('fetch', async () =>
    Response.json({
      ok: true,
      value: {
        code: 'ABCD-EFGH',
        secret: 'a'.repeat(43),
        verifyUrl: 'https://other.test/verify',
        expiresAt: Date.now() + 10000,
        pollMs: 1000,
      },
    }),
  );
  expect(await f.identity.join(origin)).toEqual({ ok: false, error: 'invalid' });
});
it('renews on schedule and clears membership on a refused renewal', async ({ onTestFinished }) => {
  vi.useFakeTimers();
  onTestFinished(() => {
    vi.useRealTimers();
  });
  const f = await fixture();
  onTestFinished(f.close);
  await f.identity.handle('network.adopt', { origin, certificate: f.certificate }, 1);
  const refused = vi.fn(async () => Response.json({ ok: false, error: 'no_access' }));
  vi.stubGlobal('fetch', refused);
  await vi.advanceTimersByTimeAsync(12 * 3600 * 1000);
  await vi.waitFor(() => expect(f.identity.state()).toEqual({ state: 'signed_out' }));
  expect(refused).toHaveBeenCalledOnce();
  expect(f.identity.connection()).toBeNull();
  expect(f.leaving).toHaveBeenCalledExactlyOnceWith(f.owner);
});

it('retries renewal after a transient key import failure', async ({ onTestFinished }) => {
  vi.useFakeTimers();
  onTestFinished(() => {
    vi.useRealTimers();
  });
  const f = await fixture();
  onTestFinished(f.close);
  await f.identity.handle('network.adopt', { origin, certificate: f.certificate }, 1);
  const failure = vi.spyOn(crypto.subtle, 'importKey').mockRejectedValueOnce(Error('unavailable'));
  onTestFinished(() => {
    failure.mockRestore();
  });
  await vi.advanceTimersByTimeAsync(12 * 3600 * 1000);
  expect(failure).toHaveBeenCalled();
  failure.mockRestore();
  expect(f.identity.state().state).toBe('connected');
  await vi.advanceTimersByTimeAsync(1500);
  await vi.waitFor(() => expect(f.calls).toContain('/v2/challenges'));
});

it('removes only once on concurrent requests and erases the local keys', async ({
  onTestFinished,
}) => {
  const f = await fixture();
  onTestFinished(f.close);
  await f.identity.handle('network.adopt', { origin, certificate: f.certificate });
  const requests: string[] = [];
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init: RequestInit) => {
    const route = new URL(String(input)).pathname;
    requests.push(init.method + ' ' + route);
    const value =
      route === '/v2/challenges'
        ? { nonce: 'a'.repeat(43), id: randomUUID(), expiresAt: Date.now() + 60000 }
        : route === '/v2/admissions'
          ? {
              token: 'b'.repeat(43),
              person: f.owner,
              device: f.machine,
              expiresAt: Date.now() + 300000,
            }
          : {};
    return Response.json({ ok: true, value });
  });
  await Promise.all([
    f.identity.handle('network.leave', {}),
    f.identity.handle('network.leave', {}),
  ]);
  await vi.waitFor(() => expect(requests).toHaveLength(3));
  expect(requests).toEqual(['POST /v2/challenges', 'POST /v2/admissions', 'DELETE /v2/engine']);
  expect(existsSync(join(f.dir, 'device.json'))).toBe(false);
  expect(await f.identity.handle('network.state', {})).toEqual({
    ok: true,
    value: { state: 'signed_out' },
  });
});

it('retries only the signed instruction after offline logout and restart', async ({
  onTestFinished,
}) => {
  const f = await fixture();
  onTestFinished(f.close);
  await f.identity.handle('network.adopt', { origin, certificate: f.certificate });
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(Error('offline')));
  await f.identity.handle('network.leave', {});
  expect(await f.identity.handle('network.state', {})).toMatchObject({
    value: { state: 'signed_out', removalPending: true },
  });
  await f.identity.close();
  expect(existsSync(join(f.dir, 'device.json'))).toBe(false);
  const send = vi.fn(async (_url: URL, _init: RequestInit) =>
    Response.json({ ok: true, value: {} }),
  );
  vi.stubGlobal('fetch', send);
  const next = f.make();
  onTestFinished(() => next.close());
  await next.start();
  await vi.waitFor(() => expect(next.keepingAlive()).toBe(false), { timeout: 4000 });
  expect(send).toHaveBeenCalledOnce();
  const [[url, init]] = send.mock.calls;
  expect(String(url)).toBe(origin + '/v2/engine-removals');
  expect(init.headers).not.toHaveProperty('Authorization');
  expect(JSON.parse(String(init.body))).toEqual({ device: f.machine, proof: expect.any(String) });
  expect(await next.handle('network.state', {})).toEqual({
    ok: true,
    value: { state: 'signed_out' },
  });
  expect(next.connection()).toBeNull();
});

it('does not remove a new enrollment for a delayed Desktop request', async ({ onTestFinished }) => {
  const f = await fixture();
  onTestFinished(f.close);
  await f.identity.handle('network.adopt', { origin, certificate: f.certificate });
  const expected = { origin, machine: randomUUID(), person: f.owner };
  expect(await f.identity.handle('network.leave', { expected })).toMatchObject({ ok: false });
  expect(f.identity.state()).toMatchObject({ state: 'connected', machine: f.machine });
  expect(f.leaving).not.toHaveBeenCalled();
});

it('finishes local removal before restoring a membership interrupted during logout', async ({
  onTestFinished,
}) => {
  const f = await fixture();
  onTestFinished(f.close);
  await f.identity.handle('network.adopt', { origin, certificate: f.certificate });
  await f.identity.close();
  const db = openPrivateDatabase(f.dir, 'removals.sqlite', 'engine removals');
  db.prepare('INSERT INTO removals(origin,device) VALUES(?,?)').run(origin, f.machine);
  db.close();
  const resumed = f.make();
  onTestFinished(() => resumed.close());
  const changed = vi.fn(() => resumed.state().state);
  resumed.onChange(changed);
  await resumed.start();
  expect(changed.mock.results.map((r) => r.value)).toEqual(['signed_out']);
  expect(f.leaving).toHaveBeenCalledExactlyOnceWith(f.owner);
  expect(existsSync(join(f.dir, 'device.json'))).toBe(false);
  expect(resumed.connection()).toBeNull();
  expect(f.calls.filter((r) => r === '/v2/keys')).toHaveLength(1);
  await expectFreshKeys(resumed, f.request);
});

it('one unreachable removal does not block the next, and no_access ends retries', async ({
  onTestFinished,
}) => {
  const f = await fixture();
  onTestFinished(f.close);
  await f.identity.close();
  const db = openPrivateDatabase(f.dir, 'removals.sqlite', 'engine removals');
  const second = randomUUID();
  for (const id of [f.machine, second])
    db.prepare('INSERT INTO removals VALUES(?,?,?)').run(origin, id, 'a.b.c');
  db.close();
  const calls: string[] = [];
  vi.stubGlobal('fetch', async (_url: URL, init: RequestInit) => {
    const { device } = JSON.parse(String(init.body));
    calls.push(device);
    return Response.json({
      ok: false,
      error: calls.length === 1 ? 'cloud_unreachable' : 'no_access',
    });
  });
  vi.useFakeTimers();
  onTestFinished(() => {
    vi.useRealTimers();
  });
  const next = f.make();
  onTestFinished(() => next.close());
  await next.start();
  await vi.advanceTimersByTimeAsync(60000);
  expect(calls).toEqual([f.machine, second, f.machine]);
  expect(await next.handle('network.state', {})).toEqual({
    ok: true,
    value: { state: 'signed_out' },
  });
});

async function expectFreshKeys(
  identity: ReturnType<typeof createNetworkIdentity>,
  request: { sign: unknown; encrypt: unknown },
) {
  const result = await identity.handle('network.state', { prepare: true });
  expect(result).toMatchObject({
    ok: true,
    value: {
      state: 'signed_out',
      engine: { sign: expect.any(Object), encrypt: expect.any(Object) },
    },
  });
  expect(result).not.toMatchObject({ value: { engine: { sign: request.sign } } });
  expect(result).not.toMatchObject({ value: { engine: { encrypt: request.encrypt } } });
}

it('retries local cleanup after key import fails and blocks joining until erasure', async ({
  onTestFinished,
}) => {
  const f = await fixture();
  onTestFinished(f.close);
  await f.identity.handle('network.adopt', { origin, certificate: f.certificate });
  const failure = vi.spyOn(crypto.subtle, 'importKey').mockRejectedValueOnce(Error('unavailable'));
  onTestFinished(() => {
    failure.mockRestore();
  });
  expect(await f.identity.handle('network.leave', {})).toMatchObject({ ok: false });
  expect(f.identity.connection()).toBeNull();
  expect(await f.identity.handle('network.state', { prepare: true })).toEqual({
    ok: true,
    value: { state: 'refused', reason: 'identity_storage' },
  });
  expect(await f.identity.handle('network.join', { origin })).toMatchObject({ ok: false });
  await vi.waitFor(() => expect(existsSync(join(f.dir, 'device.json'))).toBe(false), {
    timeout: 3000,
  });
  await expectFreshKeys(f.identity, f.request);
});

it('allows fresh keys during a stalled removal and aborts the request on close', async ({
  onTestFinished,
}) => {
  const f = await fixture();
  onTestFinished(f.close);
  await f.identity.handle('network.adopt', { origin, certificate: f.certificate });
  let signal: AbortSignal | undefined;
  vi.stubGlobal(
    'fetch',
    (_url: URL, init: RequestInit) =>
      new Promise((_resolve, reject) => {
        if (!init.signal) throw Error('Missing abort signal');
        signal = init.signal;
        signal.addEventListener('abort', () => reject(signal?.reason), { once: true });
      }),
  );
  expect(await f.identity.handle('network.leave', {})).toMatchObject({ ok: true });
  expect(existsSync(join(f.dir, 'device.json'))).toBe(false);
  expect(f.identity.keepingAlive()).toBe(true);
  await expectFreshKeys(f.identity, f.request);
  expect(signal?.aborted).toBe(false);
  const now = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 86400001);
  try {
    expect(f.identity.keepingAlive()).toBe(false);
  } finally {
    now.mockRestore();
  }
  await f.identity.close();
  expect(signal?.aborted).toBe(true);
});

it('does not restore a certificate while restart cleanup waits for key access', async ({
  onTestFinished,
}) => {
  const f = await fixture();
  onTestFinished(f.close);
  await f.identity.handle('network.adopt', { origin, certificate: f.certificate });
  await f.identity.close();
  const db = openPrivateDatabase(f.dir, 'removals.sqlite', 'engine removals');
  db.prepare('INSERT INTO removals(origin,device) VALUES(?,?)').run(origin, f.machine);
  db.close();
  const resumed = f.make();
  onTestFinished(() => resumed.close());
  f.calls.length = 0;
  const failure = vi.spyOn(crypto.subtle, 'importKey').mockRejectedValueOnce(Error('unavailable'));
  onTestFinished(() => {
    failure.mockRestore();
  });
  await expect(resumed.start()).rejects.toThrow('unavailable');
  expect(resumed.connection()).toBeNull();
  expect(f.calls).toEqual([]);
  expect(await resumed.handle('network.join', { origin })).toMatchObject({ ok: false });
  await vi.waitFor(() => expect(existsSync(join(f.dir, 'device.json'))).toBe(false), {
    timeout: 3000,
  });
  expect(f.calls).not.toContain('/v2/keys');
  await expectFreshKeys(resumed, f.request);
});

it('uninstall waits for the first pending delivery after startup', async ({ onTestFinished }) => {
  const f = await fixture();
  onTestFinished(f.close);
  await f.identity.close();
  const db = openPrivateDatabase(f.dir, 'removals.sqlite', 'engine removals');
  db.prepare('INSERT INTO removals VALUES(?,?,?)').run(origin, f.machine, 'a.b.c');
  db.close();
  const reply = Promise.withResolvers<Response>();
  const send = vi.fn(() => reply.promise);
  vi.stubGlobal('fetch', send);
  const resumed = f.make();
  onTestFinished(() => resumed.close());
  await resumed.start();
  expect(send).toHaveBeenCalledOnce();
  const finished = vi.fn();
  const leave = resumed.handle('network.leave', { waitForCloud: true })?.then(finished);
  await vi.waitFor(async () =>
    expect(await resumed.handle('network.state', {})).toMatchObject({
      value: { removalPending: true },
    }),
  );
  expect(finished).not.toHaveBeenCalled();
  reply.resolve(Response.json({ ok: true, value: {} }));
  await leave;
  expect(finished).toHaveBeenCalledWith({ ok: true, value: undefined });
  expect(resumed.keepingAlive()).toBe(false);
});

it('wakes the peer after sleep even on the same network and stops watching on detach', async ({
  onTestFinished,
}) => {
  const f = await fixture();
  onTestFinished(f.close);
  await f.identity.handle('network.adopt', { origin, certificate: f.certificate }, 1);
  const connection = f.identity.connection();
  if (!connection) throw Error('No connection');
  vi.useFakeTimers();
  try {
    const wake = vi.fn();
    const detach = connection.onNetworkChange(wake);
    vi.advanceTimersByTime(4000);
    expect(wake).not.toHaveBeenCalled();
    vi.setSystemTime(Date.now() + 300000);
    vi.advanceTimersByTime(2000);
    expect(wake).toHaveBeenCalledOnce();
    detach();
    vi.setSystemTime(Date.now() + 300000);
    vi.advanceTimersByTime(2000);
    expect(wake).toHaveBeenCalledOnce();
  } finally {
    vi.useRealTimers();
  }
});
it('uses only its own relay admission to bypass HTTP backoff', async ({ onTestFinished }) => {
  const f = await fixture();
  onTestFinished(f.close);
  await f.identity.handle('network.adopt', { origin, certificate: f.certificate }, 1);
  const connection = f.identity.connection();
  if (!connection) throw Error('No connection');
  const fetcher = vi.fn(async (input: RequestInfo | URL) => {
    if (String(input).endsWith('/challenges')) throw Error('offline');
    return Response.json({ ok: true, value: {} });
  });
  vi.stubGlobal('fetch', fetcher);
  const call = () =>
    connection.cloud.call('POST engine-activity', {
      body: { id: randomUUID(), session: 'abc', who: f.owner, what: 'control-given' },
    });
  expect((await call()).ok).toBe(false);
  const fresh = {
    device: f.machine,
    person: f.owner,
    token: 'a'.repeat(43),
    expiresAt: Date.now() + 300000,
  };
  connection.onRelayOnline({ ...fresh, device: randomUUID() });
  connection.onRelayOnline({ ...fresh, person: randomUUID() });
  connection.onRelayOnline({ ...fresh, expiresAt: Date.now() });
  expect((await call()).ok).toBe(false);
  expect(fetcher).toHaveBeenCalledOnce();
  connection.onRelayOnline(fresh);
  expect((await call()).ok).toBe(true);
  expect(fetcher).toHaveBeenCalledTimes(2);
});

it('wakes on a changed address but ignores link-local addresses and empty interfaces', async ({
  onTestFinished,
}) => {
  const f = await fixture();
  onTestFinished(f.close);
  await f.identity.handle('network.adopt', { origin, certificate: f.certificate }, 1);
  const connection = f.identity.connection();
  if (!connection) throw Error('No connection');
  const interfaces = vi.mocked(networkInterfaces);
  const address = (address: string) => ({
    address,
    internal: false,
    mac: '00:00:00:00:00:00',
    netmask: '255.255.255.0',
    cidr: null,
    ...(address.includes(':')
      ? { family: 'IPv6' as const, scopeid: 0 }
      : { family: 'IPv4' as const }),
  });
  vi.useFakeTimers();
  try {
    interfaces.mockReturnValue({ wifi: [address('192.0.2.1')] });
    const wake = vi.fn();
    const detach = connection.onNetworkChange(wake);
    interfaces.mockReturnValue({ wifi: [address('192.0.2.2')] });
    vi.advanceTimersByTime(2000);
    expect(wake).toHaveBeenCalledOnce();
    interfaces.mockReturnValue({
      wifi: [address('192.0.2.2')],
      down: undefined,
      bridge: [address('169.254.1.1'), address('fe80::1'), address('FEBF::2')],
    });
    vi.advanceTimersByTime(8000);
    expect(wake).toHaveBeenCalledOnce();
    detach();
  } finally {
    interfaces.mockReset();
    vi.useRealTimers();
  }
});

it('cancels a pending HTTP admission and releases its callers when the relay succeeds', async ({
  onTestFinished,
}) => {
  const f = await fixture();
  onTestFinished(f.close);
  await f.identity.handle('network.adopt', { origin, certificate: f.certificate }, 1);
  const connection = f.identity.connection();
  if (!connection) throw Error('No connection');
  const started = Promise.withResolvers<AbortSignal>();
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input).endsWith('/challenges') && init?.signal) {
      started.resolve(init.signal);
      return new Promise<Response>((_, reject) =>
        init.signal?.addEventListener('abort', () => reject(Error('cancelled')), { once: true }),
      );
    }
    return Response.json({ ok: true, value: {} });
  });
  const call = connection.cloud.call('POST engine-activity', {
    body: { id: randomUUID(), session: 'abc', who: f.owner, what: 'control-given' },
  });
  const signal = await started.promise;
  connection.onRelayOnline({
    device: f.machine,
    person: f.owner,
    token: 'a'.repeat(43),
    expiresAt: Date.now() + 300000,
  });
  expect(signal.aborted).toBe(true);
  expect((await call).ok).toBe(true);
});

it.for(['json', 'key', 'mode', 'unreadable', 'locked', 'exclusive', 'write'])(
  'finishes local sign-out and warns with %s damage or storage failure',
  async (mode, { onTestFinished }) => {
    const f = await fixture();
    onTestFinished(f.close);
    await f.identity.handle('network.adopt', { origin, certificate: f.certificate });
    const file = join(f.dir, 'device.json');
    const db = openPrivateDatabase(f.dir, 'removals.sqlite', 'engine removals');
    onTestFinished(() => db.close());
    if (mode === 'json') writeFileSync(file, '{');
    if (mode === 'key') {
      const saved = JSON.parse(readFileSync(file, 'utf8'));
      saved.sign.d = 'A'.repeat(43);
      writeFileSync(file, JSON.stringify(saved));
    }
    if (mode === 'mode') chmodSync(file, 0o644);
    if (mode === 'unreadable') chmodSync(file, 0o000);
    if (mode === 'locked') db.exec('BEGIN IMMEDIATE');
    if (mode === 'exclusive') db.exec('BEGIN EXCLUSIVE');
    if (mode === 'write')
      db.exec(
        "CREATE TRIGGER no_space BEFORE UPDATE ON removals BEGIN SELECT RAISE(ABORT,'write failed'); END",
      );
    expect(await f.identity.handle('network.leave', { waitForCloud: true })).toMatchObject({
      ok: true,
    });
    if (mode === 'locked' || mode === 'exclusive') db.exec('ROLLBACK');
    expect(existsSync(file)).toBe(false);
    expect(await f.identity.handle('network.state', {})).toMatchObject({
      ok: true,
      value: { state: 'signed_out', removalFailed: true },
    });
    expect(f.identity.connection()).toBeNull();
    expect(f.identity.keepingAlive()).toBe(false);
    expect(db.prepare('SELECT device FROM removals').all()).toEqual([]);
    await expectFreshKeys(f.identity, f.request);
  },
);

it.for(['json', 'key', 'mode', 'unreadable', 'hard link'])(
  'clears %s key damage before serving a new enrollment after restart',
  async (mode, { onTestFinished }) => {
    const f = await fixture();
    onTestFinished(f.close);
    await f.identity.handle('network.adopt', { origin, certificate: f.certificate });
    await f.identity.close();
    const file = join(f.dir, 'device.json');
    if (mode === 'json') writeFileSync(file, '{');
    if (mode === 'key') {
      const saved = JSON.parse(readFileSync(file, 'utf8'));
      saved.sign.d = 'A'.repeat(43);
      writeFileSync(file, JSON.stringify(saved));
    }
    if (mode === 'mode') chmodSync(file, 0o644);
    if (mode === 'unreadable') chmodSync(file, 0o000);
    if (mode === 'hard link') linkSync(file, join(f.dir, 'device.backup'));
    f.calls.length = 0;
    const resumed = f.make();
    onTestFinished(() => resumed.close());
    const started = await resumed.start().then(
      () => true,
      () => false,
    );
    expect(started).toBe(true);
    expect(resumed.state()).toMatchObject({ state: 'signed_out', removalFailed: true });
    expect(f.leaving).toHaveBeenCalledOnce();
    expect(existsSync(file)).toBe(false);
    expect(f.calls).toEqual([]);
    await expectFreshKeys(resumed, f.request);
    expect(await resumed.handle('network.join', { origin })).toMatchObject({ ok: true });
  },
);

function watchStore() {
  const create = stores.createEngineKeyStore;
  return vi.spyOn(stores, 'createEngineKeyStore').mockImplementation((dir) => {
    const store = create(dir);
    return {
      ...store,
      clear: vi.fn(store.clear),
      bind: vi.fn(store.bind),
      load: vi.fn(store.load),
      membership: vi.fn(store.membership),
    };
  });
}

it('does not erase keys or the Library on a temporary read failure at startup', async ({
  onTestFinished,
}) => {
  const spy = watchStore();
  onTestFinished(() => {
    spy.mockRestore();
  });
  const f = await fixture();
  onTestFinished(f.close);
  await f.identity.handle('network.adopt', { origin, certificate: f.certificate });
  await f.identity.close();
  const resumed = f.make();
  onTestFinished(() => resumed.close());
  const store = spy.mock.results[1].value;
  store.membership.mockImplementationOnce(() => {
    throw Object.assign(Error('too many files'), { code: 'EMFILE' });
  });
  const starting = resumed.start();
  expect(resumed.state()).toMatchObject({ state: 'refused', reason: 'identity_storage' });
  expect(store.clear).not.toHaveBeenCalled();
  expect(f.leaving).not.toHaveBeenCalled();
  expect(existsSync(join(f.dir, 'device.json'))).toBe(true);
  await starting;
  expect(resumed.state()).toMatchObject({ state: 'connected', machine: f.machine });
});

it('retries a permission-denied read at startup and restores readable keys', async ({
  onTestFinished,
}) => {
  const spy = watchStore();
  onTestFinished(() => {
    spy.mockRestore();
  });
  const f = await fixture();
  onTestFinished(f.close);
  await f.identity.handle('network.adopt', { origin, certificate: f.certificate });
  await f.identity.close();
  const resumed = f.make();
  onTestFinished(() => resumed.close());
  const store = spy.mock.results[1].value;
  store.membership.mockImplementationOnce(() => {
    throw new stores.UnreadableDeviceKeys('File access denied');
  });
  await resumed.start();
  expect(store.membership).toHaveBeenCalledTimes(2);
  expect(store.clear).not.toHaveBeenCalled();
  expect(f.leaving).not.toHaveBeenCalled();
  expect(resumed.state()).toMatchObject({ state: 'connected', machine: f.machine });
});
it.for([true, false])(
  'blocks join during failed erasure, then retries for remove=%s',
  async (remove, { onTestFinished }) => {
    const spy = watchStore();
    onTestFinished(() => {
      spy.mockRestore();
    });
    const f = await fixture();
    onTestFinished(f.close);
    await f.identity.handle('network.adopt', { origin, certificate: f.certificate });
    const store = spy.mock.results[0].value;
    store.clear.mockRejectedValueOnce(Object.assign(Error('busy'), { code: 'EBUSY' }));
    const atSend: boolean[] = [];
    vi.stubGlobal('fetch', async () => {
      atSend.push(existsSync(join(f.dir, 'device.json')));
      throw Error('offline');
    });
    await expect(f.identity.leave(remove)).rejects.toThrow('busy');
    expect(f.identity.state()).toMatchObject({ state: 'refused', reason: 'identity_storage' });
    expect(await f.identity.handle('network.join', { origin })).toEqual({
      ok: false,
      error: 'no_access',
    });
    expect(await f.identity.join(origin)).toEqual({ ok: false, error: 'no_access' });
    expect(atSend).toEqual([]);
    await vi.waitFor(() => expect(store.clear).toHaveBeenCalledTimes(2), { timeout: 3000 });
    expect(existsSync(join(f.dir, 'device.json'))).toBe(false);
    expect(atSend).toEqual(remove ? [false] : []);
    await expectFreshKeys(f.identity, f.request);
  },
);
it('waits for an in-progress enrollment write and removes that device before allowing a new join', async ({
  onTestFinished,
}) => {
  const spy = watchStore();
  onTestFinished(() => {
    spy.mockRestore();
  });
  const f = await fixture();
  onTestFinished(f.close);
  const store = spy.mock.results[0].value;
  const started = Promise.withResolvers<void>(),
    resume = Promise.withResolvers<void>();
  const bind = store.bind.getMockImplementation();
  store.bind.mockImplementationOnce(async (...args: Parameters<typeof store.bind>) => {
    started.resolve();
    await resume.promise;
    await bind(...args);
  });
  const adopt = f.identity.handle('network.adopt', { origin, certificate: f.certificate });
  await started.promise;
  const leave = f.identity.handle('network.leave', {});
  resume.resolve();
  await adopt;
  expect(await leave).toMatchObject({ ok: true });
  expect(existsSync(join(f.dir, 'device.json'))).toBe(false);
  const db = openPrivateDatabase(f.dir, 'removals.sqlite', 'engine removals');
  try {
    expect(db.prepare('SELECT device,proof FROM removals').all()).toEqual([
      { device: f.machine, proof: expect.any(String) },
    ]);
  } finally {
    db.close();
  }
});

it('cancels cleanup on close and drops an unsignable instruction after restart', async ({
  onTestFinished,
}) => {
  const spy = watchStore();
  onTestFinished(() => {
    spy.mockRestore();
  });
  const f = await fixture();
  onTestFinished(f.close);
  await f.identity.handle('network.adopt', { origin, certificate: f.certificate });
  const store = spy.mock.results[0].value;
  store.load.mockRejectedValueOnce(Object.assign(Error('busy'), { code: 'EBUSY' }));
  vi.useFakeTimers();
  onTestFinished(() => {
    vi.useRealTimers();
  });
  await expect(f.identity.leave(true)).rejects.toThrow('busy');
  await f.identity.close();
  await vi.advanceTimersByTimeAsync(3000);
  expect(store.load).toHaveBeenCalledOnce();
  const file = join(f.dir, 'device.json');
  const saved = JSON.parse(readFileSync(file, 'utf8'));
  saved.sign.d = 'A'.repeat(43);
  writeFileSync(file, JSON.stringify(saved));
  f.calls.length = 0;
  const resumed = f.make();
  onTestFinished(() => resumed.close());
  await resumed.start();
  expect(resumed.state()).toMatchObject({ state: 'signed_out', removalFailed: true });
  expect(resumed.keepingAlive()).toBe(false);
  expect(existsSync(file)).toBe(false);
  expect(f.calls).toEqual([]);
  await expectFreshKeys(resumed, f.request);
});

it('keeps a removal warning across restarts until that exact warning is acknowledged', async ({
  onTestFinished,
}) => {
  const f = await fixture();
  onTestFinished(f.close);
  const file = join(f.dir, 'device.json');
  writeFileSync(file, '{');
  expect(await f.identity.handle('network.leave', {})).toMatchObject({ ok: true });
  const seen = await f.identity.handle('network.state', {});
  expect(seen).toMatchObject({
    ok: true,
    value: { state: 'signed_out', removalFailed: true, removalWarning: expect.any(String) },
  });
  if (!seen?.ok || !seen.value || !('removalWarning' in seen.value))
    throw Error('Missing warning id');
  const removalWarning = seen.value.removalWarning;
  await f.identity.close();
  const resumed = f.make();
  onTestFinished(() => resumed.close());
  await resumed.start();
  expect(await resumed.handle('network.state', {})).toEqual(seen);
  expect(
    await resumed.handle('network.acknowledgeRemovalWarning', { id: randomUUID() }),
  ).toMatchObject({ ok: true });
  expect(await resumed.handle('network.state', {})).toEqual(seen);
  writeFileSync(file, '{', { mode: 0o600 });
  expect(await resumed.handle('network.leave', {})).toMatchObject({ ok: true });
  const newer = await resumed.handle('network.state', {});
  expect(newer).not.toEqual(seen);
  expect(
    await resumed.handle('network.acknowledgeRemovalWarning', { id: removalWarning }),
  ).toMatchObject({ ok: true });
  expect(await resumed.handle('network.state', {})).toEqual(newer);
  if (!newer?.ok || !newer.value || !('removalWarning' in newer.value))
    throw Error('Missing new warning id');
  expect(
    await resumed.handle('network.acknowledgeRemovalWarning', { id: newer.value.removalWarning }),
  ).toMatchObject({ ok: true });
  await resumed.close();
  const next = f.make();
  onTestFinished(() => next.close());
  await next.start();
  expect(await next.handle('network.state', {})).toEqual({
    ok: true,
    value: { state: 'signed_out' },
  });
});

it('still erases the keys if the removal warning cannot be saved', async ({ onTestFinished }) => {
  const f = await fixture();
  onTestFinished(f.close);
  const file = join(f.dir, 'device.json');
  writeFileSync(file, '{');
  mkdirSync(join(f.dir, 'removal-warning'), { mode: 0o700 });
  expect(await f.identity.handle('network.leave', {})).toMatchObject({ ok: true });
  expect(existsSync(file)).toBe(false);
  expect(await f.identity.handle('network.state', {})).toMatchObject({
    ok: true,
    value: { state: 'signed_out', removalFailed: true, removalWarning: expect.any(String) },
  });
});

it('ends a sign-in that is still waiting for the Cloud before replying to sign-out', async ({
  onTestFinished,
}) => {
  const f = await fixture();
  onTestFinished(f.close);
  const fetched = Promise.withResolvers<AbortSignal | null | undefined>();
  const answer = Promise.withResolvers<Response>();
  const fetcher = globalThis.fetch;
  vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) => {
    if (new URL(String(input)).pathname !== '/v2/keys') return fetcher(input, init);
    fetched.resolve(init?.signal);
    return answer.promise;
  });
  const adopt = f.identity.handle('network.adopt', { origin, certificate: f.certificate });
  const signal = await fetched.promise;
  try {
    const signedOut = vi.fn();
    void f.identity.handle('network.leave', {})?.then(signedOut);
    await vi.waitFor(() => expect(signedOut).toHaveBeenCalledWith({ ok: true, value: undefined }), {
      timeout: 500,
    });
    expect(signal?.aborted).toBe(true);
    expect(existsSync(join(f.dir, 'device.json'))).toBe(false);
    expect(await f.identity.handle('network.join', { origin })).toMatchObject({ ok: true });
  } finally {
    answer.resolve(await fetcher(origin + '/v2/keys'));
    await adopt;
  }
});

async function restarted(onTestFinished: (end: () => Promise<void>) => void) {
  const spy = watchStore();
  onTestFinished(async () => spy.mockRestore());
  const f = await fixture();
  onTestFinished(f.close);
  await f.identity.handle('network.adopt', { origin, certificate: f.certificate });
  await f.identity.close();
  const next = f.make();
  onTestFinished(() => next.close());
  f.calls.length = 0;
  const connected = { state: 'connected', machine: f.machine, person: f.owner, origin };
  return { f, next, connected, store: spy.mock.results[1].value };
}

it('a state asked before the identity is read answers with the restored one', async ({
  onTestFinished,
}) => {
  const { f, next, connected } = await restarted(onTestFinished);
  // Nothing calls start() here: an Engine that cannot reach its terminals never does.
  expect(await next.handle('network.state', {})).toEqual({ ok: true, value: connected });
  const expected = { origin, machine: f.machine, person: f.owner };
  expect(await next.handle('network.leave', { expected })).toMatchObject({ ok: true });
});

it('every reader of the state gets an answer, also beside another call', async ({
  onTestFinished,
}) => {
  const { next, connected } = await restarted(onTestFinished);
  const asked = () => next.handle('network.state', {});
  const joining = next.handle('network.join', { origin });
  const answers = await Promise.all([asked(), asked(), asked()]);
  expect(answers).toEqual(Array(3).fill({ ok: true, value: connected }));
  expect(await joining).toMatchObject({ ok: false });
});

it('a state asked during a sign-out tells how it ended', async ({ onTestFinished }) => {
  const { f, next, connected } = await restarted(onTestFinished);
  expect(await next.handle('network.state', {})).toEqual({ ok: true, value: connected });
  const expected = { origin, machine: f.machine, person: f.owner };
  const leaving = next.handle('network.leave', { expected });
  await Promise.resolve();
  expect(await next.handle('network.state', {})).toMatchObject({
    ok: true,
    value: { state: 'signed_out' },
  });
  expect(await leaving).toMatchObject({ ok: true });
});

it('answers while the Cloud is unreachable', async ({ onTestFinished }) => {
  const { next, connected } = await restarted(onTestFinished);
  vi.stubGlobal('fetch', () => new Promise(() => {}));
  void next.start();
  expect(await next.handle('network.state', {})).toEqual({ ok: true, value: connected });
});

it('an unreadable identity answers refused, not signed out', async ({ onTestFinished }) => {
  const { next, store } = await restarted(onTestFinished);
  store.membership.mockImplementation(() => {
    throw new stores.UnreadableDeviceKeys('File access denied');
  });
  const refused = { ok: true, value: { state: 'refused', reason: 'identity_storage' } };
  expect(await next.handle('network.state', {})).toEqual(refused);
  const starting = next.start();
  expect(await next.handle('network.state', {})).toEqual(refused);
  await next.close();
  await starting;
});

it('joining during the read waits for it', async ({ onTestFinished }) => {
  const f = await fixture();
  onTestFinished(f.close);
  await f.identity.close();
  // The prepared keys are saved without a certificate, so the read has something to check.
  const next = f.make();
  onTestFinished(() => next.close());
  const starting = next.start();
  expect(await next.handle('network.join', { origin })).toMatchObject({ ok: true });
  await starting;
  expect(next.state()).toMatchObject({ state: 'waiting' });
});

it('a join asked before the identity is read is decided by what is saved', async ({
  onTestFinished,
}) => {
  const { f, next, connected } = await restarted(onTestFinished);
  expect(await next.handle('network.join', { origin })).toEqual({ ok: false, error: 'no_access' });
  expect(f.calls).not.toContain('/v2/join');
  await next.start();
  expect(next.state()).toEqual(connected);
});

it('a join accepted before start is not undone by it', async ({ onTestFinished }) => {
  const f = await fixture();
  onTestFinished(f.close);
  await f.identity.close();
  const next = f.make();
  onTestFinished(() => next.close());
  expect(await next.handle('network.join', { origin })).toMatchObject({ ok: true });
  await next.start();
  expect(next.state()).toMatchObject({ state: 'waiting' });
});

it('a state asked while an interrupted sign-out is finished waits for it', async ({
  onTestFinished,
}) => {
  const { f, next } = await restarted(onTestFinished);
  const db = openPrivateDatabase(f.dir, 'removals.sqlite', 'engine removals');
  db.prepare('INSERT INTO removals(origin,device) VALUES(?,?)').run(origin, f.machine);
  db.close();
  const starting = next.start();
  expect(await next.handle('network.state', {})).toMatchObject({
    ok: true,
    value: { state: 'signed_out' },
  });
  await starting;
});

it('says which call threw, rather than only that it was invalid', async () => {
  const f = await fixture();
  writeFileSync(join(f.dir, 'device.json'), 'not keys', { mode: 0o600 });
  expect(await f.identity.handle('network.join', { origin }, 1)).toEqual({
    ok: false,
    error: 'invalid',
  });
  expect(f.failed).toHaveBeenCalledWith('network.join', expect.any(Error));
  await f.identity.close();
});
