import { describe, expect, it } from 'vitest';
import type { Box } from './piece';
import { type Member, type Place, Sections } from './sections';

const at = (id: string, ...box: [number, number, number, number]): Place => ({
  id,
  box,
  radius: 14,
});
const TWO = [at('left', 12, 80, 244, 888), at('main', 255, 80, 1428, 888)];
const THREE = [
  at('left', 12, 80, 276, 888),
  at('main', 287, 80, 1032, 888),
  at('right', 1043, 80, 1428, 888),
];
const FULL = [at('main', 12, 80, 1428, 888)];
const CARDS = [
  at('a', 12, 80, 714, 474),
  at('b', 725, 80, 1428, 474),
  at('c', 12, 485, 714, 888),
  at('d', 725, 485, 1428, 888),
];
const PAGES = [TWO, THREE, FULL, CARDS];

const standing = (page: readonly Place[]) => {
  const sections = new Sections();
  sections.rest(page);
  return sections;
};
const run = (sections: Sections, seconds: number) => {
  for (let at = 0; at < seconds; at += 1 / 60) sections.step(1 / 60);
};
const member = (sections: Sections, id: string): Member => {
  const found = sections.get(id);
  if (!found) throw new Error(`no ${id}`);
  return found;
};
const covered = (sections: Sections, x: number, y: number) =>
  sections.members.some(({ body }) => {
    const [l, t, r, b] = body.clear;
    return x >= l && x <= r && y >= t && y <= b;
  });
const expectPage = (sections: Sections, page: readonly Place[]) => {
  expect(sections.moving).toBe(false);
  expect(sections.members.map(({ id }) => id).sort()).toEqual(page.map(({ id }) => id).sort());
  for (const { id, box } of page) {
    const { body } = member(sections, id);
    for (const [edge, string] of body.at.entries())
      for (const point of string) expect(point).toBeCloseTo(box[edge], 5);
  }
};

it('ends every change exactly at the page', () => {
  for (const from of PAGES)
    for (const to of PAGES) {
      if (from === to) continue;
      const sections = standing(from);
      expect(sections.turn(to)).toBe(true);
      run(sections, 2.5);
      expectPage(sections, to);
    }
});

it('does nothing for a page with the same places', () => {
  const sections = standing(TWO);
  expect(sections.turn(TWO.map((place) => ({ ...place })))).toBe(false);
  expect(sections.moving).toBe(false);
});

it('does not touch a section that keeps its place', () => {
  const sections = standing(THREE);
  sections.turn([THREE[0], at('main', 287, 80, 1428, 888)]);
  for (let i = 0; i < 60; i++) {
    sections.step(1 / 60);
    expect(member(sections, 'left').box).toEqual(THREE[0].box);
    expect(member(sections, 'left').kin.size).toBe(0);
  }
});

it('lets only those of one merge reach for each other', () => {
  const sections = standing(THREE);
  sections.turn(TWO);
  run(sections, 0.1);
  const main = member(sections, 'main');
  expect([...main.kin].map(({ box }) => box[2])).toEqual([1428]);
  expect(main.reach.value).toBeGreaterThan(5);
  expect(member(sections, 'left').kin.size).toBe(0);
  expect(member(sections, 'left').reach.value).toBe(0);
});

it('closes a seam from its middle to its ends', () => {
  const sections = standing(THREE);
  sections.turn([THREE[0], at('main', 287, 80, 1428, 888)]);
  run(sections, 0.12);
  const right = member(sections, 'main').body.at[2];
  expect(right[12]).toBeGreaterThan(right[0] + 10);
});

it('begins a split as exactly the shape there was', () => {
  const sections = standing(FULL);
  sections.turn(THREE);
  for (let x = 13; x < 1428; x += 9)
    for (let y = 81; y < 888; y += 50) expect(covered(sections, x, y)).toBe(true);
  expect(sections.members.every(({ kin }) => kin.size === 2)).toBe(true);
});

