import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createTestCloud,
  type TestCloud,
  type TestDevice,
} from '../../test-support/network/test-cloud';
import { importWireKey } from '../public-key';
import { createCloudCaller, requestAdmission } from './cloud-caller';
import { openMail, sealMail } from './seal-mail';
import { signedEncrypted, webEncrypter, webSigner } from './signed-encrypted';
import type { SealedMail } from './tasks';

const hour = 3_600_000;
const day = 24 * hour;
let cloud: TestCloud;
let from: TestDevice;
let to: TestDevice;
let certificate: string;
let theirs: string;
let now: number;
beforeAll(async () => {
  cloud = await createTestCloud();
  const { id } = cloud.person('Ana');
  [from, to] = await Promise.all([cloud.device(id, 'engine'), cloud.device(id, 'engine')]);
  [certificate, theirs] = await Promise.all([cloud.certificate(from.id), cloud.certificate(to.id)]);
  now = Date.now();
});
afterAll(() => cloud.close());

const trust = (at = now) => ({ issuer: cloud.origin, cloudKeys: cloud.cloudKeys, now: at });
type Sent = Parameters<typeof sealMail>[0];
async function seal(over: Partial<Sent> = {}, at = now, own = certificate, recipient = theirs) {
  const mail = { id: crypto.randomUUID(), body: { text: 'done' }, expiresAt: at + 30 * day };
  return sealMail(
    { ...mail, ...over },
    { keys: from.keys, certificate: own },
    recipient,
    trust(at),
  );
}
async function sent(over?: Partial<Sent>, at?: number, own?: string) {
  const result = await seal(over, at, own);
  if (!result.ok) throw new Error(result.error);
  return { ...result.value, from: from.id };
}
type Reading = Partial<Parameters<typeof openMail>[2]>;
async function open(mail: SealedMail & { from: string }, over: Reading = {}, keys = to.keys) {
  const never = { revoked: () => false, handled: () => false };
  const result = await openMail(mail, keys, { ...trust(), ...never, ...over });
  return result.ok ? result.value.body : result.error;
}

