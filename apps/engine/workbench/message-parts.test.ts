import { describe, expect, it } from 'vitest';
import { messageParts } from './message-parts';

const parts = (message: unknown, size?: number) => [...messageParts(message, size)];
const joined = (message: unknown, size?: number) => JSON.parse(parts(message, size).join(''));

describe('a large message in parts', () => {
  it('joins back to the same message, and no part is over the size', () => {
    const message = {
      type: 'fileContent',
      doc: { path: '/a "b"\\c', content: 'x'.repeat(1000), truncated: false, none: null },
      list: [1, 'y'.repeat(999), { deep: 'z'.repeat(50) }],
      left: undefined,
    };
    const { left: _left, ...kept } = message;
    expect(joined(message, 64)).toEqual(kept);
    expect(parts(message, 64).every((p) => p.length > 0 && p.length <= 64)).toBe(true);
  });

  it('keeps text whose characters need escapes or two code units, wherever it is cut', () => {
    for (const text of ['"\\\n\u0001'.repeat(40), '👩\u200d💻é漢'.repeat(40), '\ud83d'.repeat(40)])
      for (const size of [16, 17, 18, 19]) {
        expect(joined({ text }, size)).toEqual({ text });
        expect(parts({ text }, size).every((p) => p.length <= size)).toBe(true);
      }
  });

  it('gives a small message as one part', () => {
    expect(parts({ a: 1 })).toEqual(['{"a":1}']);
  });

  it('never turns a long text into JSON in one go', () => {
    const seen: number[] = [];
    const real = JSON.stringify;
    JSON.stringify = ((value: unknown, ...rest: []) => {
      const out = real(value, ...rest);
      seen.push(out?.length ?? 0);
      return out;
    }) as typeof JSON.stringify;
    try {
      parts({ content: 'a'.repeat(5_000_000) });
    } finally {
      JSON.stringify = real;
    }
    expect(Math.max(...seen)).toBeLessThanOrEqual(256 * 1024);
  });
});
