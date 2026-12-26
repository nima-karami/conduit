/**
 * AC-A8: every custom grammar tokenizes in linear time (spec 2026-10-08-language-coverage §2.3).
 * Monarch runs on the UI thread line by line, so one catastrophic regex freezes the editor. Timed
 * on Monaco's own tokenizer, starting in every state, since a state's rules only run once an
 * earlier rule has pushed it.
 */

import { describe, expect, it } from 'vitest';
import {
  grammarRegExps,
  grammarStates,
  grammarTokens,
  monarchTokenizer,
  rawTokens,
  tokenizeLines,
} from '../../../test/helpers/grammar-runner';
import { diff } from '../source-control/diff-grammar';
import { cmake } from './cmake-grammar';
import { type Grammar, gomod } from './gomod-grammar';
import { groovy } from './groovy-grammar';
import { ignore } from './ignore-grammar';
import { log } from './log-grammar';
import { makefile } from './makefile-grammar';
import { toml } from './toml-grammar';

const NEW: Record<string, Grammar> = { toml, diff, makefile, cmake, ignore };
const ALL: Record<string, Grammar> = { ...NEW, groovy, gomod, log };

/** Adversarial lines of `n` chars. Generators, so a longer line is one longer run — a rule that is
 *  quadratic in a single run's length shows it, which repeating a short line would hide. */
const ADVERSARIAL: ((n: number) => string)[] = [
  (n) => '['.repeat(n),
  (n) => `"${'a'.repeat(n - 1)}`,
  (n) => `'${'a'.repeat(n - 1)}`,
  (n) => '\\'.repeat(n),
  (n) => '$('.repeat(n / 2),
  (n) => '${'.repeat(n / 2),
  (n) => `${'1'.repeat(n - 1)}a`,
  (n) => 'a.'.repeat(n / 2),
  (n) => ' '.repeat(n),
];

/** States with each numbered family (`interp1`…`interp8`) cut to its first member: the depth
 *  states share every rule but the `next` target, so timing all of them repeats one measurement. */
function representativeStates(grammar: Grammar): string[] {
  return grammarStates(grammar).filter((state) => !/^\D+(?:[2-9]|\d{2,})$/.test(state));
}

const LINEAR_BELOW = 10;

interface Pair {
  /** Full over quarter, by the clock that shows the smaller growth. */
  ratio: number;
  fullMedian: number;
}

/**
 * Grouped samples can put scheduler stalls on one size; interleaved minima limit that bias. On a throttled machine
 * every long run holds a stall, so its processor time is read too. A quadratic rule is over the limit on both.
 */
function elapsedPair(short: () => void, full: () => void): Pair {
  short();
  full();
  const measure = (fn: () => void): { wall: number; cpu: number } => {
    const used = process.threadCpuUsage();
    const start = performance.now();
    fn();
    const wall = performance.now() - start;
    const { user, system } = process.threadCpuUsage(used);
    return { wall, cpu: (user + system) / 1000 };
  };
  const quarters: { wall: number; cpu: number }[] = [];
  const fulls: { wall: number; cpu: number }[] = [];
  for (let i = 0; i < 5; i++) {
    if (i % 2 === 0) quarters.push(measure(short));
    fulls.push(measure(full));
    if (i % 2 === 1) quarters.push(measure(short));
  }
  const growth = (clock: 'wall' | 'cpu') =>
    Math.min(...fulls.map((run) => run[clock])) / Math.min(...quarters.map((run) => run[clock]));
  const cpu = growth('cpu');
  const walls = fulls.map(({ wall }) => wall).sort((x, y) => x - y);
  return {
    // Some systems count processor time in steps longer than the short run, which then reads zero.
    ratio: cpu > 0 && Number.isFinite(cpu) ? Math.min(growth('wall'), cpu) : growth('wall'),
    fullMedian: walls[2] ?? 0,
  };
}

