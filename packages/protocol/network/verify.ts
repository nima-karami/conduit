// By their own paths: the index brings all of the library's encryption into the browser's first load.

import * as z from '@conduit/protocol/zod-mini';
import * as base64url from 'jose/base64url';
import { decodeProtectedHeader } from 'jose/decode/protected_header';
import { CompactSign } from 'jose/jws/compact/sign';
import { compactVerify } from 'jose/jws/compact/verify';
import { importWireKey, samePublicKey } from '../public-key';
import { parseStrictJson } from '../strict-json';
import { type AccessSnapshot, accessSnapshot, SNAPSHOT_TYPE } from './access';
import { CLOCK_SKEW_MS } from './channel';
import {
  ADMISSION_LIFETIME_MS,
  CERTIFICATE_LIFETIME_MS,
  CERTIFICATE_TYPE,
  type CloudKeys,
  challengeProof,
  type DeviceCertificate,
  deviceCertificate,
  PROOF_TYPE,
  type PublicJwk,
  publicJwk,
  REGISTRATION_TYPE,
  registrationProof,
} from './identity';
import { compactJws, id, type NetworkResult, SNAPSHOT_CHARS, snapshotJws, time } from './result';

const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

function parseBytes(bytes: Uint8Array, limit?: number): unknown {
  return parseStrictJson(decoder.decode(bytes), limit);
}

/** Undefined leaves the ordinary limit in place for everything but a snapshot. */
const limitFor = (type: string) => (type === SNAPSHOT_TYPE ? SNAPSHOT_CHARS : undefined);

export async function signJws(payload: unknown, type: string, key: CryptoKey, kid?: string) {
  const bytes = encoder.encode(JSON.stringify(payload));
  // Refuse to sign what a strict reader on the other side would refuse to read.
  parseBytes(bytes, limitFor(type));
  return new CompactSign(bytes)
    .setProtectedHeader({ alg: 'ES256', typ: type, ...(kid ? { kid } : {}) })
    .sign(key);
}

/** Throws unless the header is exactly what Conduit writes and the signature holds. */
async function readJws(jws: string, type: string, key: CryptoKey, kid?: string): Promise<unknown> {
  const header = parseBytes(base64url.decode(jws.split('.')[0]));
  const expected = { alg: 'ES256', typ: type, ...(kid ? { kid } : {}) };
  const names = Object.keys(header as object);
  if (
    names.length !== Object.keys(expected).length ||
    Object.entries(expected).some(
      ([field, value]) => Reflect.get(header as object, field) !== value,
    )
  )
    throw new Error('Unexpected JWS header');
  const { payload } = await compactVerify(jws, key, { algorithms: ['ES256'] });
  return parseBytes(payload, limitFor(type));
}

async function readCloudJws<T>(
  jws: string,
  type: string,
  schema: z.ZodMiniType<T>,
  keys: CloudKeys,
): Promise<T> {
  (type === SNAPSHOT_TYPE ? snapshotJws : compactJws).parse(jws);
  const { kid } = decodeProtectedHeader(jws);
  const key = keys.keys.find((candidate) => candidate.kid === kid);
  if (!key) throw new Error('Unknown Cloud key');
  const { kty, crv, x, y } = key;
  return schema.parse(
    await readJws(jws, type, await importWireKey({ kty, crv, x, y }, true), key.kid),
  );
}

export type CertificateExpectation = {
  /** The Cloud's origin. A certificate from any other issuer is refused. */
  issuer: string;
  now: number;
  /** How far ahead the Cloud's clock may be, so a certificate signed a moment ago is accepted. */
  skew: number;
  device?: string;
  person?: string;
  /** Only for sealing mail: its key still opens mail when the certificate has ended while the machine was off. */
  evenEnded?: true;
};
export async function verifyDeviceCertificate(
  jws: string,
  keys: CloudKeys,
  expected: CertificateExpectation,
): Promise<NetworkResult<DeviceCertificate>> {
  try {
    const value = await readCloudJws(jws, CERTIFICATE_TYPE, deviceCertificate, keys);
    if (
      value.iss !== expected.issuer ||
      (expected.device !== undefined && value.sub !== expected.device) ||
      (expected.person !== undefined && value.person !== expected.person)
    )
      return { ok: false, error: 'no_access' };
    if (
      (value.exp <= expected.now && !expected.evenEnded) ||
      value.iat > expected.now + expected.skew ||
      value.exp > value.iat + CERTIFICATE_LIFETIME_MS
    )
      return { ok: false, error: 'expired' };
    await Promise.all([importWireKey(value.sign, true), importWireKey(value.encrypt, false)]);
    if (samePublicKey(value.sign, value.encrypt)) return { ok: false, error: 'invalid' };
    return { ok: true, value };
  } catch {
    return { ok: false, error: 'invalid' };
  }
}