describe('sealed mail', () => {
  it('opens for its machine and says who sent it', async () => {
    const mail = await sent();
    const keep = { revoked: () => false, handled: () => false };
    expect(await openMail(mail, to.keys, { ...trust(), ...keep })).toMatchObject({
      ok: true,
      value: {
        id: mail.id,
        body: { text: 'done' },
        from: { sub: from.id, person: from.person },
        sentAt: now,
      },
    });
    expect(JSON.stringify(mail)).not.toContain('done');
  });

  it('goes through the Cloud and back unchanged', async () => {
    const as = async (device: TestDevice) => {
      const anyone = createCloudCaller({ origin: cloud.origin, token: async () => null });
      const admission = await requestAdmission(anyone, cloud.origin, device.keys);
      if (!admission.ok) throw new Error(admission.error);
      return createCloudCaller({ origin: cloud.origin, token: async () => admission.value.token });
    };
    const [sender, reader] = await Promise.all([as(from), as(to)]);
    const { from: _, ...body } = await sent();
    expect(await sender.call('POST mail', { body })).toEqual({ ok: true, value: {} });
    const got = await reader.call('GET mail');
    if (!got.ok) throw new Error(got.error);
    expect(await open(got.value[0])).toEqual({ text: 'done' });
  });

  it('refuses mail the Cloud swapped, redirected, renamed or kept longer', async () => {
    const [mail, other] = [await sent(), await sent()];
    expect(await open({ ...mail, sealed: other.sealed })).toBe('no_access');
    expect(await open({ ...mail, id: other.id })).toBe('no_access');
    expect(await open({ ...mail, from: to.id })).toBe('no_access');
    expect(await open({ ...mail, to: from.id })).toBe('no_access');
    expect(await open({ ...mail, keySerial: crypto.randomUUID() })).toBe('no_access');
    expect(await open({ ...mail, expiresAt: mail.expiresAt + 1 })).toBe('no_access');
    // Another machine can't read it, even one that holds the right key under another id.
    expect(await open(mail, {}, from.keys)).toBe('invalid');
    expect(await open(mail, {}, { ...to.keys, id: from.id })).toBe('no_access');
  });

  it('knows a second copy by sender and id', async () => {
    const mail = await sent();
    const seen: string[][] = [];
    const handled = (...key: string[]) => seen.push(key) > 0;
    expect(await open(mail, { handled })).toBe('conflict');
    expect(seen).toEqual([[from.id, mail.id]]);
  });

  it('refuses a revoked sender, and a signature that isn’t the sender’s', async () => {
    const mail = await sent();
    expect(await open(mail, { revoked: (device) => device === from.id })).toBe('no_access');
    const signedByAnother = await sealMail(
      { id: crypto.randomUUID(), body: 1, expiresAt: now + day },
      { keys: { ...from.keys, signKey: to.keys.signKey }, certificate },
      theirs,
      trust(),
    );
    if (!signedByAnother.ok) throw new Error(signedByAnother.error);
    expect(await open({ ...signedByAnother.value, from: from.id })).toBe('invalid');
  });

  it('a channel frame can’t be passed off as mail', async () => {
    const mail = await sent();
    const text = JSON.stringify({ header: {}, body: 1 });
    const frame = await signedEncrypted('conduit-channel').seal(
      text,
      webSigner(from.keys.signKey),
      webEncrypter(await importWireKey(to.encrypt, false)),
    );
    expect(await open({ ...mail, sealed: frame })).toBe('invalid');
  });

  it('is read 29 days later, though the certificate it came with lasted one', async () => {
    const mail = await sent();
    expect(await open(mail, { now: now + 29 * day })).toEqual({ text: 'done' });
    expect(await open(mail, { now: now + 31 * day })).toBe('expired');
    expect(await open(mail, { now: now - hour })).toBe('stale');
    expect(await open(mail, { now: now - day })).toBe('stale');
    expect(await open(mail, { now: now - day - 1 })).toBe('invalid');
  });

  it('refuses a sender whose certificate had ended when it wrote', async () => {
    expect(await seal({}, now + 25 * hour)).toMatchObject({ ok: false, error: 'expired' });
    // A sender that skips its own check: the reader finds the same.
    const ended = await cloud.forgeCertificate(from.id, { iat: now - 48 * hour, exp: now - day });
    const key = webEncrypter(await importWireKey(to.encrypt, false));
    const { from: _, ...envelope } = await sent();
    const { sealed: __, ...rest } = envelope;
    const header = { ...rest, from: from.id, sentAt: now, certificate: ended };
    const sealed = await signedEncrypted('conduit-mail').seal(
      JSON.stringify({ header, body: 1 }),
      webSigner(from.keys.signKey),
      key,
    );
    expect(await open({ ...rest, from: from.id, sealed })).toBe('expired');
    const good = JSON.stringify({ header: { ...header, certificate }, body: 1 });
    const accepted = await signedEncrypted('conduit-mail').seal(
      good,
      webSigner(from.keys.signKey),
      key,
    );
    expect(await open({ ...rest, from: from.id, sealed: accepted })).toBe(1);
  });

  it('refuses another device’s certificate, and a life longer than mail may have', async () => {
    const { sealed: _, ...envelope } = await sent();
    const write = async (over: object) => {
      const header = { ...envelope, sentAt: now, certificate, ...over };
      const text = JSON.stringify({ header, body: 1 });
      const key = webEncrypter(await importWireKey(to.encrypt, false));
      return signedEncrypted('conduit-mail').seal(text, webSigner(from.keys.signKey), key);
    };
    // Everything matches but the device: the same signing key, certified for another one.
    const elsewhere = await cloud.forgeCertificate(from.id, { sub: crypto.randomUUID() });
    expect(await open({ ...envelope, sealed: await write({ certificate: elsewhere }) })).toBe(
      'no_access',
    );
    const expiresAt = now + 31 * day;
    expect(await open({ ...envelope, expiresAt, sealed: await write({ expiresAt }) })).toBe(
      'expired',
    );
    expect(await open({ ...envelope, sealed: await write({}) })).toBe(1);
  });

  it('is sealed to a machine that has been off for two days', async () => {
    const own = await cloud.forgeCertificate(from.id, {
      iat: now + 48 * hour,
      exp: now + 72 * hour,
    });
    const mail = await sent({}, now + 48 * hour, own);
    expect(await open(mail, { now: now + 49 * hour })).toEqual({ text: 'done' });
  });

  it('refuses a recipient the Cloud didn’t certify, and a certificate that isn’t the sender’s', async () => {
    const other = await createTestCloud();
    try {
      const stranger = await other.device(other.person('Eve').id, 'engine');
      const foreign = await other.certificate(stranger.id);
      expect(await seal({}, now, certificate, foreign)).toMatchObject({ ok: false });
    } finally {
      await other.close();
    }
    expect(await seal({}, now, theirs)).toEqual({ ok: false, error: 'no_access' });
  });

  it('carries two million characters and refuses more than fits, or what can’t be read', async () => {
    const body = '"é\n'.repeat(300_000) + 'x'.repeat(500_000);
    expect(await open(await sent({ body }))).toBe(body);
    expect(await seal({ body: 'x'.repeat(2_400_000) })).toEqual({ ok: false, error: 'limit' });
    expect(await seal({ body: 'x'.repeat(4_000_000) })).toEqual({ ok: false, error: 'limit' });
    expect(await seal({ body: 'half \ud83d' })).toEqual({ ok: false, error: 'invalid' });
    expect(await seal({ body: undefined })).toEqual({ ok: false, error: 'invalid' });
    expect(await seal({ expiresAt: now + 31 * day })).toEqual({ ok: false, error: 'expired' });
  });
});
