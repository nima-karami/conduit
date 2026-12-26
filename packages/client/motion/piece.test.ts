import { describe, expect, it } from 'vitest';
import { inSteps } from './frames';
import { type Box, joinedTo, Piece, tuckedInto } from './piece';

const run = (piece: Piece, seconds: number) => inSteps(seconds, (part) => piece.step(part));

describe('a piece', () => {
  it('stretches: the edge that leads is ahead of the one that trails', () => {
    const piece = new Piece([0, 0, 100, 100], 14);
    piece.to([200, 0, 300, 100], 14, 1);
    run(piece, 0.08);
    const [left, , right] = piece.box;
    expect(right - 100).toBeGreaterThan(left);
    expect(right - left).toBeGreaterThan(100);
  });

  it('arrives, and is still', () => {
    const piece = new Piece([0, 0, 100, 100], 14);
    piece.to([50, 60, 400, 500], 8, 1);
    run(piece, 3);
    piece.box.forEach((edge, i) => {
      expect(edge).toBeCloseTo([50, 60, 400, 500][i], 1);
    });
    expect(piece.unrest).toBeLessThan(0.8);
  });

  it('keeps its place and its speed when it is sent elsewhere on the way', () => {
    const piece = new Piece([0, 0, 100, 100], 14);
    piece.to([200, 0, 300, 100], 14, 1);
    run(piece, 0.1);
    const before = piece.box;
    piece.to([0, 0, 100, 100], 14, 1);
    expect(piece.box).toEqual(before);
    run(piece, 0.01);
    expect(piece.box[2]).toBeGreaterThan(before[2]);
  });
});

const inside = (inner: Box, outer: Box) =>
  inner[0] >= outer[0] && inner[1] >= outer[1] && inner[2] <= outer[2] && inner[3] <= outer[3];

it('waits for its turn inside its home, whatever the size of either', () => {
  const home: Box = [287, 80, 1077, 888];
  for (const box of [
    [1088, 80, 1428, 888],
    [0, 80, 276, 888],
    [300, 840, 1070, 888],
  ] as Box[])
    expect(inside(tuckedInto(home, box), home)).toBe(true);
});

it('reaches into what it is joined to, from whichever side it hangs', () => {
  expect(joinedTo([12, 12, 1428, 69], [1196, 69, 1416, 204])).toEqual([1196, 29, 1416, 204]);
  expect(joinedTo([12, 12, 1428, 69], [100, -90, 300, 12])).toEqual([100, -90, 300, 52]);
});
