import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { exportJWK } from 'jose';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChannelClosed } from './channel';
import { createCloudCaller, requestAdmission } from './cloud-caller';
import { verifyChallengeProof } from './verify';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
type Seen = { method?: string; url?: string; headers: IncomingMessage['headers']; body: string };

let origin: string;
let seen: Seen[];
let answer: (seen: Seen, res: ServerResponse) => void;
let close: () => Promise<void>;
const json = (res: ServerResponse, value: unknown, status = 200) => {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(value));
};
beforeEach(async () => {
  seen = [];
  answer = (_, res) => json(res, { ok: true, value: {} });
  const server = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    const { method, url, headers } = req;
    const entry = { method, url, headers, body };
    seen.push(entry);
    answer(entry, res);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  close = () =>
    new Promise((resolve) => {
      server.closeAllConnections();
      server.close(() => resolve());
    });
});
afterEach(() => {
  vi.useRealTimers();
  return close();
});
const caller = (token: string | null = 'secret') =>
  createCloudCaller({ origin, token: async () => token });

describe('createCloudCaller', () => {
  it('gives its follower the signal of each kind of call', async () => {
    const signals: unknown[] = [];
    const cloud = createCloudCaller({
      origin,
      token: async () => 'secret',
      around: (_route, call, signal) => {
        signals.push(signal);
        return call();
      },
    });
    const { signal } = new AbortController();
    await cloud.call('GET directory', { signal });
    await cloud.library(id(1), 'GET current', { signal });
    await cloud.call('GET directory');
    expect(signals).toEqual([signal, signal, undefined]);
  });

  it('fills the path, sends the body and returns the checked value', async () => {
    const space = { id: id(1), network: id(2), name: 'Site', owner: id(3), people: [] };
    answer = (_, res) => json(res, { ok: true, value: space });
    const result = await caller().call('PATCH spaces/:id', {
      params: { id: id(1) },
      body: { name: 'Site' },
    });
    expect(result).toEqual({ ok: true, value: space });
    expect(seen[0]).toMatchObject({
      method: 'PATCH',
      url: `/v2/spaces/${id(1)}`,
      body: '{"name":"Site"}',
    });
    expect(seen[0].headers.authorization).toBe('Bearer secret');
  });

  it('escapes a path value, so it can’t reach another route', async () => {
    await caller().call('DELETE passkeys/:id', { params: { id: '../account?x' } });
    expect(seen[0].url).toBe('/v2/passkeys/..%2Faccount%3Fx');
  });

  it('refuses a path value that would shorten the path', async () => {
    for (const value of ['..', '.', ''])
      expect(await caller().call('DELETE passkeys/:id', { params: { id: value } })).toEqual({
        ok: false,
        error: 'invalid',
      });
    expect(seen).toHaveLength(0);
  });

  it('refuses a body the route doesn’t take, without calling', async () => {
    const result = await caller().call('PATCH account', { body: { name: '' } });
    expect(result).toEqual({ ok: false, error: 'invalid' });
    expect(seen).toHaveLength(0);
  });

  it('refuses an answer the route doesn’t give', async () => {
    answer = (_, res) => json(res, { ok: true, value: { ok: true, extra: 1 } });
    expect(await caller().call('GET health')).toEqual({ ok: false, error: 'invalid' });
  });

  it('passes on a refusal with its details', async () => {
    const refusal = { ok: false, error: 'conflict', retryAt: 5, current: { name: 'newer' } };
    answer = (_, res) => json(res, refusal, 409);
    expect(await caller().call('GET directory')).toEqual(refusal);
  });

  it('sends no token where anyone may call, or when the browser’s cookie is used', async () => {
    answer = (_, res) => json(res, { ok: false, error: 'signed_out' }, 401);
    await caller().call('GET keys');
    await caller(null).call('GET directory');
    expect(seen.map((entry) => entry.headers.authorization)).toEqual([undefined, undefined]);
  });

  describe('when the Cloud refuses the token', () => {
    /** The Cloud as it is: a token that has ended is refused before anything is done. */
    function admits(valid: string) {
      const done: string[] = [];
      answer = ({ headers, body }, res) => {
        if (headers.authorization !== `Bearer ${valid}`)
          return json(res, { ok: false, error: 'signed_out' }, 401);
        done.push(body);
        json(res, { ok: true, value: {} });
      };
      return done;
    }
    const target = { params: { id: id(1) } };
    it('gets another one and does the call once', async () => {
      const done = admits('new');
      const token = vi.fn(async (refused?: string) => (refused ? 'new' : 'old'));
      const cloud = createCloudCaller({ origin, token });
      expect(await cloud.call('DELETE devices/:id', target)).toMatchObject({ ok: true });
      expect(token.mock.calls).toEqual([[undefined], ['old']]);
      expect(seen).toHaveLength(2);
      expect(done).toEqual(['{}']);
    });
    it('asks no third time', async () => {
      const done = admits('never');
      let n = 0;
      const cloud = createCloudCaller({ origin, token: async () => `token${n++}` });
      expect(await cloud.call('GET directory')).toEqual({ ok: false, error: 'signed_out' });
      expect(seen).toHaveLength(2);
      expect(done).toEqual([]);
    });
    it.each([
      ['no_access', 'signed_out'],
      ['signed_out', 'signed_out'],
      ['cloud_unreachable', 'cloud_unreachable'],
      ['timeout', 'timeout'],
    ] as const)('says, when renewing it ends with %s, %s', async (why, said) => {
      admits('new');
      const token = async (refused?: string) => {
        if (refused) throw new ChannelClosed(why);
        return 'old';
      };
      const cloud = createCloudCaller({ origin, token });
      expect(await cloud.call('GET directory')).toEqual({ ok: false, error: said });
      expect(seen).toHaveLength(1);
    });
  });

  it('calls the Library’s routes with their network and query', async () => {
    const file = { text: 'hello' };
    answer = (_, res) => json(res, { ok: true, value: file });
    const result = await caller().library(id(7), 'GET versions/:n/file', {
      params: { n: '3' },
      query: { path: 'a b/c.md' },
    });
    expect(result).toEqual({ ok: true, value: file });
    expect(seen[0].url).toBe(`/v2/library/${id(7)}/versions/3/file?path=a+b%2Fc.md`);
  });

  it('says cloud_unreachable for a dead server, a proxy’s page, a redirect and a cancelled call', async () => {
    const unreachable = { ok: false, error: 'cloud_unreachable' };
    answer = (_, res) => res.writeHead(502).end('<html>Bad gateway</html>');
    expect(await caller().call('GET health')).toEqual(unreachable);
    answer = (_, res) => res.writeHead(302, { location: '/elsewhere' }).end();
    expect(await caller().call('GET health')).toEqual(unreachable);
    expect(await caller().call('GET health', { signal: AbortSignal.abort() })).toEqual(unreachable);
    await close();
    expect(await caller().call('GET health')).toEqual(unreachable);
  });

  it('gives up on an answer that stops arriving', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const started = new Promise<void>((resolve) => {
      answer = (_, res) => {
        res.write('{"ok":');
        resolve();
      };
    });
    const result = caller().call('GET health');
    await started;
    // The headers must have been read before the shorter limit applies.
    for (let i = 0; i < 20; i++) await new Promise((resolve) => setImmediate(resolve));
    await vi.advanceTimersByTimeAsync(30_000);
    expect(await result).toEqual({ ok: false, error: 'timeout' });
  });

  it('refuses an origin that isn’t a server’s own address', () => {
    const make = (value: string) => () =>
      createCloudCaller({ origin: value, token: async () => null });
    expect(make('http://example.com')).toThrow();
    expect(make('https://example.com/path')).toThrow();
    expect(make('https://example.com')).not.toThrow();
  });
});

