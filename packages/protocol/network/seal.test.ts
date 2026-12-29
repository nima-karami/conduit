import { CompactEncrypt, exportJWK, FlattenedSign } from 'jose';
import { beforeAll, describe, expect, it } from 'vitest';
import type { DeviceCertificate } from './identity';
import type { NetworkResult } from './result';
import {
  createReplayGuard,
  FRAME_DELAY_MS,
  FRAME_LIFETIME_MS,
  type FrameExpectation,
  type FrameHeader,
  openFrame,
  sealFrame,
} from './seal';
import { webEncrypter, webOpener, webSigner } from './signed-encrypted';

const now = 1_800_000_000_000;
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const pair = (name: 'ECDSA' | 'ECDH') =>
  crypto.subtle.generateKey(
    { name, namedCurve: 'P-256' },
    true,
    name === 'ECDSA' ? ['sign', 'verify'] : ['deriveBits'],
  );
const jwk = async (key: CryptoKey) => {
  const { x = '', y = '' } = await exportJWK(key);
  return { kty: 'EC', crv: 'P-256', x, y } as const;
};
let sender: CryptoKeyPair;
let other: CryptoKeyPair;
let reader: CryptoKeyPair;
let certificate: DeviceCertificate;
beforeAll(async () => {
  [sender, other, reader] = await Promise.all([pair('ECDSA'), pair('ECDSA'), pair('ECDH')]);
  certificate = {
    iss: 'https://cloud.test',
    sub: id(1),
    person: id(2),
    kind: 'client',
    sign: await jwk(sender.publicKey),
    encrypt: await jwk(reader.publicKey),
    iat: now,
    exp: now + 3_600_000,
    serial: id(3),
  };
});

const header = (over: Partial<FrameHeader> = {}): FrameHeader => ({
  from: id(1),
  to: id(4),
  epoch: id(5),
  senderEpoch: id(6),
  sequence: 1,
  issuedAt: now,
  expiresAt: now + FRAME_LIFETIME_MS,
  ...over,
});
const seal = (over?: Partial<FrameHeader>, key = sender.privateKey) =>
  sealFrame(header(over), { hello: 1 }, webSigner(key), webEncrypter(reader.publicKey));
async function open(ciphertext: string, over: Partial<FrameExpectation> = {}) {
  const result = await openFrame(
    ciphertext,
    {
      from: id(1),
      to: id(4),
      epoch: id(5),
      now,
      certificate: async (): Promise<NetworkResult<DeviceCertificate>> => ({
        ok: true,
        value: certificate,
      }),
      ...over,
    },
    webOpener(reader.privateKey),
  );
  return result.ok ? result.value.payload : result.error;
}

describe('sealed frames', () => {
  it('opens for its reader', async () => {
    expect(await open(await seal())).toEqual({ hello: 1 });
  });

  it('refuses another signer, reader, sender or connection, whatever the routing part says', async () => {
    expect(await open(await seal({}, other.privateKey))).toBe('invalid');
    expect(await open(await seal({ to: id(9) }))).toBe('no_access');
    expect(await open(await seal({ from: id(9) }))).toBe('no_access');
    expect(await open(await seal({ epoch: id(9) }))).toBe('no_access');
    const wrong = { ...certificate, sub: id(9) };
    expect(
      await open(await seal(), { certificate: async () => ({ ok: true, value: wrong }) }),
    ).toBe('no_access');
  });

  it('refuses a changed ciphertext and passes on why a certificate was refused', async () => {
    const sealed = await seal();
    const at = sealed.length - 40;
    const swapped = sealed[at] === 'A' ? 'B' : 'A';
    expect(await open(sealed.slice(0, at) + swapped + sealed.slice(at + 1))).toBe('invalid');
    expect(await open(sealed, { certificate: async () => ({ ok: false, error: 'expired' }) })).toBe(
      'expired',
    );
  });

  it('a device 30 seconds ahead or behind is heard, 3 minutes is not', async () => {
    const at = (issuedAt: number) => seal({ issuedAt, expiresAt: issuedAt + FRAME_LIFETIME_MS });
    expect(await open(await at(now + 30_000))).toEqual({ hello: 1 });
    expect(await open(await at(now - 30_000))).toEqual({ hello: 1 });
    expect(await open(await at(now + 180_000))).toBe('expired');
    expect(await open(await at(now - 140_000))).toBe('expired');
    expect(await open(await at(now - 180_000))).toBe('expired');
  });

  it('refuses a frame that claims a longer life, or one that outlives its sender’s certificate', async () => {
    expect(await open(await seal({ expiresAt: now + FRAME_LIFETIME_MS + 1 }))).toBe('expired');
    const ending = { ...certificate, exp: now + 1000 };
    expect(
      await open(await seal(), { certificate: async () => ({ ok: true, value: ending }) }),
    ).toBe('expired');
  });

  it('refuses a cipher header it doesn’t know, though the key fits', async () => {
    const other = await new CompactEncrypt(new TextEncoder().encode('x'))
      .setProtectedHeader({ alg: 'ECDH-ES', enc: 'A256GCM', typ: 'conduit-mail+jwe' })
      .encrypt(reader.publicKey);
    expect(await open(other)).toBe('invalid');
    // The same content, signed and encrypted to the right key, under a header with one more field.
    const text = JSON.stringify({ header: header(), payload: 1 });
    const signature = await sign(text);
    const encrypted = (extra: object) =>
      new CompactEncrypt(new TextEncoder().encode(`${signature}.${text}`))
        .setProtectedHeader({
          alg: 'ECDH-ES',
          enc: 'A256GCM',
          typ: 'conduit-channel+jwe',
          ...extra,
        })
        .encrypt(reader.publicKey);
    expect(await open(await encrypted({}))).toBe(1);
    expect(await open(await encrypted({ cty: 'x' }))).toBe('invalid');
  });
});

async function sign(text: string) {
  const { signature } = await new FlattenedSign(new TextEncoder().encode(text))
    .setProtectedHeader({ alg: 'ES256', typ: 'conduit-channel+jws', b64: false, crit: ['b64'] })
    .sign(sender.privateKey);
  return signature;
}

describe('the replay guard', () => {
  it('refuses a repeated or older frame for as long as its age would still be accepted', async () => {
    const replay = createReplayGuard();
    // Sent by a clock two minutes ahead: the longest a frame can stay acceptable.
    const issuedAt = now + 120_000;
    const late = header({ sequence: 2, issuedAt, expiresAt: issuedAt + FRAME_LIFETIME_MS });
    expect(replay.accept(late, now)).toBe(true);
    expect(replay.accept(late, now)).toBe(false);
    expect(replay.accept(header({ sequence: 1 }), now)).toBe(false);
    const last = issuedAt + FRAME_DELAY_MS + 120_000 - 1;
    // Another device's traffic is what makes the guard forget old entries.
    replay.accept(header({ from: id(8) }), last);
    expect(replay.accept(late, last)).toBe(false);
    expect(await open(await seal(late), { now: last })).toEqual({ hello: 1 });
  });

  it('has room for 4,096 connections and refuses a new one instead of forgetting', () => {
    const replay = createReplayGuard();
    const from = (n: number) => header({ senderEpoch: id(100 + n) });
    for (let n = 0; n < 4096; n++) replay.accept(from(n), now);
    expect(replay.accept(from(4096), now)).toBe(false);
    expect(replay.accept(from(0), now)).toBe(false);
    expect(replay.accept(header({ senderEpoch: id(100), sequence: 2 }), now)).toBe(true);
  });
});
