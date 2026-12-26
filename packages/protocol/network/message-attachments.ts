import * as z from 'zod';
import { id, time } from './result';

export const ATTACHMENT_MESSAGE_BYTES = 10 * 1024 * 1024;
export const ATTACHMENT_PART_BYTES = 512 * 1024;
export const ATTACHMENT_ITEMS = 5;
export const ATTACHMENT_PARTS = ATTACHMENT_MESSAGE_BYTES / ATTACHMENT_PART_BYTES;

const safeName = z
  .string()
  .min(1)
  .max(200)
  .refine((value) => value !== '.' && value !== '..' && !/[\\/\p{Cc}\p{Cf}]/u.test(value));

const attachment = z
  .strictObject({
    id,
    name: safeName,
    size: z.int().min(0).max(ATTACHMENT_MESSAGE_BYTES),
    sha256: z.string().regex(/^[0-9a-f]{64}$/),
    parts: z.int().min(1).max(ATTACHMENT_PARTS),
  })
  .refine(({ size, parts }) => parts === Math.max(1, Math.ceil(size / ATTACHMENT_PART_BYTES)));

export const attachmentManifest = z
  .array(attachment)
  .min(1)
  .max(ATTACHMENT_ITEMS)
  .refine(
    (items) =>
      new Set(items.map((file) => file.id)).size === items.length &&
      items.reduce((bytes, file) => bytes + file.size, 0) <= ATTACHMENT_MESSAGE_BYTES,
  );

export const attachmentPart = z.strictObject({
  message: id,
  file: id,
  index: z
    .int()
    .min(0)
    .max(ATTACHMENT_PARTS - 1),
  expiresAt: time,
  totalBytes: z.int().min(0).max(ATTACHMENT_MESSAGE_BYTES).optional(),
  data: z.base64().max(Math.ceil(ATTACHMENT_PART_BYTES / 3) * 4),
});

export type AttachmentManifest = z.infer<typeof attachmentManifest>;
export type AttachmentPart = z.infer<typeof attachmentPart>;

export const personMessagePart = z.strictObject({ op: z.literal('part'), part: attachmentPart });
export const personMessageSend = z.strictObject({
  op: z.literal('send'),
  message: id,
  text: z
    .string()
    .min(1)
    .max(32 * 1024)
    .refine((text) => new TextEncoder().encode(text).length <= 32 * 1024),
  subject: z.string().max(200).optional(),
  kind: z.enum(['inform', 'request', 'question', 'done']).optional(),
  priority: z.enum(['fyi', 'normal', 'urgent']).optional(),
  attachments: z.strictObject({ expiresAt: time, files: attachmentManifest }).optional(),
});
export const personMessageCommand = z.discriminatedUnion('op', [
  personMessagePart,
  personMessageSend,
  z.strictObject({ op: z.literal('discard'), message: id, expiresAt: time }),
]);
export type PersonMessageCommand = z.infer<typeof personMessageCommand>;
