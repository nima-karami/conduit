import * as z from '@conduit/protocol/zod-mini';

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
  /** Characters of a term that file names are matched against; the rest is cut off. */
  name: 256,
  /** The longest path Windows takes. */
  path: 32768,
  session: 128,
} as const;

export const findKind = z.enum(['files', 'text', 'terminal']);
export type FindKind = z.infer<typeof findKind>;

export const findQuery = z.strictObject({
  kind: findKind,
  // One line: no hit spans lines, and a term that does would be matched against whole files.
  term: z.string().check(z.minLength(1), z.maxLength(FIND_LIMITS.term), z.regex(/^[^\r\n]*$/)),
  /** Only this agent. Without it, every agent on the machine that the asker may use. */
  session: z.optional(z.string().check(z.minLength(1))),
  matchCase: z.optional(z.boolean()),
  wholeWord: z.optional(z.boolean()),
  regex: z.optional(z.boolean()),
});
export type FindQuery = z.infer<typeof findQuery>;

/**
 * `start` ends the search this window had before. `next` waits for more of it. The answers are asked for one at a
 * time, so a slow connection is never sent hits that nobody wants any more.
 */
export const findRequest = z.discriminatedUnion('do', [
  z.strictObject({
    do: z.literal('start'),
    id: z.string().check(z.minLength(1), z.maxLength(64)),
    query: findQuery,
  }),
  z.strictObject({ do: z.literal('next'), id: z.string().check(z.minLength(1), z.maxLength(64)) }),
  z.strictObject({ do: z.literal('stop'), id: z.string().check(z.minLength(1), z.maxLength(64)) }),
]);
export type FindRequest = z.infer<typeof findRequest>;

const span = z.tuple([z.int().check(z.nonnegative()), z.int().check(z.nonnegative())]);
const session = z.string().check(z.maxLength(FIND_LIMITS.session));
const path = z.string().check(z.maxLength(FIND_LIMITS.path));
const shown = {
  text: z.string().check(z.maxLength(FIND_LIMITS.text)),
  /** Where the match starts and ends in `text`. */
  at: span,
};
const inside = ({ text, at: [from, to] }: { text: string; at: [number, number] }) =>
  from <= to && to <= text.length;
const inFile = {
  session,
  root: path,
  /** Absolute. */
  path,
  /** Below `root`, with `/`. */
  rel: path,
};
export const findHit = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('files'), ...inFile, score: z.number() }),
  z
    .strictObject({
      kind: z.literal('text'),
      ...inFile,
      line: z.int().check(z.positive()),
      /** 1-based, in the file's own line, which `text` may show without its indent. */
      column: z.int().check(z.positive()),
      ...shown,
    })
    .check(z.refine(inside)),
  z
    .strictObject({
      kind: z.literal('terminal'),
      session,
      /** Lines with the same text below this one, so the pane can pick the same one of several. */
      sameBelow: z.int().check(z.nonnegative()),
      ...shown,
    })
    .check(z.refine(inside)),
]);
export type FindHit = z.infer<typeof findHit>;

export const findReply = z.strictObject({
  hits: z.array(findHit).check(z.maxLength(FIND_LIMITS.all)),
  /** Absent while there is more to ask for. `stopped`: another search took its place. */
  end: z.optional(z.enum(['all', 'limit', 'time', 'stopped', 'invalid'])),
  /** Folders and terminals the asker may read that could not be searched. */
  skipped: z.int().check(z.nonnegative()),
});
export type FindReply = z.infer<typeof findReply>;

interface TerminalRow {
  isWrapped: boolean;
  length: number;
  translateToString(trimRight?: boolean): string;
  getCell(x: number): { getChars(): string; getWidth(): number } | undefined;
}
export interface TerminalRows {
  length: number;
  getLine(y: number): TerminalRow | undefined;
}
export interface TerminalRowLine {
  text: string;
  firstRow: number;
  /** Where each of its rows starts in `text`. */
  rowStarts: number[];
}

/** A wide character that didn't fit leaves the last cell of its row empty, which is no part of the line. */
function leftEmpty(row: TerminalRow, next: TerminalRow | undefined): boolean {
  if (!next?.isWrapped || next.getCell(0)?.getWidth() !== 2) return false;
  const last = row.getCell(row.length - 1);
  return last?.getChars() === '' && last.getWidth() === 1;
}

/**
 * A terminal's lines, wrapped rows joined. The engine searches these and the pane looks for a hit among the same,
 * though the two differ in width and in how wide they take some characters.
 */
export function terminalRowLines(buffer: TerminalRows): TerminalRowLine[] {
  const lines: TerminalRowLine[] = [];
  for (let y = 0; y < buffer.length; y++) {
    const row = buffer.getLine(y);
    if (!row) continue;
    // A row that wraps is full, so its spaces are part of the line.
    let text = row.translateToString(false);
    if (leftEmpty(row, buffer.getLine(y + 1))) text = text.slice(0, -1);
    const line = row.isWrapped ? lines.at(-1) : undefined;
    if (line) {
      line.rowStarts.push(line.text.length);
      line.text += text;
    } else lines.push({ text, firstRow: y, rowStarts: [0] });
  }
  for (const line of lines) line.text = line.text.trimEnd();
  return lines;
}

export interface FindCalls {
  find(request: FindRequest): Promise<FindReply>;
}
