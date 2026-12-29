import * as z from 'zod';
import { CLOCK_SKEW_MS } from './channel';
import type { DeviceCertificate, PublicJwk } from './identity';
import { compactJwe, FRAME_CHARS } from './relay';
import { compactJws, id, type NetworkResult, time } from './result';
import {
  type Encrypter,
  type Opener,
  type Signer,
  signedEncrypted,
  webEncrypter,
  webOpener,
  webSigner,
} from './signed-encrypted';
import { createConnectionKey } from './verify';

export const FRAME_LIFETIME_MS = 30_000;
export const FRAME_DELAY_MS = 10_000;

const frameHeader = z.strictObject({
  from: id,
  to: id,
  /** The connection of the reader this frame is for, and the sender's own. */
  epoch: id,
  senderEpoch: id,
  sequence: z.int().positive(),
  issuedAt: time,
  expiresAt: time,
  /** In the first frame of each epoch, and again when the sender's certificate is renewed. */
  certificate: compactJws.max(8192).optional(),
});
export type FrameHeader = z.infer<typeof frameHeader>;
const sealedFrame = z.strictObject({
  header: frameHeader,
  payload: z.unknown().refine((value) => value !== undefined),
});
const channelSeal = signedEncrypted('conduit-channel');

/**
 * The keys that frames are sealed and opened with. WebCrypto answers each step in another turn of the event loop, four
 * or five for a frame, so where that loop is busy a key waits for seconds. Node has the same steps without waiting.
 */
export interface FrameKeys {
  signer: Signer;
  /** To this connection of the other side. */
  encrypter(to: CryptoKey): Encrypter;
  /** Of one connection of this side. Only `encrypt` leaves memory. */
  connection(): Promise<{ encrypt: PublicJwk; opener: Opener }>;
}
export const webFrameKeys = (sign: CryptoKey): FrameKeys => ({
  signer: webSigner(sign),
  encrypter: webEncrypter,
  async connection() {
    const { encrypt, decrypt } = await createConnectionKey();
    return { encrypt, opener: webOpener(decrypt) };
  },
});

export async function sealFrame(
  header: FrameHeader,
  payload: unknown,
  signer: Signer,
  encrypter: Encrypter,
): Promise<string> {
  const text = JSON.stringify(sealedFrame.parse({ header, payload }));
  const ciphertext = await channelSeal.seal(text, signer, encrypter);
  if (ciphertext.length > FRAME_CHARS) throw new Error('Frame exceeds limit');
  return ciphertext;
}

/** A frame the skew rule would still accept must still be remembered. */
const REPLAY_WINDOW_MS = FRAME_LIFETIME_MS + 2 * CLOCK_SKEW_MS;
export interface ReplayGuard {
  accept(header: FrameHeader, now: number): boolean;
}
export function createReplayGuard(): ReplayGuard {
  const seen = new Map<string, { sequence: number; until: number }>();
  return {
    accept(header, now) {
      for (const [scope, entry] of seen) if (entry.until <= now) seen.delete(scope);
      const scope = `${header.from}/${header.epoch}/${header.senderEpoch}`;
      const previous = seen.get(scope);
      if (previous ? header.sequence <= previous.sequence : seen.size >= 4096) return false;
      seen.set(scope, { sequence: header.sequence, until: now + REPLAY_WINDOW_MS });
      return true;
    },
  };
}

export type FrameExpectation = {
  from: string;
  to: string;
  epoch: string;
  /** When the frame arrived, not when its turn came. */
  now: number;
  /** The header isn't trusted yet: it may only be used to find a certificate, which must be verified. */
  certificate(header: FrameHeader): Promise<NetworkResult<DeviceCertificate>>;
};
export type OpenedFrame = {
  header: FrameHeader;
  payload: unknown;
  certificate: DeviceCertificate;
};
/**
 * Doesn't refuse a repeated frame: the caller asks its `ReplayGuard`, once it knows that `senderEpoch` is real.
 * Before that, any sender could fill the guard with connections it made up.
 */
export async function openFrame(
  ciphertext: string,
  expected: FrameExpectation,
  opener: Opener,
): Promise<NetworkResult<OpenedFrame>> {
  try {
    compactJwe.parse(ciphertext);
    const { content, verify } = await channelSeal.open(ciphertext, opener);
    const { header, payload } = sealedFrame.parse(content);
    if (
      header.from !== expected.from ||
      header.to !== expected.to ||
      header.epoch !== expected.epoch
    )
      return { ok: false, error: 'no_access' };
    if (
      header.issuedAt > expected.now + CLOCK_SKEW_MS ||
      header.issuedAt <= expected.now - CLOCK_SKEW_MS - FRAME_DELAY_MS ||
      header.expiresAt <= expected.now - CLOCK_SKEW_MS ||
      header.expiresAt > header.issuedAt + FRAME_LIFETIME_MS
    )
      return { ok: false, error: 'expired' };
    const sender = await expected.certificate(header);
    if (!sender.ok) return sender;
    if (sender.value.sub !== header.from) return { ok: false, error: 'no_access' };
    if (header.expiresAt > sender.value.exp) return { ok: false, error: 'expired' };
    await verify(sender.value.sign);
    return { ok: true, value: { header, payload, certificate: sender.value } };
  } catch {
    return { ok: false, error: 'invalid' };
  }
}
