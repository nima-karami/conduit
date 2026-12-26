import { describe, expect, it } from 'vitest';
import type { Box } from './piece';
import { Pour, restOf, type Source } from './pour';

const FIELD: Box = [100, 200, 300, 238];
const joined = (host: Box, toward: 1 | 3): Source => ({ kind: 'joined', toward, host, radius: 7 });
const DOWN = joined(FIELD, 3);
const UP = joined(FIELD, 1);
const BELOW: Box = [100, 238, 300, 400];
const ABOVE: Box = [100, 40, 300, 200];
const BUTTON: Box = [272, 200, 300, 228];
const MENU: Box = [80, 228, 300, 400];

function run(pour: Pour, seconds: number, each: (pour: Pour) => void = () => {}) {
  for (let t = 0; t < seconds; t += 1 / 120) {
    pour.step(1 / 120);
    each(pour);
  }
}
const opened = (panel: Box, source: Source, pressed?: number) => {
  const pour = new Pour(panel, 10, source, pressed);
  pour.open(panel, 10);
  return pour;
};
const rounded = (box: Box) => box.map(Math.round);

describe('at rest', () => {
  it('a list as wide as its field reaches into it, so no round corner shows between them', () => {
    expect(restOf(BELOW, 10, DOWN)).toEqual({ list: [100, 220, 300, 400], neck: FIELD });
    expect(restOf(ABOVE, 10, UP)).toEqual({ list: [100, 40, 300, 218], neck: FIELD });
  });
  it('a button reaches into a wider menu', () => {
    const rest = restOf(MENU, 10, joined(BUTTON, 3));
    expect(rest).toEqual({ list: MENU, neck: [272, 200, 300, 246] });
  });
  it('a menu at a point is only itself', () => {
    expect(restOf(MENU, 10, { kind: 'point', x: 80, y: 228 })).toEqual({ list: MENU, neck: null });
  });
});

describe('opening', () => {
  it('begins inside its field, where that was pressed', () => {
    const { box } = opened(BELOW, DOWN, 180);
    expect(box[1]).toBeGreaterThan(FIELD[1]);
    expect(box[3]).toBeLessThan(FIELD[3]);
    expect((box[0] + box[2]) / 2).toBe(180);
  });
  it('comes from the chevron when no place was pressed', () => {
    const { box } = opened(BELOW, DOWN);
    expect((box[0] + box[2]) / 2).toBe(260);
  });
  it.each([
    ['down', BELOW, DOWN, 3, 1],
    ['up', ABOVE, UP, 1, -1],
  ] as const)('runs %s with the pressed place ahead', (_, panel, source, edge, out) => {
    const pour = opened(panel, source, 140);
    run(pour, 0.12);
    const front = pour.list.at[edge];
    // Of 24 points, the pressed place is near the fifth.
    expect(front[4] * out).toBeGreaterThan(front[20] * out + 20);
    run(pour, 1.5);
    expect(pour.isMoving).toBe(false);
    expect(rounded(pour.box)).toEqual(restOf(panel, 10, source).list);
  });
  it('stays one shape with its field all the way', () => {
    const pour = opened(BELOW, DOWN, 140);
    run(pour, 1, ({ list }) => expect(list.box[1]).toBeLessThan(FIELD[3]));
  });
  it('grows from a point to every side', () => {
    const pour = opened(MENU, { kind: 'point', x: 120, y: 300 });
    expect(pour.box).toEqual([114, 294, 126, 306]);
    expect(pour.neck).toBeNull();
    run(pour, 1.5);
    expect(rounded(pour.box)).toEqual(MENU);
  });
  it('comes out of the side of the row that opened it', () => {
    const row: Box = [80, 300, 300, 334];
    const pour = opened([300, 300, 480, 420], { kind: 'side', toward: 2, row });
    expect(pour.box[2]).toBeLessThan(300);
    run(pour, 1.5);
    expect(rounded(pour.box)).toEqual([300, 300, 480, 420]);
  });
  it('is at its end at once where nothing moves', () => {
    const pour = Pour.standing(BELOW, 10, DOWN);
    expect(pour.isMoving).toBe(false);
    expect(pour.box).toEqual(restOf(BELOW, 10, DOWN).list);
  });
});

describe('closing', () => {
  it('goes back into its field, the place of the pressed row last', () => {
    const pour = Pour.standing(BELOW, 10, DOWN);
    pour.close(DOWN, 140);
    run(pour, 0.08);
    expect(pour.list.at[3][4]).toBeGreaterThan(pour.list.at[3][22] + 10);
    expect(pour.isOver).toBe(false);
    run(pour, 0.8);
    expect(pour.isOver).toBe(true);
    expect(pour.box[3]).toBeLessThan(FIELD[3]);
  });
  it('its field takes it with a ripple', () => {
    const pour = Pour.standing(BELOW, 10, DOWN);
    pour.close(DOWN, 200);
    let furthest = 0;
    run(pour, 0.8, ({ neck }) => {
      furthest = Math.max(furthest, ...(neck?.at[3] ?? []));
    });
    expect(furthest).toBeGreaterThan(FIELD[3] + 1);
  });
  it('goes along with a field that is scrolled away under it', () => {
    const pour = Pour.standing(BELOW, 10, DOWN);
    pour.close(DOWN, 140);
    run(pour, 0.06);
    const { box } = pour;
    pour.follow(joined([100, 150, 300, 188], 3));
    expect(rounded(pour.box)).toEqual(rounded([box[0], box[1] - 50, box[2], box[3] - 50]));
    expect(pour.neck?.box).toMatchObject({ 1: pour.neck?.at[1][0] });
    run(pour, 0.8);
    expect(pour.isOver).toBe(true);
    expect(rounded(pour.neck?.box ?? FIELD)).toEqual([100, 150, 300, 188]);
  });
  it('opens again from where it is', () => {
    const pour = Pour.standing(BELOW, 10, DOWN);
    pour.close(DOWN);
    run(pour, 0.06);
    const { box } = pour;
    pour.open(BELOW, 10);
    expect(pour.box).toEqual(box);
    run(pour, 1.5);
    expect(rounded(pour.box)).toEqual(restOf(BELOW, 10, DOWN).list);
  });
});
