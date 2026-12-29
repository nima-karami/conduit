import { createPrivateKey, createPublicKey, generateKeyPairSync } from 'node:crypto';
import { inspect } from 'node:util';
import {
  FRAME_LIFETIME_MS,
  type FrameKeys,
  openFrame,
  sealFrame,
  webFrameKeys,
} from '@conduit/protocol/network/seal';
import { type Opener, webOpener } from '@conduit/protocol/network/signed-encrypted';
import { importWireKey } from '@conduit/protocol/public-key';
import { compactDecrypt, flattenedVerify } from 'jose';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { nodeFrameKeys } from './frame-keys';

vi.mock('node:crypto', async (original) => {
  const real = await original<typeof import('node:crypto')>();
  return { ...real, generateKeyPairSync: vi.fn(real.generateKeyPairSync) };
});

const now = 1_800_000_000_000;
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
/** Made for this test. They open nothing else. */
const SIGN = {
  kty: 'EC',
  crv: 'P-256',
  x: '9xdDWVAz_1fNh6-9qPeOe7L8tf_FA6M78hrwQrdoUpU',
  y: 'S_CZ98P5dq1UzdEYSVzfKyvJzMi8pqnBOfLbwLUhEBY',
  d: 'Rpyir3suVDyCZUiMRDRF4ypqN1o1p9fb2k_q-Wrt6P8',
} as const;
const { d: _, ...signPublic } = SIGN;
const certificate = {
  iss: 'https://cloud.test',
  sub: id(1),
  person: id(2),
  kind: 'client',
  sign: signPublic,
  encrypt: signPublic,
  iat: now,
  exp: now + 3_600_000,
  serial: id(3),
} as const;
const header = {
  from: id(1),
  to: id(4),
  epoch: id(5),
  senderEpoch: id(6),
  sequence: 1,
  issuedAt: now,
  expiresAt: now + FRAME_LIFETIME_MS,
};

type Side = { keys: FrameKeys; encrypt: CryptoKey; opener: Opener };
const sides: Record<'web' | 'node', Side> = {} as never;
beforeAll(async () => {
  const web = webFrameKeys(
    await crypto.subtle.importKey('jwk', SIGN, { name: 'ECDSA', namedCurve: 'P-256' }, false, [
      'sign',
    ]),
  );
  for (const [name, keys] of Object.entries({ web, node: nodeFrameKeys(SIGN) })) {
    const { encrypt, opener } = await keys.connection();
    sides[name as 'web'] = { keys, encrypt: await importWireKey(encrypt, false), opener };
  }
});
const seal = (by: Side, to: Side, payload: unknown) =>
  sealFrame(header, payload, by.keys.signer, by.keys.encrypter(to.encrypt));
async function open(ciphertext: string, opener: Opener, sign: typeof signPublic = signPublic) {
  const result = await openFrame(
    ciphertext,
    {
      from: id(1),
      to: id(4),
      epoch: id(5),
      now,
      certificate: async () => ({ ok: true, value: { ...certificate, sign } }),
    },
    opener,
  );
  return result.ok ? result.value.payload : result.error;
}
const changed = (ciphertext: string, part: number, change: (bytes: Buffer) => Buffer) =>
  ciphertext
    .split('.')
    .map((text, i) =>
      i === part ? change(Buffer.from(text, 'base64url')).toString('base64url') : text,
    )
    .join('.');
const flip = (bytes: Buffer) => {
  bytes[0] ^= 1;
  return bytes;
};

const PAYLOADS = [{ t: 'ping' }, 'é✓😀\u0000\n"', { body: 'x'.repeat(64 * 1024) }];

