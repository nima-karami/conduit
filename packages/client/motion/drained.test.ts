// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Drained } from './drained';
import type { Box } from './piece';

const ROW: Box = [20, 200, 260, 230];
const NOTICE: Box = [900, 700, 1200, 748];
const PAINT = { fill: 'rgb(8, 8, 12)', edge: 'rgb(40, 40, 44)' };
const rounded = (box: Box) => box.map(Math.round);
let now = 0;

beforeEach(() => {
  now = 1000;
  vi.stubGlobal('innerHeight', 800);
  vi.spyOn(performance, 'now').mockImplementation(() => now);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function run(drop: Drained, seconds: number) {
  for (let t = 0; t < seconds; t += 1 / 120) {
    now += 1000 / 120;
    drop.step(1 / 120);
  }
}
const removed = () => new Drained(ROW, 6, PAINT, 240);

it('drains towards the place that was pressed', () => {
  const drop = removed();
  expect(rounded(drop.box)).toEqual(ROW);
  run(drop, 0.12);
  const [left, , right] = drop.box;
  expect(left - ROW[0]).toBeGreaterThan(ROW[2] - right + 20);
});

it('falls out of the window where no notice takes it', () => {
  const drop = removed();
  run(drop, 0.15);
  expect(drop.isOver).toBe(false);
  run(drop, 1.5);
  expect(drop.isOver).toBe(true);
});

it('becomes its notice, also one that comes while it falls', () => {
  for (const wait of [0.05, 0.3]) {
    const drop = removed();
    run(drop, wait);
    drop.become(NOTICE, 10);
    run(drop, 2.5);
    expect(rounded(drop.box)).toEqual(NOTICE);
    expect(drop.unrest).toBe(0);
    expect(drop.isOver).toBe(false);
  }
});

it('falls when its notice goes', () => {
  const drop = removed();
  drop.become(NOTICE, 10);
  run(drop, 2);
  drop.leave();
  run(drop, 1.5);
  expect(drop.isOver).toBe(true);
  expect(drop.box[1]).toBeGreaterThan(800);
});

it.each(['the notice goes first', 'the row comes first'])(
  'goes back into its row when that is undone: %s',
  (order) => {
    const drop = removed();
    drop.become(NOTICE, 10);
    run(drop, 2);
    if (order === 'the row comes first') {
      drop.restore(ROW, 6, false);
      run(drop, 0.1);
      expect(rounded(drop.box)).toEqual(NOTICE);
      drop.leave();
    } else {
      drop.leave();
      run(drop, 0.05);
      drop.restore(ROW, 6, true);
    }
    run(drop, 1.5);
    expect(drop.isOver).toBe(true);
    for (const [i, edge] of drop.box.entries()) expect(Math.abs(edge - ROW[i])).toBeLessThan(4);
  },
);
