import {
  isPlanComment,
  MAX_COMMENT_TEXT,
  type PlanComment,
} from '@conduit/workspace/plan-comments';
import { z } from 'zod';

const id = z.string().min(1),
  text = z.string(),
  root = id,
  slug = id;
const anchor = z.strictObject({ hash: text, index: z.int().nonnegative(), snippet: text });
const patch = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('add'), comment: z.custom<PlanComment>(isPlanComment) }),
  z.strictObject({ type: z.literal('edit'), id, text: text.max(MAX_COMMENT_TEXT) }),
  z.strictObject({ type: z.literal('delete'), id }),
  z.strictObject({ type: z.literal('resolve'), id, resolved: z.boolean() }),
  z.strictObject({ type: z.literal('reattach'), id, anchor }),
  z.strictObject({
    type: z.literal('sent'),
    ids: z.array(id),
    baseline: z.strictObject({ at: text, blockHashes: z.array(text) }),
  }),
]);
export const documentMessages = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('plan:load'), root, slug }),
  z.strictObject({
    type: z.literal('plan:write'),
    root,
    slug,
    base: text.nullable(),
    markdown: text,
  }),
  z.strictObject({ type: z.literal('plan:setComments'), root, slug, patch }),
]);
export type DocumentMessage = z.output<typeof documentMessages>;