describe('grammar runner', () => {
  it("is Monaco's Monarch: `@@` in a rule is a literal single `@`", () => {
    const toy: Grammar = {
      conf: {},
      language: { tokenPostfix: '.t', tokenizer: { root: [[/@@x/, 'keyword']] } },
    };
    expect(tokenizeLines(toy, ['@x'])).toEqual([[['@x', 'keyword']]]);
  });
});

describe('grammar linearity', () => {
  it('tells a quadratic run from a linear one', () => {
    const steps = (count: number) => () => {
      let sum = 0;
      for (let i = 0; i < count; i++) sum = (sum + i * 7) % 1_000_003;
      expect(sum).toBeGreaterThanOrEqual(0);
    };
    const quarter = steps(4_000_000);
    expect(elapsedPair(quarter, steps(16_000_000)).ratio).toBeLessThan(LINEAR_BELOW);
    expect(elapsedPair(quarter, steps(64_000_000)).ratio).toBeGreaterThan(LINEAR_BELOW);
  });

  for (const [name, grammar] of Object.entries(ALL)) {
    // A hang guard only: linearity is checked separately by the 20k→80k ratio.
    // One run per cell, no warm-up or median: a hang is slow on its first run, and a grammar with
    // many states (groovy's interpolation depths) otherwise pays six runs for each of them.
    it(`${name} tokenizes adversarial 20 000-char lines from every state without hanging`, () => {
      for (const state of grammarStates(grammar)) {
        const tokenizer = monarchTokenizer(grammar, state);
        for (const make of ADVERSARIAL) {
          const line = make(20000);
          const start = performance.now();
          rawTokens(tokenizer, [line, '']);
          const t20k = performance.now() - start;
          expect(
            t20k,
            `${name}@${state} hang guard on ${JSON.stringify(line.slice(0, 6))}…`,
          ).toBeLessThan(2000);
        }
      }
    });
  }

  for (const [name, grammar] of Object.entries(ALL)) {
    // Independent of machine speed: quadrupling a linear rule's input quadruples its time, a
    // quadratic one's sixteen-fold. Monarch allocates a token per step, so GC lifts a linear
    // rule to ~6× at these sizes; 10× still sits well below quadratic.
    // The timeout leaves room for a quadratic rule to finish and fail the ratio, not time out.
    it(`${name} scales linearly on adversarial lines from every state`, {
      timeout: 120_000,
    }, () => {
      for (const state of representativeStates(grammar)) {
        const tokenizer = monarchTokenizer(grammar, state);
        for (const make of ADVERSARIAL) {
          // 20 000 vs 80 000 chars: the shorter run must itself take long enough that timer and
          // GC jitter can't move the ratio (CI measured 8.0–8.1 for a linear rule at 5 000).
          const short = make(20000);
          const line = make(80000);
          const { ratio, fullMedian } = elapsedPair(
            () => rawTokens(tokenizer, [short, '']),
            () => rawTokens(tokenizer, [line, '']),
          );
          if (fullMedian < 10) continue;
          expect(ratio, `${name}@${state} on ${JSON.stringify(line.slice(0, 6))}…`).toBeLessThan(
            LINEAR_BELOW,
          );
        }
      }
    });
  }

  for (const [name, grammar] of Object.entries({ ...NEW, groovy })) {
    it(`${name} has no nested quantifier in any rule`, () => {
      for (const re of grammarRegExps(grammar)) {
        expect(re.source, name).not.toMatch(/\((?:[^()\\]|\\.)*[+*}]\)[+*{]/);
      }
    });
  }

  // Groovy reuses Java's token names, which Monaco's base theme colours.
  for (const [name, grammar] of Object.entries(NEW)) {
    it(`${name} emits only already-themed tokens`, () => {
      const allowed = new Set([
        'comment',
        'keyword',
        'string',
        'number',
        'type',
        'log-error',
        '',
        'white',
      ]);
      for (const t of grammarTokens(grammar)) expect(allowed.has(t), `${name}: ${t}`).toBe(true);
    });
  }
});
