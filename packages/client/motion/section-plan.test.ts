import { describe, expect, it } from 'vitest';
import type { Box } from './piece';
import { facingEdge, planSections, type Section, shareOut } from './section-plan';

const at = (id: string, ...box: [number, number, number, number]): Section => ({ id, box });
const NAV = at('left', 12, 80, 244, 888);
const PAGE = at('main', 255, 80, 1428, 888);
const FILES = at('left', 12, 80, 276, 888);
const EDITOR = at('main', 287, 80, 1032, 888);
const SIDE = at('right', 1043, 80, 1428, 888);
const CARDS = [
  at('a', 12, 80, 714, 474),
  at('b', 725, 80, 1428, 474),
  at('c', 12, 485, 714, 888),
  at('d', 725, 485, 1428, 888),
];
const FULL = at('full', 12, 80, 1428, 888);

/** `files grows into nav`, readable in a failure. */
const say = (from: readonly Section[], to: readonly Section[]) =>
  planSections(from, to)
    .map((step) => `${from[step.from].id} ${step.kind} ${to[step.to].id}`)
    .sort();

describe('the plan', () => {
  it('leaves alone what has its place on both pages, whatever it is called', () => {
    expect(say([NAV, PAGE], [at('other', ...NAV.box), at('new', ...PAGE.box)])).toEqual([
      'left stays other',
      'main stays new',
    ]);
  });

  it('pairs by the most common ground, and says who grows and who shrinks', () => {
    const wide = at('groups', 12, 80, 344, 888);
    const narrow = at('settings', 355, 80, 1428, 888);
    expect(say([NAV, PAGE], [wide, narrow])).toEqual([
      'left grows groups',
      'main shrinks settings',
    ]);
  });

  it('counts being the same thing as common ground', () => {
    const before = [at('chat', 12, 80, 600, 888)];
    const after = [at('chat', 300, 80, 900, 888), at('files', 12, 80, 289, 888)];
    expect(say(before, after)).toContain('chat grows chat');
    expect(say([at('other', ...before[0].box)], after)).toContain('other shrinks files');
  });

  it('never pairs strangers without common ground', () => {
    const steps = planSections([at('x', 0, 0, 100, 100)], [at('y', 500, 500, 600, 600)]);
    expect(steps.map(({ kind }) => kind)).toEqual(['merges', 'splits']);
  });

  it('three become two: the one left over goes into what takes its place', () => {
    expect(say([FILES, EDITOR, SIDE], [NAV, PAGE])).toEqual([
      'left shrinks left',
      'main grows main',
      'right merges main',
    ]);
  });

  it('two become three: the new one comes out of what had its place', () => {
    expect(say([NAV, PAGE], [FILES, EDITOR, SIDE])).toEqual([
      'left grows left',
      'main shrinks main',
      'main splits right',
    ]);
  });

  it('takes a new one that comes a moment late from the one still making room for it', () => {
    const head = at('head', 255, 80, 1428, 144);
    const list = at('list', 255, 155, 535, 888);
    const detail = at('detail', 546, 155, 1428, 888);
    const late = [head, { ...list, now: [255, 155, 1300, 888] as const satisfies Box }];
    expect(say(late, [head, list, detail])).toContain('list splits detail');
  });

  it('four become one and one becomes four', () => {
    expect(planSections(CARDS, [FULL]).map(({ kind }) => kind)).toEqual([
      'grows',
      'merges',
      'merges',
      'merges',
    ]);
    expect(planSections([FULL], CARDS).map(({ kind }) => kind)).toEqual([
      'shrinks',
      'splits',
      'splits',
      'splits',
    ]);
  });

  it('gives every section exactly one part, whatever becomes what', () => {
    const pages = [[NAV, PAGE], [FILES, EDITOR, SIDE], CARDS, [FULL], []];
    for (const from of pages)
      for (const to of pages) {
        const steps = planSections(from, to);
        const old = steps.filter(({ kind }) => kind !== 'splits').map((step) => step.from);
        const now = steps.filter(({ kind }) => kind !== 'merges').map((step) => step.to);
        if (to.length) expect(old.sort()).toEqual(from.map((_, i) => i));
        if (from.length) expect(now.sort()).toEqual(to.map((_, i) => i));
      }
  });

  it('is made within a frame for the most sections there can be', () => {
    const many = Array.from({ length: 14 }, (_, i) => at(`s${i}`, i * 100, 0, i * 100 + 400, 800));
    const others = many.map(({ box }, i) => at(`t${i}`, box[0] + 30, 0, box[2] + 60, 800));
    const start = performance.now();
    planSections(many, others);
    expect(performance.now() - start).toBeLessThan(100);
  });
});

describe('the parts of a whole', () => {
  const covers = (parts: readonly Box[], x: number, y: number) =>
    parts.some(([l, t, r, b]) => x >= l && x <= r && y >= t && y <= b);

  it('leave no hole, and end where the whole ends', () => {
    for (const cut of [CARDS, [FILES, EDITOR, SIDE]]) {
      const parts = shareOut(
        FULL.box,
        cut.map(({ box }) => box),
      );
      for (let x = 13; x < 1428; x += 7)
        for (let y = 81; y < 888; y += 7) expect(covers(parts, x, y)).toBe(true);
      expect(Math.min(...parts.map(([left]) => left))).toBe(12);
      expect(Math.max(...parts.map(([, , , bottom]) => bottom))).toBe(888);
    }
  });

  it('are never inside out, however narrow the whole is just now', () => {
    for (const whole of [
      [12, 80, 90, 888],
      [12, 80, 300, 130],
    ] as Box[])
      for (const [left, top, right, bottom] of shareOut(
        whole,
        CARDS.map(({ box }) => box),
      )) {
        expect(right).toBeGreaterThan(left);
        expect(bottom).toBeGreaterThan(top);
      }
  });
});

it('knows which edge looks at a neighbour', () => {
  expect(facingEdge(EDITOR.box, SIDE.box)).toBe(2);
  expect(facingEdge(SIDE.box, EDITOR.box)).toBe(0);
  expect(facingEdge(CARDS[0].box, CARDS[2].box)).toBe(3);
  expect(facingEdge(CARDS[2].box, CARDS[0].box)).toBe(1);
});
