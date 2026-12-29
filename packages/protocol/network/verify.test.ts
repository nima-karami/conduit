import { calculateJwkThumbprint, exportJWK } from 'jose';
import { beforeAll, describe, expect, it } from 'vitest';
import { SNAPSHOT_TYPE } from './access';
import {
  CERTIFICATE_LIFETIME_MS,
  CERTIFICATE_TYPE,
  type CloudKeys,
  PROOF_TYPE,
  publicJwk,
} from './identity';
import {
  signJws,
  signRegistration,
  verifyAccessSnapshot,
  verifyChallengeProof,
  verifyDeviceCertificate,
  verifyRegistration,
} from './verify';

const issuer = 'https://cloud.test';
const now = 1_800_000_000_000;
const skew = 120_000;
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

async function pair(name: 'ECDSA' | 'ECDH') {
  const keys = await crypto.subtle.generateKey(
    { name, namedCurve: 'P-256' },
    true,
    name === 'ECDSA' ? ['sign', 'verify'] : ['deriveBits'],
  );
  const { x = '', y = '' } = await exportJWK(keys.publicKey);
  return { key: keys.privateKey, jwk: { kty: 'EC', crv: 'P-256', x, y } as const };
}
type Pair = Awaited<ReturnType<typeof pair>>;
let cloud: Pair & { kid: string };
let stranger: Pair;
let sign: Pair;
let encrypt: Pair;
let keys: CloudKeys;
beforeAll(async () => {
  const made = await Promise.all([pair('ECDSA'), pair('ECDSA'), pair('ECDSA'), pair('ECDH')]);
  cloud = { ...made[0], kid: await calculateJwkThumbprint(made[0].jwk) };
  [, stranger, sign, encrypt] = made;
  keys = { keys: [{ ...cloud.jwk, kid: cloud.kid }] };
});

/** The signature is over the exact text, so changing any character of the payload must break it. */
function tamper(jws: string) {
  const [header, payload, signature] = jws.split('.');
  const swapped = payload[20] === 'A' ? 'B' : 'A';
  return [header, payload.slice(0, 20) + swapped + payload.slice(21), signature].join('.');
}

describe('verifyDeviceCertificate', () => {
  const fields = () => ({
    iss: issuer,
    sub: id(1),
    person: id(2),
    kind: 'client',
    sign: sign.jwk,
    encrypt: encrypt.jwk,
    iat: now,
    exp: now + CERTIFICATE_LIFETIME_MS,
    serial: id(3),
  });
  const issue = (over: object = {}, type = CERTIFICATE_TYPE, by = cloud.key, kid = cloud.kid) =>
    signJws({ ...fields(), ...over }, type, by, kid);
  const check = async (jws: string, over: object = {}) => {
    const result = await verifyDeviceCertificate(jws, keys, { issuer, now, skew, ...over });
    return result.ok ? 'ok' : result.error;
  };

  it('accepts the certificate the Cloud signed and returns what it says', async () => {
    const jws = await issue();
    expect(await verifyDeviceCertificate(jws, keys, { issuer, now, skew })).toEqual({
      ok: true,
      value: fields(),
    });
    expect(await check(jws, { device: id(1), person: id(2) })).toBe('ok');
  });

  it('refuses a certificate for another person, another device or from another issuer', async () => {
    const jws = await issue();
    expect(await check(jws, { person: id(9) })).toBe('no_access');
    expect(await check(jws, { device: id(9) })).toBe('no_access');
    expect(await check(await issue({ iss: 'https://other.test' }))).toBe('no_access');
  });

  it('refuses a key the Cloud does not publish, a borrowed key id and a changed payload', async () => {
    const strangerId = await calculateJwkThumbprint(stranger.jwk);
    expect(await check(await issue({}, CERTIFICATE_TYPE, stranger.key, strangerId))).toBe(
      'invalid',
    );
    expect(await check(await issue({}, CERTIFICATE_TYPE, stranger.key))).toBe('invalid');
    expect(await check(tamper(await issue()))).toBe('invalid');
  });

  it('refuses another kind of signed document, an extra field and one key for two uses', async () => {
    expect(await check(await issue({}, SNAPSHOT_TYPE))).toBe('invalid');
    expect(await check(await issue({ admin: true }))).toBe('invalid');
    expect(await check(await issue({ encrypt: sign.jwk }))).toBe('invalid');
  });

  it.each(['none', 'HS256', 'ES384', 'RS256'])('refuses the algorithm %s', async (alg) => {
    const [, payload, signature] = (await issue()).split('.');
    const header = btoa(JSON.stringify({ alg, typ: CERTIFICATE_TYPE, kid: cloud.kid }))
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '');
    expect(await check([header, payload, signature].join('.'))).toBe('invalid');
    expect(await check(`${header}.${payload}.`)).toBe('invalid');
  });

  it('allows a certificate signed a moment ago by a clock ahead of this one', async () => {
    const at = (iat: number) => issue({ iat, exp: iat + CERTIFICATE_LIFETIME_MS });
    expect(await check(await at(now + 30_000))).toBe('ok');
    expect(await check(await at(now + 180_000))).toBe('expired');
  });

  it('refuses one that has ended or claims to last longer than a day', async () => {
    expect(await check(await issue({ iat: now - 10, exp: now }))).toBe('expired');
    expect(await check(await issue({ exp: now + CERTIFICATE_LIFETIME_MS + 1 }))).toBe('expired');
  });
});

