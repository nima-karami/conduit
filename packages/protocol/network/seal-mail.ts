import * as z from 'zod';
import { importWireKey } from '../public-key';
import { parseStrictJson } from '../strict-json';
import { CLOCK_SKEW_MS } from './channel';
import type { CloudKeys, DeviceCertificate, DeviceKeys } from './identity';
import { compactJws, id, type NetworkResult, time } from './result';
import { signedEncrypted, webEncrypter, webOpener, webSigner } from './signed-encrypted';
import { MAIL_LIFETIME_MS, type SealedMail, sealedMail } from './tasks';
import { verifyDeviceCertificate } from './verify';

const MAIL_CHARS = 3 * 1024 * 1024;
/** No clock is this far off by accident, and such a letter would stay for as long as its sender likes. */
const AHEAD_MS = 86_400_000;
const mailSeal = signedEncrypted('conduit-mail', MAIL_CHARS);

/** What the Cloud sees beside the sealed text is repeated here, signed, so a change to it shows. */
const mailContent = z.strictObject({
  header: z.strictObject({
    id,
    from: id,
    to: id,
    keySerial: id,
    sentAt: time,
    expiresAt: time,
    /** The sender may be offline, with a newer certificate, by the time this is read. */
    certificate: compactJws.max(8192),
  }),
  body: z.unknown().refine((value) => value !== undefined),
});

export type MailTrust = {
  /** The Cloud's origin, and the keys it signs certificates with. */
  issuer: string;
  cloudKeys: CloudKeys;
  now: number;
};

/**
 * Seals a message for another engine, ready for `POST mail`. When mail comes back as `key_changed`, call this
 * again with the same `id` and `expiresAt` and the machine's newer certificate. The same `expiresAt` matters:
 * the other side forgets an id once its mail has expired, and must not take a second copy for a new message.
 */
export async function sealMail(
  mail: { id: string; body: unknown; expiresAt: number },
  sender: { keys: DeviceKeys; certificate: string },
  /** From `GET peers/:id`. It may have ended, but the caller must not seal to a revoked device. */
  recipientCertificate: string,
  trust: MailTrust,
): Promise<NetworkResult<SealedMail>> {
  const { now } = trust;
  const expected = { issuer: trust.issuer, now, skew: CLOCK_SKEW_MS };
  const [own, to] = await Promise.all([
    verifyDeviceCertificate(sender.certificate, trust.cloudKeys, {
      ...expected,
      device: sender.keys.id,
    }),
    verifyDeviceCertificate(recipientCertificate, trust.cloudKeys, {
      ...expected,
      evenEnded: true,
    }),
  ]);
  if (!own.ok) return own;
  if (!to.ok) return to;
  if (mail.expiresAt <= now || mail.expiresAt > now + MAIL_LIFETIME_MS)
    return { ok: false, error: 'expired' };
  try {
    const envelope = {
      id: mail.id,
      to: to.value.sub,
      keySerial: to.value.serial,
      expiresAt: mail.expiresAt,
    };
    const text = JSON.stringify(
      mailContent.parse({
        header: {
          ...envelope,
          from: sender.keys.id,
          sentAt: now,
          certificate: sender.certificate,
        },
        body: mail.body,
      }),
    );
    if (text.length > MAIL_CHARS) return { ok: false, error: 'limit' };
    // Refuse to send what the strict reader on the other side would refuse to read.
    parseStrictJson(text, MAIL_CHARS);
    const sealed = await mailSeal.seal(
      text,
      webSigner(sender.keys.signKey),
      webEncrypter(await importWireKey(to.value.encrypt, false)),
    );
    if (!sealedMail.shape.sealed.safeParse(sealed).success) return { ok: false, error: 'limit' };
    return { ok: true, value: sealedMail.parse({ ...envelope, sealed }) };
  } catch {
    return { ok: false, error: 'invalid' };
  }
}

export type OpenedMail = {
  id: string;
  body: unknown;
  /** Who sent it, as the Cloud certified them when they did. */
  from: DeviceCertificate;
  sentAt: number;
  /** Keep the sender and id at least this long, so a second copy is known. */
  rememberUntil: number;
};

/**
 * Opens one item from `GET mail`. `conflict` means it was already handled: acknowledge it and do nothing.
 * `stale` means that it isn't valid yet, because the clocks differ: leave it for later.
 * Store the sender and id in the same transaction as the effect of the mail, then acknowledge; a crash
 * between the two then gives `conflict` and not a second effect.
 */
export async function openMail(
  mail: SealedMail & { from: string },
  reader: DeviceKeys,
  trust: MailTrust & {
    /** From the newest access snapshot. */
    revoked(device: string): boolean;
    /** Whether mail with this id from this device is already stored as handled. */
    handled(from: string, id: string): boolean;
  },
): Promise<NetworkResult<OpenedMail>> {
  try {
    const { content, verify } = await mailSeal.open(mail.sealed, webOpener(reader.decryptKey));
    const { header, body } = mailContent.parse(content);
    if (
      header.to !== reader.id ||
      header.to !== mail.to ||
      header.from !== mail.from ||
      header.id !== mail.id ||
      header.keySerial !== mail.keySerial ||
      header.expiresAt !== mail.expiresAt ||
      trust.revoked(header.from)
    )
      return { ok: false, error: 'no_access' };
    if (
      header.expiresAt <= trust.now - CLOCK_SKEW_MS ||
      header.expiresAt > header.sentAt + MAIL_LIFETIME_MS
    )
      return { ok: false, error: 'expired' };
    if (header.sentAt > trust.now + AHEAD_MS) return { ok: false, error: 'invalid' };
    if (header.sentAt > trust.now + CLOCK_SKEW_MS) return { ok: false, error: 'stale' };
    // Judged at the time of sending: a certificate lasts a day and mail thirty.
    const from = await verifyDeviceCertificate(header.certificate, trust.cloudKeys, {
      issuer: trust.issuer,
      now: header.sentAt,
      skew: CLOCK_SKEW_MS,
      device: header.from,
    });
    if (!from.ok) return from;
    await verify(from.value.sign);
    if (trust.handled(header.from, header.id)) return { ok: false, error: 'conflict' };
    const { id: mailId, sentAt } = header;
    const rememberUntil = header.expiresAt + CLOCK_SKEW_MS;
    return { ok: true, value: { id: mailId, body, from: from.value, sentAt, rememberUntil } };
  } catch {
    return { ok: false, error: 'invalid' };
  }
}