describe.each([
  ['web', 'web'],
  ['web', 'node'],
  ['node', 'web'],
  ['node', 'node'],
] as const)('a frame that %s sealed and %s opens', (by, to) => {
  it('says the same', async () => {
    for (const payload of PAYLOADS)
      expect(await open(await seal(sides[by], sides[to], payload), sides[to].opener)).toEqual(
        payload,
      );
  });

  it('is refused once anything about it is wrong', async () => {
    const { opener } = sides[to];
    const good = await seal(sides[by], sides[to], { t: 'ping' });
    const [head] = good.split('.');
    const bad: Record<string, string> = {
      tag: changed(good, 4, flip),
      text: changed(good, 3, flip),
      nonce: changed(good, 2, flip),
      'long nonce': changed(good, 2, (bytes) => Buffer.concat([bytes, Buffer.alloc(4)])),
      'short tag': changed(good, 4, (bytes) => bytes.subarray(0, 12)),
      'wrapped key': good.replace(`${head}..`, `${head}.AAAA.`),
      header: changed(good, 0, (bytes) => Buffer.from(`${bytes} `)),
      'a point off the curve': changed(good, 0, (bytes) => {
        const value = JSON.parse(String(bytes));
        value.epk.y = value.epk.x;
        return Buffer.from(JSON.stringify(value));
      }),
      cut: good.slice(0, -30),
      'cut to four parts': good.slice(0, good.lastIndexOf('.')),
      'another connection': await seal(sides[by], sides[by === to ? other(to) : by], {}),
    };
    for (const [what, frame] of Object.entries(bad))
      expect(await open(frame, opener), what).toBe('invalid');
    const { x, y } = await crypto.subtle.exportKey('jwk', sides.web.encrypt);
    expect(await open(good, opener, { kty: 'EC', crv: 'P-256', x, y } as never)).toBe('invalid');
  });
});
const other = (side: 'web' | 'node') => (side === 'web' ? 'node' : 'web');

/** Sealed by 0.85.4 for this key, so what is on its way during an update still opens. */
const VECTOR_KEY = {
  kty: 'EC',
  crv: 'P-256',
  x: 'DvIFDGx3cpjbLno1O3w9ZvLpG5SofI4PsU-rvsvieT8',
  y: 'kO4k9TgbQUBcWzf_dq61giJbmy0pCh9z9gBFswu8iuU',
  d: 'xTQAyFhuDFvU7jJ-3Ef83EDNKmCn2nOIYnAwe3Hve5k',
};
const VECTOR =
  'eyJhbGciOiJFQ0RILUVTIiwiZW5jIjoiQTI1NkdDTSIsInR5cCI6ImNvbmR1aXQtY2hhbm5lbCtqd2UiLCJlcGsiOnsieCI6IjN6OU5wd0JMeW1xeDMtQnI0RnV6cnVyZ2t0cVFwdjhFRnZXZmUxd2kzOTQiLCJjcnYiOiJQLTI1NiIsImt0eSI6IkVDIiwieSI6IkE0UXNNZ1A4NGwxbklTMzROVTZOYmdpTEtZSndLdWF5RmlJVWZwbHhpencifX0..2W9-08NnVdtWILRz.ml0oOeKFD83Qxkoxrh8WlWE1P9Ryh9Rbj7X15XxXYOy2-Zi4sNgMYvpcoAUoMikx4OrCNGlLxODCMjtT5y_2D0ht6wqFlVjwPPOH-nez0sjBNTuRmRHr3sK-48s7nTZtajcTHOLFco5Hm3LCgxGBgdRzYuh1v2ICgRY1Ju8YnIx8TZM9xbI1xL_q_jvZkKoSVRxwCWpp8C1gXH4lEi01ZZyojyl0GbJSFONkkDLvEBA9wTHZSc3sGPgRWUCBA6MKRllS2Vjxf-WoJdscoIf-hqFbFnuoFl8EeRUibgpWQaoUDZw7RO_q_KAdqzt7dF623_qou6tfNvJkjVids1xcsgJCyiU966kqWRu5JyTq9CbTz3yTB29bOTwT7H12-P_1QRPH58o8-cFeqmp4nyrHHPRbzn3J1w_mWkGT21mrYRrKv0Qa2ZmCOM9Y0nqD8ZCNX7jb1RUOKjx9k3HYAWOjeEgVDRmvwCqUL9ovjwDlxUomqHyMsxP7R8ja4iPK.oGvHhOFmfKwOFk50TNMYZg';

/** How 0.85.4 opens a frame, kept as it was, so what this version sends still opens there. */
async function openAsReleased(ciphertext: string, key: CryptoKey) {
  const { plaintext } = await compactDecrypt(ciphertext, key, {
    keyManagementAlgorithms: ['ECDH-ES'],
    contentEncryptionAlgorithms: ['A256GCM'],
  });
  const payload = plaintext.subarray(87);
  await flattenedVerify(
    {
      protected: Buffer.from(
        '{"alg":"ES256","typ":"conduit-channel+jws","b64":false,"crit":["b64"]}',
      ).toString('base64url'),
      signature: Buffer.from(plaintext.subarray(0, 86)).toString(),
      payload,
    },
    await importWireKey(signPublic, true),
    { algorithms: ['ES256'] },
  );
  return JSON.parse(Buffer.from(payload).toString()).payload;
}
it('seals a frame that an earlier version opens', async () => {
  const reader = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, false, [
    'deriveBits',
  ]);
  const keys = nodeFrameKeys(SIGN);
  for (const payload of PAYLOADS) {
    const frame = await sealFrame(header, payload, keys.signer, keys.encrypter(reader.publicKey));
    expect(await openAsReleased(frame, reader.privateKey)).toEqual(payload);
  }
});

