import { SEARCH_PATTERNS_MAX, SEARCH_TEXT_MAX } from '@conduit/workspace/content-search';
import { z } from 'zod';

const text = z.string().min(1),
  root = text,
  sessionId = text,
  requestId = z.number(),
  flag = z.boolean().optional();
const scope = z.enum(['everything', 'tracked']).optional();
export const searchMessages = z.discriminatedUnion('type', [
  z.strictObject({
    type: z.literal('requestProject'),
    path: text,
    sessionId: sessionId.optional(),
    auto: flag,
  }),
  z.strictObject({
    type: z.literal('indexProject'),
    root,
    seeds: z.array(text).optional(),
    incremental: flag,
  }),
  z.strictObject({
    type: z.literal('resolveModule'),
    sessionId,
    requestId,
    fromFile: text,
    specifier: text,
  }),
  z.strictObject({ type: z.literal('pathExists'), path: text }),
  z.strictObject({
    type: z.literal('resolvePathToken'),
    sessionId,
    requestId,
    tokens: z.array(
      z.strictObject({ alts: z.array(z.string()), target: z.literal('uri').optional() }),
    ),
  }),
  z.strictObject({
    type: z.literal('searchFiles'),
    root,
    sessionId,
    scope,
    fresh: z.literal(true).optional(),
    query: z.string(),
  }),
  z.strictObject({
    type: z.literal('contentSearch'),
    root,
    sessionId,
    requestId,
    scope,
    query: z.strictObject({
      text: z.string().max(SEARCH_TEXT_MAX),
      matchCase: flag,
      wholeWord: flag,
      regex: flag,
      include: z.string().max(SEARCH_PATTERNS_MAX).optional(),
      exclude: z.string().max(SEARCH_PATTERNS_MAX).optional(),
    }),
  }),
]);
