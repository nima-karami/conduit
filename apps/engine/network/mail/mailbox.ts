import type { CloudCaller } from '@conduit/protocol/network/cloud-caller';
import type { CloudKeys, DeviceCertificate, DeviceKeys } from '@conduit/protocol/network/identity';
import { MAIL_BATCH_BYTES, mailBatch } from '@conduit/protocol/network/mail-batch';
import type { NetworkErrorCode } from '@conduit/protocol/network/result';
import { type OpenedMail, openMail, sealMail } from '@conduit/protocol/network/seal-mail';

type Result = { ok: true } | { ok: false; error: NetworkErrorCode };
/** `waits`: not now, so it stays in the Cloud. */
type Taken =
  | 'delivered'
  | 'refused'
  | 'waits'
  | { state: 'waitingForParts' | 'partStored'; message: string };
interface Deps {
  cloud: CloudCaller;
  issuer: string;
  keys: DeviceKeys;
  certificate(): Promise<string>;
  cloudKeys(): Promise<CloudKeys>;
  /** Why nothing from that device is taken now. Only `no_access` is an answer for good. */
  blocked(device: string): 'remote_off' | 'stale' | 'no_access' | null;
  /** A queued letter can lose permission before it is sent again. */
  authorize?(body: unknown, to: string, certificate: string): Promise<Result>;
  /** A second copy may come. It changes nothing and has the same outcome. */
  take(
    from: DeviceCertificate,
    body: unknown,
    envelope: Pick<OpenedMail, 'id' | 'rememberUntil'>,
  ): Promise<Taken>;
  delivered(id: string): void;
  /** Mail of ours that came back, or null once it is no longer known. */
  returned(id: string): { body: unknown; to: string; expiresAt: number } | null;
  /** False: its sender couldn't be told yet. */
  undelivered(id: string): Promise<boolean>;
  warn(): void;
  /** Ends every wait for the Cloud. */
  signal: AbortSignal;
}
/** The engine's letters: sealed to one machine, kept by the Cloud until that machine has them. */
export function createMailbox(d: Deps) {
  const { cloud, signal } = d;
  const trust = async () => ({
    issuer: d.issuer,
    cloudKeys: await d.cloudKeys(),
    now: Date.now(),
  });
  async function recipient(to: string) {
    const peer = await cloud.call('GET peers/:id', { params: { id: to }, signal });
    if (!peer.ok) return peer;
    if (peer.value.revoked) return { ok: false as const, error: 'no_access' as const };
    return { ok: true as const, certificate: peer.value.certificate };
  }
  async function post(id: string, body: unknown, to: string, expiresAt: number): Promise<Result> {
    const found = await recipient(to);
    if (!found.ok) return found;
    const { certificate } = found;
    const allowed = await d.authorize?.(body, to, certificate);
    if (allowed && !allowed.ok) return allowed;
    const sender = { keys: d.keys, certificate: await d.certificate() };
    const sealed = await sealMail({ id, body, expiresAt }, sender, certificate, await trust());
    if (!sealed.ok) return sealed;
    const posted = await cloud.call('POST mail', { body: sealed.value, signal });
    return posted.ok ? { ok: true } : posted;
  }
  async function postBatch(
    letters: readonly { id: string; body: unknown }[],
    to: string,
    expiresAt: number,
  ): Promise<Result> {
    const final = letters.at(-1);
    if (!final) return { ok: false, error: 'invalid' };
    // The inner parts already contain encoded bytes. Sealing expands them again.
    const innerBytes = letters.reduce(
      (sum, letter) => sum + Buffer.byteLength(JSON.stringify(letter.body)),
      0,
    );
    if ((innerBytes * 4) / 3 > MAIL_BATCH_BYTES) return { ok: false, error: 'limit' };
    const found = await recipient(to);
    if (!found.ok) return found;
    const { certificate } = found;
    const sender = { keys: d.keys, certificate: await d.certificate() };
    const envelopes = [];
    for (const letter of letters) {
      const allowed = await d.authorize?.(letter.body, to, certificate);
      if (allowed && !allowed.ok) return allowed;
      const sealed = await sealMail({ ...letter, expiresAt }, sender, certificate, await trust());
      if (!sealed.ok) return sealed;
      envelopes.push(sealed.value);
    }
    const batch = mailBatch.safeParse({ batch: final.id, envelopes });
    if (!batch.success) return { ok: false, error: 'invalid' };
    if (Buffer.byteLength(JSON.stringify(batch.data)) > MAIL_BATCH_BYTES)
      return { ok: false, error: 'limit' };
    const posted = await cloud.call('POST mail/batch', { body: batch.data, signal });
    return posted.ok ? { ok: true } : posted;
  }
  const waits = (blocked: ReturnType<Deps['blocked']>) =>
    blocked === 'stale' || blocked === 'remote_off';
  /** One that can't be stored waits for the next time, and holds up no other. */
  async function taken({ from, body, id, rememberUntil }: OpenedMail): Promise<Taken> {
    try {
      return await d.take(from, body, { id, rememberUntil });
    } catch {
      if (!signal.aborted) d.warn();
      return 'waits';
    }
  }
  const letters = (after: string | null) =>
    after
      ? cloud.call('GET mail/after/:id', { params: { id: after }, signal })
      : cloud.call('GET mail', { signal });
  /** Once to the end. What has to wait stays, and doesn't hide what came after it. */
  async function read(only?: Set<string>) {
    const waiting = new Map<string, string>();
    const retry = new Set<string>();
    let stayed: string | null = null;
    let restarted = false;
    for (;;) {
      const mail = await letters(stayed);
      // The one that stayed is over by now, and its place with it.
      if (!mail.ok && mail.error === 'not_found' && stayed && !restarted) {
        restarted = true;
        stayed = null;
        continue;
      }
      if (!mail.ok || !mail.value.length) break;
      const before: string | null = stayed;
      const ids: string[] = [];
      const refused: string[] = [];
      for (const item of mail.value) {
        if (only) {
          stayed = item.id;
          if (!only.delete(item.id)) continue;
        }
        // Asked once: the access list may come or go while the letter is being opened.
        let blocked: ReturnType<Deps['blocked']> = null;
        const opened = await openMail(item, d.keys, {
          ...(await trust()),
          revoked(device) {
            blocked = d.blocked(device);
            return blocked !== null;
          },
          // `take` knows which ones it had.
          handled: () => false,
        });
        // `stale`: its sender's clock is ahead of this one.
        if (waits(blocked) || (!opened.ok && opened.error === 'stale')) {
          stayed = item.id;
          continue;
        }
        // What can't be opened for another reason never will be, and would fill the mailbox.
        const outcome = opened.ok ? await taken(opened.value) : 'refused';
        if (typeof outcome === 'object' && opened.ok) {
          const group = `${opened.value.from.sub}/${outcome.message}`;
          if (outcome.state === 'waitingForParts') {
            stayed = item.id;
            waiting.set(group, item.id);
          } else {
            ids.push(item.id);
            const manifest = waiting.get(group);
            if (manifest) retry.add(manifest);
          }
        } else if (outcome === 'waits') stayed = item.id;
        else (outcome === 'refused' ? refused : ids).push(item.id);
      }
      if (ids.length || refused.length) {
        const done = await cloud.call('POST mail/ack', { body: { ids, refused }, signal });
        if (!done.ok || (!done.value.removed && stayed === before)) break;
      }
      if (only?.size === 0) break;
    }
    return retry;
  }
  async function readReturned() {
    const back = await cloud.call('GET mail/returned', { signal });
    if (!back.ok) return;
    const ids: string[] = [];
    for (const { id, why } of back.value) {
      const known = d.returned(id);
      if (why === 'delivered') d.delivered(id);
      else if (known && why === 'key_changed') {
        const again = await post(id, known.body, known.to, known.expiresAt);
        // It waits there again, so nothing has become of it that could be acknowledged.
        if (again.ok || (again.error !== 'no_access' && again.error !== 'expired')) continue;
        if (!(await d.undelivered(id))) continue;
      } else if (known && !(await d.undelivered(id))) continue;
      ids.push(id);
    }
    if (ids.length) await cloud.call('POST mail/ack', { body: { ids }, signal });
  }
  return {
    post,
    postBatch,
    async collect() {
      const retry = await read();
      // An unrelated waiting letter has gained nothing from this pass.
      if (retry.size) await read(retry);
      await readReturned();
    },
  };
}
