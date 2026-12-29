import type { NetworkResult } from '@conduit/protocol/network/result';
import * as z from '@conduit/protocol/zod-mini';

const text = z.string().check(z.maxLength(200));

/** What the old machine and person links left behind, for the one notice in Machines. No keys, addresses or tokens. */
export const linksReplaced = z.strictObject({
  machines: z
    .array(z.strictObject({ id: text, name: text, system: z.nullable(text) }))
    .check(z.maxLength(1000)),
  people: z.array(z.strictObject({ id: text, name: text })).check(z.maxLength(1000)),
  undelivered: z
    .array(
      z.strictObject({
        to: text,
        text: z.string().check(z.maxLength(65536)),
        subject: z.optional(text),
        attachmentNames: z.optional(z.array(text).check(z.maxLength(100))),
      }),
    )
    .check(z.maxLength(1000)),
  /** Agent rules that named a machine and were removed. */
  rules: z.array(text).check(z.maxLength(1000)),
  /** Old files that couldn't be read. They are kept beside their name. */
  unreadable: z.array(text).check(z.maxLength(10)),
});
export type LinksReplaced = z.infer<typeof linksReplaced>;

export interface LinksReplacedCalls {
  /** Null when there is nothing left to show. */
  get(): Promise<NetworkResult<LinksReplaced | null>>;
  /** One machine or person by `id`, or null for the whole notice. */
  dismiss(id: string | null): Promise<NetworkResult<LinksReplaced | null>>;
}
