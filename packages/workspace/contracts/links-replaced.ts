import type { NetworkResult } from '@conduit/protocol/network/result';
import * as z from 'zod';

const text = z.string().max(200);

/** What the old machine and person links left behind, for the one notice in Machines. No keys, addresses or tokens. */
export const linksReplaced = z.strictObject({
  machines: z.array(z.strictObject({ id: text, name: text, system: text.nullable() })).max(1000),
  people: z.array(z.strictObject({ id: text, name: text })).max(1000),
  undelivered: z
    .array(
      z.strictObject({
        to: text,
        text: z.string().max(65536),
        subject: text.optional(),
        attachmentNames: z.array(text).max(100).optional(),
      }),
    )
    .max(1000),
  /** Agent rules that named a machine and were removed. */
  rules: z.array(text).max(1000),
  /** Old files that couldn't be read. They are kept beside their name. */
  unreadable: z.array(text).max(10),
});
export type LinksReplaced = z.infer<typeof linksReplaced>;

export interface LinksReplacedCalls {
  /** Null when there is nothing left to show. */
  get(): Promise<NetworkResult<LinksReplaced | null>>;
  /** One machine or person by `id`, or null for the whole notice. */
  dismiss(id: string | null): Promise<NetworkResult<LinksReplaced | null>>;
}
