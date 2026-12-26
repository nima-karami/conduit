import { describe, expect, it } from 'vitest';
import { parseStrictJson } from './strict-json';

/** The pattern this reader had before the faster one, kept as the measure of what it must accept. */
const before = /"([^"\\]|\\[\s\S])*"\s*:?|[{}]/g;
function reference(input: string): unknown {
  const parsed: unknown = JSON.parse(input);
  const objects: Set<string>[] = [];
  for (const [text] of input.matchAll(before)) {
    if (text === '{') objects.push(new Set());
    else if (text === '}') objects.pop();
    else {
      const isKey = text.endsWith(':');
      const value: string = JSON.parse(isKey ? text.slice(0, -1) : text);
      if (/\p{Surrogate}/u.test(value)) throw new Error('Invalid Unicode');
      if (isKey) {
        const keys = objects[objects.length - 1];
        if (keys.has(value)) throw new Error('Duplicate JSON key');
        keys.add(value);
      }
    }
  }
  return parsed;
}
const outcome = (read: (input: string) => unknown, input: string) => {
  try {
    return JSON.stringify(read(input));
  } catch {
    return 'refused';
  }
};

/** The same numbers on every run, so a failure can be repeated. */
function numbers(seed: number) {
  let state = seed;
  return (below: number) => {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
    return Math.floor((state / 2 ** 32) * below);
  };
}
const pieces = [
  'a',
  'b',
  '\\"',
  '\\\\',
  '\\n',
  '\\u0061',
  '\\ud83d',
  '\\ude00',
  '😀',
  '{',
  '}',
  ':',
];
const spaces = ['', '', ' ', '\n\t'];

describe('parseStrictJson', () => {
  it('accepts and refuses what it did before', () => {
    const next = numbers(7);
    const pick = (from: string[]) => from[next(from.length)];
    const text = () => `"${Array.from({ length: next(4) }, () => pick(pieces)).join('')}"`;
    const value = (depth: number): string => {
      const kind = next(depth > 3 ? 2 : 4);
      if (kind === 0) return text();
      if (kind === 1) return pick(['1', 'true', 'null', '-2.5e3']);
      const items = Array.from({ length: next(4) }, () =>
        kind === 2
          ? value(depth + 1)
          : `${text()}${pick(spaces)}:${pick(spaces)}${value(depth + 1)}`,
      ).join(`,${pick(spaces)}`);
      return kind === 2 ? `[${items}]` : `{${items}}`;
    };
    const seen = { accepted: 0, refused: 0, broken: 0 };
    for (let i = 0; i < 20_000; i++) {
      let input = value(0);
      if (i % 4 === 0) {
        const at = next(input.length);
        input = input.slice(0, at) + pick(['"', '\\', '{', '}', '']) + input.slice(at + 1);
        seen.broken++;
      }
      const expected = outcome(reference, input);
      expect(outcome(parseStrictJson, input), input).toBe(expected);
      seen[expected === 'refused' ? 'refused' : 'accepted']++;
    }
    // Both answers must be common, or the comparison would say little.
    expect(Math.min(seen.accepted, seen.refused)).toBeGreaterThan(2000);
  });

  it('refuses a repeated name however it is written', () => {
    expect(() => parseStrictJson('{"a":1,"\\u0061" :2}')).toThrow('Duplicate');
    expect(parseStrictJson('{"a":{"a":"a"},"b":["a","a"]}')).toEqual({
      a: { a: 'a' },
      b: ['a', 'a'],
    });
  });

  it('reads one string of four million characters', () => {
    const long = 'x\n'.repeat(1_300_000);
    expect(parseStrictJson(JSON.stringify(long), 4 * 1024 * 1024)).toBe(long);
  });
});
