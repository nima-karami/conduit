import * as z from '@conduit/protocol/zod-mini';
import { compactJws, id } from './result';

// docs/architecture/network-relay.md
/** The relay's payload limit is 960 KiB; a full channel frame seals to about half of that. */
export const FRAME_CHARS = 900 * 1024;

export const compactJwe = z
  .string()
  .check(
    z.maxLength(FRAME_CHARS),
    z.regex(/^[A-Za-z0-9_-]{1,1024}\.\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{22}$/),
  );

/** What a device publishes. `from` and `epoch` are for routing; the reader checks both against the sealed header. */
export const relayFrame = z.strictObject({
  from: id,
  epoch: id,
  senderEpoch: z.optional(id),
  ciphertext: compactJwe,
});
/** What the relay sends back to the sender when it can't deliver. `epoch` is the one the frame named. */
export const relayRefusal = z.strictObject({
  refused: z.enum(['stale', 'machine_offline', 'no_access']),
  to: id,
  epoch: id,
});
// The relay stores the opaque signed record. The other device verifies it.
export const connectionProof = compactJws.check(z.maxLength(4096));
export const admissionRenewal = z.strictObject({
  token: z.string().check(z.maxLength(256)),
  proof: connectionProof,
});
export const relayTopics = {
  inbox: (device: string) => `v2/to/${device}`,
  notices: (device: string) => `v2/notices/${device}`,
  admission: (device: string) => `v2/admission/${device}`,
};

// Even at the shortest backoff, 32 retries outlast an unrenewed admission.
export const PAGE_HISTORY = 32;
export const CLIENT_CONNECTIONS = 10;
export const relayDevice = (address: string) => address.split(':')[0];
/** Clients keep a page id across reconnects. Engines use the device alone. */
export function relayLogin(address: string, user: string | undefined) {
  const [device, connection, ...extra] = address.split(':');
  const [proof, epoch, ...previous] = (user ?? '').split(':');
  if (
    !connectionProof.safeParse(proof).success ||
    extra.length ||
    previous.length > PAGE_HISTORY ||
    !id.safeParse(device).success ||
    !id.safeParse(epoch).success ||
    (connection !== undefined && !id.safeParse(connection).success) ||
    (previous.length && !connection) ||
    previous.some((value) => !id.safeParse(value).success)
  )
    return null;
  return { device, connection, epoch, previous, proof };
}
