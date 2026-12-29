import * as z from 'zod';
import { compactJws, digest, id, name, time } from './result';
import type { FrameKeys } from './seal';

/** 32 bytes. The last character has two spare bits; they must be zero, or one key would have several spellings. */
const point = z.string().regex(/^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/);
export const publicJwk = z.strictObject({
  kty: z.literal('EC'),
  crv: z.literal('P-256'),
  x: point,
  y: point,
});
export type PublicJwk = z.infer<typeof publicJwk>;

export const system = z.enum(['linux', 'darwin', 'win32']);
export const deviceKind = z.enum(['engine', 'client']);
export type DeviceKind = z.infer<typeof deviceKind>;

export const CERTIFICATE_TYPE = 'conduit-device+jws';
export const CERTIFICATE_LIFETIME_MS = 24 * 3_600_000;
export const CERTIFICATE_RENEW_AFTER_MS = 12 * 3_600_000;
export const ADMISSION_LIFETIME_MS = 5 * 60_000;
export const JOIN_LIFETIME_MS = 10 * 60_000;

/** Payload of the JWS the Cloud signs for one device. Times are in milliseconds. */
export const deviceCertificate = z.strictObject({
  iss: z.url().max(2048),
  sub: id,
  person: id,
  kind: deviceKind,
  sign: publicJwk,
  encrypt: publicJwk,
  iat: time,
  exp: time,
  serial: id,
});
export type DeviceCertificate = z.infer<typeof deviceCertificate>;

export const cloudKeys = z.strictObject({
  keys: z
    .array(publicJwk.extend({ kid: digest }))
    .min(1)
    .max(4),
});
export type CloudKeys = z.infer<typeof cloudKeys>;

export const challenge = z.strictObject({ id, nonce: digest, expiresAt: time });
export const PROOF_TYPE = 'conduit-proof+jws';
/** What a device signs to prove its key. `origin` stops a proof from being replayed at another server. */
export const challengeProof = z.strictObject({
  challenge: id,
  nonce: digest,
  device: id,
  origin: z.url().max(2048),
  use: z.enum(['admission', 'certificate']),
});
export const admission = z.strictObject({
  token: digest,
  device: id,
  person: id,
  expiresAt: time,
});
export type Admission = z.infer<typeof admission>;

export const REGISTRATION_TYPE = 'conduit-registration+jws';
/** What a new device signs with its own `sign` key, so nobody can register a key they don't hold. */
export const registrationProof = z.strictObject({
  origin: z.url().max(2048),
  encrypt: publicJwk,
  at: time,
});
export const deviceRequest = z.strictObject({
  sign: publicJwk,
  encrypt: publicJwk,
  /** A JWS of `registrationProof`. */
  proof: compactJws,
  name,
  system: system.nullable(),
  version: z.string().max(64),
});
export const engineRequest = deviceRequest.extend({ system, form: z.enum(['full', 'lite']) });

/** `secret` stays with the engine that asked; the code is the only part a person sees. */
export const joinCode = z.strictObject({
  code: z.string().regex(/^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/),
  secret: digest,
  verifyUrl: z.url().max(2048),
  expiresAt: time,
  pollMs: z.int().min(1000).max(30_000),
});
export type JoinCode = z.infer<typeof joinCode>;
export const joinState = z.discriminatedUnion('state', [
  z.strictObject({ state: z.literal('waiting') }),
  z.strictObject({ state: z.literal('connected'), certificate: compactJws }),
  z.strictObject({ state: z.literal('expired') }),
  z.strictObject({ state: z.literal('refused') }),
  z.strictObject({ state: z.literal('owned'), owner: name }),
]);
export type JoinState = z.infer<typeof joinState>;

export interface DeviceKeys {
  id: string;
  signKey: CryptoKey;
  decryptKey: CryptoKey;
  /** Where there is something faster than WebCrypto for frames. */
  frames?: FrameKeys;
}
/** Made on the device before the Cloud has given it an id. */
export interface NewDeviceKeys {
  sign: PublicJwk;
  encrypt: PublicJwk;
  signKey: CryptoKey;
  decryptKey: CryptoKey;
  frames?: FrameKeys;
}
export interface DeviceKeyStore {
  /** Null until `adopt`. */
  load(): Promise<DeviceKeys | null>;
  /** Kept until adopted or cleared, so a sign-in finished after a restart still finds its keys. */
  create(kind: DeviceKind): Promise<NewDeviceKeys>;
  /** `id` is the `sub` of a verified certificate that names these keys. */
  adopt(id: string): Promise<DeviceKeys>;
  clear(): Promise<void>;
}
