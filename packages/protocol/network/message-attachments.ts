import * as z from '@conduit/protocol/zod-mini';
import { id, time } from './result';

export const ATTACHMENT_MESSAGE_BYTES = 10 * 1024 * 1024;
export const ATTACHMENT_PART_BYTES = 512 * 1024;
export const ATTACHMENT_ITEMS = 5;
export const ATTACHMENT_PARTS = ATTACHMENT_MESSAGE_BYTES / ATTACHMENT_PART_BYTES;

const safeName = z.string().check(
  z.minLength(1),
  z.maxLength(200),
  z.refine((value) => value !== '.' && value !== '..' && !/[\\/\p{Cc}\p{Cf}]/u.test(value)),
);

const attachment = z
  .strictObject({
    id,
    name: safeName,
    size: z.int().check(z.gte(0), z.lte(ATTACHMENT_MESSAGE_BYTES)),
    sha256: z.string().check(z.regex(/^[0-9a-f]{64}$/)),
    parts: z.int().check(z.gte(1), z.lte(ATTACHMENT_PARTS)),
  })
  .check(
    z.refine(({ size, parts }) => parts === Math.max(1, Math.ceil(size / ATTACHMENT_PART_BYTES))),
  );

export const attachmentManifest = z.array(attachment).check(
  z.minLength(1),
  z.maxLength(ATTACHMENT_ITEMS),
  z.refine(
    (items) =>
      new Set(items.map((file) => file.id)).size === items.length &&
      items.reduce((bytes, file) => bytes + file.size, 0) <= ATTACHMENT_MESSAGE_BYTES,
  ),
);

export const attachmentPart = z.strictObject({
  message: id,
  file: id,
  index: z.int().check(z.gte(0), z.lte(ATTACHMENT_PARTS - 1)),
  expiresAt: time,
  totalBytes: z.optional(z.int().check(z.gte(0), z.lte(ATTACHMENT_MESSAGE_BYTES))),
  data: z.base64().check(z.maxLength(Math.ceil(ATTACHMENT_PART_BYTES / 3) * 4)),
});

export type AttachmentManifest = z.infer<typeof attachmentManifest>;
export type AttachmentPart = z.infer<typeof attachmentPart>;

export const personMessagePart = z.strictObject({ op: z.literal('part'), part: attachmentPart });
export const personMessageSend = z.strictObject({
  op: z.literal('send'),
  message: id,
  text: z.string().check(
    z.minLength(1),
    z.maxLength(32 * 1024),
    z.refine((text) => new TextEncoder().encode(text).length <= 32 * 1024),
  ),
  subject: z.optional(z.string().check(z.maxLength(200))),
  kind: z.optional(z.enum(['inform', 'request', 'question', 'done'])),
  priority: z.optional(z.enum(['fyi', 'normal', 'urgent'])),
  attachments: z.optional(z.strictObject({ expiresAt: time, files: attachmentManifest })),
});
export const personMessageCommand = z.discriminatedUnion('op', [
  personMessagePart,
  personMessageSend,
  z.strictObject({ op: z.literal('discard'), message: id, expiresAt: time }),
]);
export type PersonMessageCommand = z.infer<typeof personMessageCommand>;
