import { expect, it } from 'vitest';
import { FIND_LIMITS, findQuery, findReply } from './find';

const long = (length: number) => 'a'.repeat(length);
/** As long as the longest Windows path. */
const PATH = 32768;
const hit = {
  kind: 'text' as const,
  session: long(128),
  root: long(PATH),
  path: long(PATH),
  rel: long(PATH),
  line: 1,
  column: 100_000,
  text: long(FIND_LIMITS.text),
  at: [0, FIND_LIMITS.text] as [number, number],
};
const reply = (hits: object[]) => findReply.safeParse({ hits, skipped: 0 }).success;

it('takes a reply whose hits are as large as a real one can be', () => {
  expect(reply(Array(FIND_LIMITS.all).fill({ ...hit, root: 'r', path: 'p', rel: 'p' }))).toBe(true);
  expect(reply([hit])).toBe(true);
});

it.each([
  ['session', { session: long(129) }],
  ['root', { root: long(PATH + 1) }],
  ['path', { path: long(PATH + 1) }],
  ['rel', { rel: long(PATH + 1) }],
  ['text', { text: long(FIND_LIMITS.text + 1) }],
  ['a match past the text', { text: 'ab', at: [0, 3] }],
  ['a match that ends before it starts', { at: [2, 1] }],
])('refuses a hit that is out of bounds: %s', (_, over) => {
  expect(reply([{ ...hit, ...over }])).toBe(false);
});

it('refuses more hits than one search can find', () => {
  expect(reply(Array(FIND_LIMITS.all + 1).fill({ ...hit, root: 'r', path: 'p', rel: 'p' }))).toBe(
    false,
  );
});

it.each(['a\nb', 'a\r', '\n'])(
  'refuses a term with a line break, as no hit spans lines: %j',
  (term) => {
    expect(findQuery.safeParse({ kind: 'text', term }).success).toBe(false);
    expect(findQuery.safeParse({ kind: 'text', term: 'a b' }).success).toBe(true);
  },
);