describe('verifyAccessSnapshot', () => {
  const fields = {
    iss: issuer,
    engine: id(1),
    owner: id(2),
    revision: 4,
    grants: [],
    spaces: [],
    ownDevices: [id(5)],
    revokedDevices: [id(6)],
    issuedAt: now,
  };
  const issue = (over: object = {}, type = SNAPSHOT_TYPE) =>
    signJws({ ...fields, ...over }, type, cloud.key, cloud.kid);

  it('accepts this engine’s snapshot', async () => {
    const result = await verifyAccessSnapshot(await issue(), keys, { issuer, engine: id(1) });
    expect(result).toEqual({ ok: true, value: fields });
  });

  it('a snapshot with 5,000 grants verifies', async () => {
    const grants = Array.from({ length: 5000 }, (_, n) => ({
      id: id(n),
      network: id(1),
      to: id(2),
      on: { kind: 'session', machine: id(1), session: 's'.repeat(32) },
      level: 'control',
      agentsToo: true,
      by: id(3),
      at: now,
    }));
    const jws = await issue({ grants });
    expect(jws.length).toBeGreaterThan(1024 * 1024);
    const result = await verifyAccessSnapshot(jws, keys, { issuer, engine: id(1) });
    expect(result.ok && result.value.grants).toHaveLength(5000);
  });

  it('refuses another engine’s, another issuer’s, a changed one and a certificate in its place', async () => {
    const check = (jws: string) => verifyAccessSnapshot(jws, keys, { issuer, engine: id(1) });
    expect(await check(await issue({ engine: id(9) }))).toEqual({ ok: false, error: 'no_access' });
    expect(await check(await issue({ iss: 'https://other.test' }))).toEqual({
      ok: false,
      error: 'no_access',
    });
    expect(await check(tamper(await issue()))).toEqual({ ok: false, error: 'invalid' });
    expect(await check(await issue({}, CERTIFICATE_TYPE))).toEqual({ ok: false, error: 'invalid' });
  });
});

describe('verifyChallengeProof', () => {
  const expected = {
    challenge: id(1),
    nonce: 'n'.repeat(43),
    device: id(2),
    origin: issuer,
    use: 'admission' as const,
  };
  const refused = { ok: false, error: 'no_access' };
  const prove = (over: object = {}, type = PROOF_TYPE, by = sign.key, kid?: string) =>
    signJws({ ...expected, ...over }, type, by, kid);
  const check = async (jws: string) => verifyChallengeProof(jws, sign.jwk, expected);

  it('accepts the device’s own proof', async () => {
    expect(await check(await prove())).toEqual({ ok: true, value: undefined });
  });

  it.each([
    ['challenge', { challenge: id(9) }],
    ['nonce', { nonce: 'm'.repeat(43) }],
    ['device', { device: id(9) }],
    ['origin', { origin: 'https://other.test' }],
    ['use', { use: 'certificate' }],
    ['extra field', { admin: true }],
  ])('refuses another %s', async (_, over) => {
    expect(await check(await prove(over))).toEqual(refused);
  });

  it('refuses another key, another type, an extra header field, a changed payload and no JWS at all', async () => {
    expect(await check(await prove({}, PROOF_TYPE, stranger.key))).toEqual(refused);
    expect(await check(await prove({}, CERTIFICATE_TYPE))).toEqual(refused);
    expect(await check(await prove({}, PROOF_TYPE, sign.key, 'k'))).toEqual(refused);
    expect(await check(tamper(await prove()))).toEqual(refused);
    expect(await check('not a proof')).toEqual(refused);
  });
});

describe('verifyRegistration', () => {
  const ask = async (over: { by?: Pair; origin?: string; at?: number } = {}) => ({
    sign: sign.jwk,
    encrypt: encrypt.jwk,
    proof: await signRegistration(
      { signKey: (over.by ?? sign).key, encrypt: encrypt.jwk },
      over.origin ?? issuer,
      over.at ?? now,
    ),
  });
  const check = async (request: Awaited<ReturnType<typeof ask>>) =>
    (await verifyRegistration(request, { origin: issuer, now, skew })).ok;

  it('accepts a device that holds the key it sends', async () => {
    expect(await check(await ask())).toBe(true);
  });
  it('refuses a key signed for by someone else, another encryption key, another server and an old proof', async () => {
    expect(await check(await ask({ by: stranger }))).toBe(false);
    expect(await check({ ...(await ask()), encrypt: stranger.jwk })).toBe(false);
    expect(await check(await ask({ origin: 'https://other.test' }))).toBe(false);
    expect(await check(await ask({ at: now - skew - 1 }))).toBe(false);
    expect(await check(await ask({ at: now + skew + 1 }))).toBe(false);
  });
  it('one key has one spelling', () => {
    const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
    const last = letters.indexOf(sign.jwk.x[42]);
    const respelled = sign.jwk.x.slice(0, 42) + letters[last + 1];
    expect(publicJwk.safeParse(sign.jwk).success).toBe(true);
    expect(publicJwk.safeParse({ ...sign.jwk, x: respelled }).success).toBe(false);
  });
});