it('draws no line where a section is about to part', () => {
  const sections = standing(FULL);
  sections.turn(THREE);
  expect(sections.members.every(({ reach }) => reach.value > 30)).toBe(true);
});

it('parts what a section gives away from what comes in at the same time, too', () => {
  const sections = standing([at('list', 12, 80, 276, 888), at('doc', 287, 80, 1428, 888)]);
  sections.turn([at('main', 12, 80, 1428, 845), at('bottom', 12, 856, 1428, 888)]);
  const bottom = member(sections, 'bottom');
  expect(bottom.kin.size).toBe(sections.members.length - 1);
});

it('shows nothing in the round corners of an edge on its way, and all of it at rest', () => {
  const sections = standing(THREE);
  sections.turn([THREE[0], at('main', 287, 80, 1428, 888)]);
  run(sections, 0.05);
  const main = member(sections, 'main');
  expect(main.window[2]).toBeCloseTo(main.body.clear[2] - 7, 5);
  run(sections, 2.5);
  expect(main.window).toEqual(main.target);
});

it('keeps the form of a flat bar', () => {
  const sections = standing([at('main', 287, 117, 1032, 845), at('bottom', 287, 856, 1032, 888)]);
  sections.turn([at('main', 287, 117, 1380, 845), at('bottom', 287, 856, 1380, 888)]);
  for (let i = 0; i < 20; i++) {
    sections.step(1 / 60);
    const [, , right] = member(sections, 'bottom').body.at;
    expect(Math.max(...right) - Math.min(...right)).toBeLessThan(8);
  }
});

describe('interrupted', () => {
  const edges = (sections: Sections): Box => {
    const boxes = sections.members.map(({ body }) => body.clear);
    return [
      Math.min(...boxes.map((box) => box[0])),
      Math.min(...boxes.map((box) => box[1])),
      Math.max(...boxes.map((box) => box[2])),
      Math.max(...boxes.map((box) => box[3])),
    ];
  };

  it('two that had not yet become one are still two, and part along the seam they were closing', () => {
    const sections = standing(THREE);
    sections.turn(FULL);
    run(sections, 0.2);
    const before = sections.members.map(({ box }) => box);
    sections.turn(THREE);
    expect(sections.members).toHaveLength(3);
    expect(new Set(sections.members.map(({ box }) => box))).toEqual(new Set(before));
    expect(member(sections, 'main').kin.size).toBe(2);
    expect([...member(sections, 'left').cut]).toEqual([2]);
    run(sections, 2.5);
    expectPage(sections, THREE);
  });

  it('comes to rest whenever Settings is left', () => {
    const settings = TWO;
    const editor = [
      THREE[0],
      at('main', 287, 117, 1032, 845),
      at('bottom', 287, 856, 1032, 888),
      THREE[2],
    ];
    const moving: number[] = [];
    for (let frames = 1; frames <= 70; frames++) {
      const sections = standing(editor);
      sections.turn(settings);
      for (let i = 0; i < frames; i++) sections.step(1 / 60);
      sections.turn(editor);
      run(sections, 2.5);
      if (sections.moving) moving.push(frames);
      else expectPage(sections, editor);
    }
    expect(moving).toEqual([]);
  });

  it('goes on from the shapes there are, at any moment and more than once', () => {
    for (const wait of [0.03, 0.14, 0.2, 0.3, 0.5])
      for (const [a, b, c] of [
        [THREE, FULL, CARDS],
        [CARDS, TWO, THREE],
        [TWO, CARDS, FULL],
      ]) {
        const sections = standing(a);
        for (const next of [b, c, a]) {
          const before = edges(sections);
          sections.turn(next);
          for (const [i, edge] of edges(sections).entries()) expect(edge).toBeCloseTo(before[i], 3);
          for (const { box } of sections.members) {
            expect(box[2]).toBeGreaterThan(box[0]);
            expect(box[3]).toBeGreaterThan(box[1]);
          }
          run(sections, wait);
        }
        run(sections, 2.5);
        expectPage(sections, a);
      }
  });
});
