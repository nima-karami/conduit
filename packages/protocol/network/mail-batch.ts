import * as z from '@conduit/protocol/zod-mini';
import { ATTACHMENT_ITEMS, ATTACHMENT_PARTS } from './message-attachments';
import { id } from './result';
import { sealedMail } from './tasks';

export const MAIL_BATCH_BYTES = 20 * 1024 * 1024;
export const MAIL_BATCH_CONCURRENT = 2;
export const mailBatch = z
  .strictObject({
    batch: id,
    envelopes: z
      .array(sealedMail)
      .check(z.minLength(2), z.maxLength(ATTACHMENT_PARTS + ATTACHMENT_ITEMS + 1)),
  })
  .check(
    z.refine(({ batch, envelopes }) => {
      const final = envelopes.at(-1);
      return (
        final?.id === batch &&
        new Set(envelopes.map((item) => item.id)).size === envelopes.length &&
        envelopes.every((item) => item.to === final.to && item.expiresAt === final.expiresAt)
      );
    }),
  );
export type MailBatch = z.infer<typeof mailBatch>;
