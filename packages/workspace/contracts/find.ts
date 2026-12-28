import * as z from 'zod';

// One search over every agent of a machine that the asker may use. See docs/plans/2026-12-28-search.plan.md.

export const FIND_LIMITS = {
  /** Of one folder or one terminal. */
  place: 200,
  all: 1000,
  ms: 3000,
  /** Characters of a line around its match. */
  text: 240,
  /** Bytes of one answer. Calls don't take turns with other messages, so a clicked file would wait behind a large one. */
  part: 64 * 1024,
  term: 1000,
} as const;

export const findKind = z.enum(['files', 'text', 'terminal']);
export type FindKind = z.infer<typeof findKind>;

export const findQuery = z.strictObject({
  kind: findKind,
  term: z.string().min(1).max(FIND_LIMITS.term),
  /** Only this agent. Without it, every agent on the machine that the asker may use. */
  session: z.string().min(1).optional(),
  matchCase: z.boolean().optional(),
  wholeWord: z.boolean().optional(),
  regex: z.boolean().optional(),
});
export type FindQuery = z.infer<typeof findQuery>;

/**
 * `start` ends the search this window had before. `next` waits for more of it. The answers are asked for one at a
 * time, so a slow connection is never sent hits that nobody wants any more.
 */
export const findRequest = z.discriminatedUnion('do', [
  z.strictObject({ do: z.literal('start'), id: z.string().min(1).max(64), query: findQuery }),
  z.strictObject({ do: z.literal('next'), id: z.string().min(1).max(64) }),
  z.strictObject({ do: z.literal('stop'), id: z.string().min(1).max(64) }),
]);
export type FindRequest = z.infer<typeof findRequest>;

const span = z.tuple([z.int().nonnegative(), z.int().nonnegative()]);
const inFile = {
  session: z.string(),
  root: z.string(),
  /** Absolute. */
  path: z.string(),
  /** Below `root`, with `/`. */
  rel: z.string(),
};
export const findHit = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('files'), ...inFile, score: z.number() }),
  z.strictObject({
    kind: z.literal('text'),
    ...inFile,
    line: z.int().positive(),
    text: z.string(),
    /** Where the match starts and ends in `text`. */
    at: span,
  }),
  z.strictObject({
    kind: z.literal('terminal'),
    session: z.string(),
    /** Lines with the same text below this one, so the pane can pick the same one of several. */
    sameBelow: z.int().nonnegative(),
    text: z.string(),
    at: span,
  }),
]);
export type FindHit = z.infer<typeof findHit>;

export const findReply = z.strictObject({
  hits: z.array(findHit),
  /** Absent while there is more to ask for. `stopped`: another search took its place. */
  end: z.enum(['all', 'limit', 'time', 'stopped', 'invalid']).optional(),
  /** Folders and terminals the asker may read that could not be searched. */
  skipped: z.int().nonnegative(),
});
export type FindReply = z.infer<typeof findReply>;

export interface FindCalls {
  find(request: FindRequest): Promise<FindReply>;
}
