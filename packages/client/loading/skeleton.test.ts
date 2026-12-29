import { describe, expect, it } from 'vitest';
import { type Kind, type Segment, skeleton } from './skeleton';

const KINDS: Kind[] = [
  'code',
  'review',
  'rows',
  'history',
  'changes',
  'folders',
  'text',
  'picture',
  'page',
  'settings',
];
const BOXES = [
  [200, 120],
  [480, 320],
  [1400, 900],
] as const;
const CASES = KINDS.flatMap((kind) => BOXES.map(([width, height]) => ({ kind, width, height })));

const right = (shapes: Segment[]) => Math.max(...shapes.map(([x, , width]) => x + width));
const bottom = (shapes: Segment[]) => Math.max(...shapes.map(([, y, , height]) => y + height));

describe('skeleton', () => {
  it.each(BOXES)('keeps terminal lines at the top of a %i by %i pane', (width, height) => {
    const lines = skeleton('terminal', width, height);
    expect(lines).toHaveLength(height < 200 ? 5 : 11);
    expect(right(lines)).toBeLessThan(width);
    expect(bottom(lines)).toBeLessThanOrEqual(Math.min(height - 8, 224));
    expect(lines.map(([, y]) => y)).toEqual(lines.map(([, y]) => y).sort((a, b) => a - b));
    expect(skeleton('terminal', 24, 100)).toEqual([]);
  });
  it.each(CASES)('$kind at $width×$height is the same every time, and fills its box', (box) => {
    const { kind, width, height } = box;
    const shapes = skeleton(kind, width, height);
    expect(skeleton(kind, width, height)).toEqual(shapes);
    for (const [x, y, wide, tall] of shapes) {
      expect(x).toBeGreaterThanOrEqual(0);
      expect(y).toBeGreaterThanOrEqual(0);
      expect(wide).toBeGreaterThan(0);
      expect(tall).toBeGreaterThan(0);
      expect(x + wide).toBeLessThanOrEqual(width);
      expect(y + tall).toBeLessThanOrEqual(height);
    }
    // Down to near the foot, and across a good part of the box or of a readable line.
    expect(bottom(shapes)).toBeGreaterThan(Math.min(height - 60, height * 0.7));
    expect(right(shapes)).toBeGreaterThan(Math.min(width, 480) * 0.4);
  });

  it.each(KINDS.filter((kind) => kind !== 'picture' && kind !== 'page'))(
    'keeps the lines of %s from running across a wide window',
    (kind) => {
      for (const [, , width] of skeleton(kind, 2600, 900)) expect(width).toBeLessThanOrEqual(640);
      expect(right(skeleton(kind, 2600, 900))).toBeLessThan(1000);
    },
  );

  it('keeps a picture and a page shaped like one in a wide window', () => {
    const [[x, , width, height]] = skeleton('picture', 2600, 900);
    expect(width / height).toBeGreaterThan(1.2);
    expect(width / height).toBeLessThan(1.7);
    expect(x + width / 2).toBeCloseTo(1300);
    const [[, , paper]] = skeleton('page', 2600, 900);
    expect(paper).toBeLessThan(900);
  });

  it('leaves out what a tiny box has no room for', () => {
    for (const kind of KINDS) {
      for (const [, , width, height] of skeleton(kind, 30, 20)) {
        expect(Math.min(width, height)).toBeGreaterThan(0);
      }
    }
  });
});