it('opens a frame of an earlier version, with either crypto', async () => {
  const key = await crypto.subtle.importKey(
    'jwk',
    VECTOR_KEY,
    { name: 'ECDH', namedCurve: 'P-256' },
    false,
    ['deriveBits'],
  );
  expect(await open(VECTOR, webOpener(key))).toEqual({ hello: 'é✓' });
  const { d, ...wire } = VECTOR_KEY;
  vi.mocked(generateKeyPairSync).mockReturnValueOnce({
    privateKey: createPrivateKey({ key: { ...wire, d }, format: 'jwk' }),
    publicKey: createPublicKey({ key: wire, format: 'jwk' }),
  } as never);
  const { encrypt, opener } = await nodeFrameKeys(SIGN).connection();
  expect(encrypt).toEqual(wire);
  expect(await open(VECTOR, opener)).toEqual({ hello: 'é✓' });
});

it('gives nobody a key', async () => {
  const keys = nodeFrameKeys(SIGN);
  const { encrypt, opener } = await keys.connection();
  expect(Object.keys(encrypt).sort()).toEqual(['crv', 'kty', 'x', 'y']);
  const shown = inspect(
    { ...keys, signer: keys.signer, opener, to: keys.encrypter(sides.web.encrypt) },
    { depth: 9, showHidden: true },
  );
  expect(shown).not.toMatch(/KeyObject|CryptoKey|PRIVATE/);
  expect(shown).not.toContain(SIGN.d);
  await expect(async () => opener.decrypt('a.b.c.d.e')).rejects.toThrow(/^Invalid frame$/);
  let refusal: unknown;
  try {
    nodeFrameKeys({ ...SIGN, x: 'AA' });
  } catch (error) {
    refusal = error;
  }
  expect(refusal).toBeInstanceOf(Error);
  expect(inspect(refusal, { depth: 9, showHidden: true })).not.toContain(SIGN.d);
});

it('needs no turn of the event loop', async () => {
  const { keys, encrypt, opener } = sides.node;
  let turned = false;
  setImmediate(() => {
    turned = true;
  });
  const ciphertext = await sealFrame(header, { t: 'ping' }, keys.signer, keys.encrypter(encrypt));
  expect(await open(ciphertext, opener)).toEqual({ t: 'ping' });
  expect(turned).toBe(false);
});

it('lets others have a turn while very many frames are sealed or opened', async () => {
  const { keys, encrypt, opener } = sides.node;
  const encrypter = keys.encrypter(encrypt);
  const from = (sequence: number, payload: unknown) =>
    sealFrame({ ...header, sequence }, payload, keys.signer, encrypter);
  let longest = 0;
  let last = performance.now();
  let on = true;
  const turn = () => {
    const now = performance.now();
    longest = Math.max(longest, now - last);
    last = now;
    if (on) setImmediate(turn);
  };
  setImmediate(turn);
  const frames = await Promise.all(Array.from({ length: 1500 }, (_, i) => from(i + 1, i)));
  const opened: unknown[] = [];
  let key = Infinity;
  // One sender's frames go one after another; ten senders at once don't get ten shares.
  const flood = Promise.all(
    Array.from({ length: 10 }, async (_, sender) => {
      for (let i = sender; i < frames.length; i += 10) opened.push(await open(frames[i], opener));
    }),
  );
  await new Promise<void>((resolve) => setImmediate(resolve));
  const pressed = opened.length;
  const typed = from(1, 'a key').then(async (frame) => {
    expect(await open(frame, opener)).toBe('a key');
    key = opened.length - pressed;
  });
  await Promise.all([flood, typed]);
  on = false;
  expect(opened).toHaveLength(1500);
  for (let sender = 0; sender < 10; sender++) {
    const own = opened.filter((n) => Number(n) % 10 === sender);
    expect(own).toEqual([...own].sort((a, b) => Number(a) - Number(b)));
  }
  // Within a few rounds of the ten, not behind all that waits.
  expect(key).toBeLessThan(100);
  // 8 ms and one frame on a quiet computer.
  expect(longest).toBeLessThan(100);
});
