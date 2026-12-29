import { describe, expect, it } from 'vitest';
import * as classic from 'zod';
import * as mini from './zod-mini';

const classicCode = classic
  .string()
  .refine((value) => value.length >= 2, 'Use at least two characters')
  .transform((value) => value.toUpperCase())
  .default('START');
const miniCode = mini._default(
  mini.pipe(
    mini.string().check(mini.refine((value) => value.length >= 2, 'Use at least two characters')),
    mini.transform((value: string) => value.toUpperCase()),
  ),
  'START',
);
const full = classic.strictObject({ inner: classic.strictObject({ code: classicCode }) });

describe.each([
  [
    'Classic inside Mini',
    mini.strictObject({ inner: classic.strictObject({ code: classicCode }) }),
  ],
  ['Mini inside Classic', classic.strictObject({ inner: mini.strictObject({ code: miniCode }) })],
])('%s', (_, mixed) => {
  it.each([
    { inner: {} },
    { inner: { code: 'mixed' } },
    { inner: { code: 'x' } },
    { inner: { code: 12 } },
    { inner: { code: 'valid', unexpected: true } },
    { inner: {}, unexpected: true },
  ])('matches an all-Classic schema for %j', (input) => {
    const old = full.safeParse(input);
    const next = mixed.safeParse(input);
    if (old.success) expect(next).toEqual(old);
    else {
      expect(next.success).toBe(false);
      if (!next.success) expect(next.error.issues).toEqual(old.error.issues);
    }
  });
});
