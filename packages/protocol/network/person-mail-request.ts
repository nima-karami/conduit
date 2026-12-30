import * as z from '@conduit/protocol/zod-mini';
import {
  ATTACHMENT_ITEMS,
  ATTACHMENT_PART_BYTES,
  ATTACHMENT_PARTS,
  attachmentPart,
  personMessagePart,
  personMessageSend,
} from './message-attachments';
import { id, sessionId, time } from './result';

/** The sender is identified by the envelope alone. This address only selects the receiving session. */
export const personMessageLetter = z.strictObject({
  session: sessionId,
  command: z.discriminatedUnion('op', [personMessagePart, personMessageSend]),
});

export const personMailRequest = z
  .strictObject({
    to: id,
    session: sessionId,
    expiresAt: time,
    send: personMessageSend,
    parts: z.array(attachmentPart).check(z.maxLength(ATTACHMENT_PARTS + ATTACHMENT_ITEMS - 1)),
  })
  .check(
    z.refine(({ send, parts, expiresAt }) => {
      if (!send.attachments) return parts.length === 0;
      if (send.attachments.expiresAt !== expiresAt) return false;
      const files = new Map(send.attachments.files.map((file) => [file.id, file]));
      const count = send.attachments.files.reduce((total, file) => total + file.parts, 0);
      const totalBytes = send.attachments.files.reduce((sum, file) => sum + file.size, 0);
      if (parts.length !== count) return false;
      const seen = new Set<string>();
      for (const part of parts) {
        const slot = `${part.file}/${part.index}`;
        const file = files.get(part.file);
        if (
          !file ||
          part.index >= file.parts ||
          part.message !== send.message ||
          part.expiresAt !== expiresAt ||
          (part.totalBytes !== undefined && part.totalBytes !== totalBytes) ||
          seen.has(slot)
        )
          return false;
        const length = Math.min(
          ATTACHMENT_PART_BYTES,
          file.size - part.index * ATTACHMENT_PART_BYTES,
        );
        const decoded =
          (part.data.length / 4) * 3 -
          (part.data.endsWith('==') ? 2 : part.data.endsWith('=') ? 1 : 0);
        if (length !== decoded) return false;
        seen.add(slot);
      }
      return true;
    }),
  );
export type PersonMailRequest = z.infer<typeof personMailRequest>;

/** The same part keeps its envelope ID across a retry of the whole message. */
export async function personMailPartId(message: string, file: string, index: number) {
  const bytes = new Uint8Array(
    await crypto.subtle.digest(
      'SHA-256',
      new TextEncoder().encode(`conduit part ${message} ${file} ${index}`),
    ),
  );
  bytes[6] = (bytes[6] & 15) | 64;
  bytes[8] = (bytes[8] & 63) | 128;
  const hex = Array.from(bytes.subarray(0, 16), (byte) => byte.toString(16).padStart(2, '0')).join(
    '',
  );
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