/** Age and revision are the holder's to judge: age from receipt, revision against the one it has. */
export async function verifyAccessSnapshot(
  jws: string,
  keys: CloudKeys,
  expected: { issuer: string; engine: string },
): Promise<NetworkResult<AccessSnapshot>> {
  try {
    const value = await readCloudJws(jws, SNAPSHOT_TYPE, accessSnapshot, keys);
    if (value.iss !== expected.issuer || value.engine !== expected.engine)
      return { ok: false, error: 'no_access' };
    return { ok: true, value };
  } catch {
    return { ok: false, error: 'invalid' };
  }
}

/** For the Cloud, which also checks that the challenge is unexpired and used once. */
export async function verifyChallengeProof(
  proof: string,
  sign: PublicJwk,
  expected: z.infer<typeof challengeProof>,
): Promise<NetworkResult<void>> {
  try {
    compactJws.parse(proof);
    const signed = challengeProof.parse(
      await readJws(proof, PROOF_TYPE, await importWireKey(sign, true)),
    );
    const fields = Object.keys(challengeProof.shape) as (keyof typeof expected)[];
    if (fields.every((field) => signed[field] === expected[field]))
      return { ok: true, value: undefined };
  } catch {
    // Every failure gives the same answer, so a caller can't learn which part was wrong.
  }
  return { ok: false, error: 'no_access' };
}

export async function signRegistration(
  keys: { signKey: CryptoKey; encrypt: PublicJwk },
  origin: string,
  now: number,
): Promise<string> {
  return signJws({ origin, encrypt: keys.encrypt, at: now }, REGISTRATION_TYPE, keys.signKey);
}
/** For the Cloud, before it stores a device or shows a join code. */
export async function verifyRegistration(
  request: { sign: PublicJwk; encrypt: PublicJwk; proof: string },
  expected: { origin: string; now: number; skew: number },
): Promise<NetworkResult<void>> {
  try {
    compactJws.parse(request.proof);
    const signed = registrationProof.parse(
      await readJws(request.proof, REGISTRATION_TYPE, await importWireKey(request.sign, true)),
    );
    if (
      signed.origin === expected.origin &&
      samePublicKey(signed.encrypt, request.encrypt) &&
      !samePublicKey(request.sign, request.encrypt) &&
      Math.abs(expected.now - signed.at) <= expected.skew
    )
      return { ok: true, value: undefined };
  } catch {
    // Every failure gives the same answer, so a caller can't learn which part was wrong.
  }
  return { ok: false, error: 'no_access' };
}

const connectionType = 'conduit-connection-v1+jws';
const connectionRecord = z.strictObject({
  origin: z.url().check(z.maxLength(2048)),
  device: id,
  epoch: id,
  expiresAt: time,
  encrypt: publicJwk,
});

/** Owned by a single MQTT connection. Only the public part leaves memory. */
export async function createConnectionKey() {
  const pair = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, false, [
    'deriveBits',
  ]);
  const { kty, crv, x, y } = await crypto.subtle.exportKey('jwk', pair.publicKey);
  const encrypt = publicJwk.parse({ kty, crv, x, y });
  return {
    decrypt: pair.privateKey,
    encrypt,
    record(origin: string, device: string, epoch: string, expiresAt: number, sign: CryptoKey) {
      return signJws(
        connectionRecord.parse({ origin, device, epoch, expiresAt, encrypt }),
        connectionType,
        sign,
      );
    },
  };
}

/** `expired`: genuine, but outside its time. One side slept or its clock is not set yet, and a newer record follows. */
export async function verifyConnectionKey(
  record: string,
  device: Pick<DeviceCertificate, 'sub' | 'sign' | 'encrypt'>,
  expected: { origin: string; epoch: string; now: number },
): Promise<NetworkResult<{ encrypt: CryptoKey; expiresAt: number }>> {
  try {
    const value = connectionRecord.parse(
      await readJws(record, connectionType, await importWireKey(device.sign, true)),
    );
    if (
      value.origin !== expected.origin ||
      value.device !== device.sub ||
      value.epoch !== expected.epoch ||
      samePublicKey(value.encrypt, device.encrypt) ||
      samePublicKey(value.encrypt, device.sign)
    )
      return { ok: false, error: 'no_access' };
    const { expiresAt } = value;
    if (
      expiresAt <= expected.now ||
      expiresAt > expected.now + ADMISSION_LIFETIME_MS + CLOCK_SKEW_MS
    )
      return { ok: false, error: 'expired' };
    return { ok: true, value: { encrypt: await importWireKey(value.encrypt, false), expiresAt } };
  } catch {
    return { ok: false, error: 'no_access' };
  }
}

// This request can outlive the device keys. Its only effect is retiring this enrollment.
const removalType = 'conduit-engine-removal+jws';
const removal = z.strictObject({ origin: z.url(), device: id });
export function signEngineRemoval(origin: string, device: string, key: CryptoKey) {
  return signJws(removal.parse({ origin, device }), removalType, key);
}
export async function verifyEngineRemoval(
  origin: string,
  device: string,
  proof: string,
  sign: PublicJwk,
) {
  try {
    const request = removal.parse(
      await readJws(compactJws.parse(proof), removalType, await importWireKey(sign, true)),
    );
    return request.origin === origin && request.device === device;
  } catch {
    return false;
  }
}
