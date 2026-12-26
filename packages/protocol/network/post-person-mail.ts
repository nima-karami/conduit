import type { CloudCaller } from './cloud-caller';
import type { CloudKeys, DeviceKeys } from './identity';
import { MAIL_BATCH_BYTES, mailBatch } from './mail-batch';
import { type PersonMailRequest, personMailPartId, personMailRequest } from './person-mail-request';
import type { NetworkResult } from './result';
import { sealMail } from './seal-mail';

type Sender = {
  cloud: CloudCaller;
  origin: string;
  keys: DeviceKeys;
  certificate(): Promise<string>;
  cloudKeys(): Promise<CloudKeys>;
  signal?: AbortSignal;
};

/** Device keys stay with whichever host owns the signed-in client. */
export async function postPersonMail(
  raw: PersonMailRequest,
  d: Sender,
): Promise<NetworkResult<Record<string, never>>> {
  const parsed = personMailRequest.safeParse(raw);
  if (!parsed.success) return { ok: false, error: 'invalid' };
  const { to, session, expiresAt, send, parts } = parsed.data;
  const { cloud, signal } = d;
  const peer = await cloud.call('GET peers/:id', { params: { id: to }, signal });
  if (!peer.ok) return peer;
  if (peer.value.revoked) return { ok: false, error: 'no_access' };
  const [certificate, cloudKeys] = await Promise.all([d.certificate(), d.cloudKeys()]);
  const wrap = (id: string, command: unknown) =>
    sealMail(
      { id, expiresAt, body: { session, command } },
      { keys: d.keys, certificate },
      peer.value.certificate,
      {
        issuer: d.origin,
        cloudKeys,
        now: Date.now(),
      },
    );
  const envelopes = [];
  for (const part of parts) {
    if (signal?.aborted) return { ok: false, error: 'signed_out' };
    const sealed = await wrap(await personMailPartId(send.message, part.file, part.index), {
      op: 'part',
      part,
    });
    if (!sealed.ok) return sealed;
    envelopes.push(sealed.value);
  }
  const final = await wrap(send.message, send);
  if (!final.ok) return final;
  if (!envelopes.length) return cloud.call('POST mail', { body: final.value, signal });
  envelopes.push(final.value);
  const batch = mailBatch.safeParse({ batch: send.message, envelopes });
  if (!batch.success) return { ok: false, error: 'invalid' };
  if (new TextEncoder().encode(JSON.stringify(batch.data)).byteLength > MAIL_BATCH_BYTES)
    return { ok: false, error: 'limit' };
  return cloud.call('POST mail/batch', { body: batch.data, signal });
}