describe('requestAdmission', () => {
  const challenge = { id: id(1), nonce: 'n'.repeat(43), expiresAt: 10 };
  const admission = { token: 't'.repeat(43), device: id(2), person: id(3), expiresAt: 20 };

  it('obtains a fresh challenge once when both answers arrive too late', async () => {
    const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, [
      'sign',
      'verify',
    ]);
    const keys = { id: id(2), signKey: pair.privateKey, decryptKey: pair.privateKey };
    let attempts = 0;
    answer = ({ url }, res) =>
      url === '/v2/challenges'
        ? json(res, { ok: true, value: { ...challenge, id: id(++attempts) } })
        : json(res, { ok: false, error: 'expired' });
    expect(await requestAdmission(caller(null), origin, keys)).toEqual({
      ok: false,
      error: 'expired',
    });
    expect(attempts).toBe(2);
    expect(seen).toHaveLength(4);
  });
  it('proves the device’s key for this origin and returns the admission', async () => {
    const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
      'sign',
      'verify',
    ]);
    const { x = '', y = '' } = await exportJWK(pair.publicKey);
    const keys = { id: id(2), signKey: pair.privateKey, decryptKey: pair.privateKey };
    const answers: Record<string, unknown> = {
      '/v2/challenges': challenge,
      '/v2/admissions': admission,
    };
    answer = ({ url = '' }, res) => json(res, { ok: true, value: answers[url] });
    expect(await requestAdmission(caller(null), origin, keys)).toEqual({
      ok: true,
      value: admission,
    });
    expect(JSON.parse(seen[0].body)).toEqual({ device: id(2) });
    const { proof } = JSON.parse(seen[1].body);
    const expected = { challenge: id(1), nonce: challenge.nonce, device: id(2), origin };
    const jwk = { kty: 'EC', crv: 'P-256', x, y } as const;
    expect(await verifyChallengeProof(proof, jwk, { ...expected, use: 'admission' })).toEqual({
      ok: true,
      value: undefined,
    });
    answers['/v2/admissions'] = { ...admission, device: id(9) };
    expect(await requestAdmission(caller(null), origin, keys)).toEqual({
      ok: false,
      error: 'signed_out',
    });
  });
});
