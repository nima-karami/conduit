import { describe, expect, it } from 'vitest';
import { computeLayout } from './layered-layout';

const n = (id: string) => ({ id });
const e = (source: string, target: string) => ({ source, target });
const boxes = { xGap: 250, yGap: 10, size: () => ({ w: 50, h: 30 }) };

describe('computeLayout', () => {
  it('lays a chain out left-to-right by layer', () => {
    const pos = computeLayout([n('a'), n('b'), n('c')], [e('a', 'b'), e('b', 'c')], boxes);
    expect(pos.a.x).toBe(0);
    expect(pos.b.x).toBe(300);
    expect(pos.c.x).toBe(600);
  });

  it('places a diamond with the join one layer past its branches', () => {
    const pos = computeLayout(
      [n('a'), n('b'), n('c'), n('d')],
      [e('a', 'b'), e('a', 'c'), e('b', 'd'), e('c', 'd')],
      boxes,
    );
    expect(pos.a.x).toBe(0);
    expect(pos.b.x).toBe(300);
    expect(pos.c.x).toBe(300);
    expect(pos.d.x).toBe(600); // longest path a→b→d / a→c→d = 2
    // the two middle-layer nodes are separated vertically
    expect(pos.b.y).not.toBe(pos.c.y);
  });

  it('terminates and assigns finite layers on a cycle', () => {
    const pos = computeLayout(
      [n('a'), n('b'), n('c')],
      [e('a', 'b'), e('b', 'c'), e('c', 'a')],
      boxes,
    );
    for (const id of ['a', 'b', 'c']) {
      expect(Number.isFinite(pos[id].x)).toBe(true);
      expect(Number.isFinite(pos[id].y)).toBe(true);
    }
  });

  it('with size, layer x advances by the widest node of the previous layer plus xGap', () => {
    const widths: Record<string, number> = { a: 100, b: 250, c: 60, d: 40 };
    const pos = computeLayout(
      [n('a'), n('b'), n('c'), n('d')],
      [e('a', 'b'), e('a', 'c'), e('b', 'd'), e('c', 'd')],
      { xGap: 20, yGap: 10, size: (id) => ({ w: widths[id], h: 30 }) },
    );

    expect(pos.a.x).toBe(0);
    expect(pos.b.x).toBe(120); // 0 + width(a) 100 + xGap 20
    expect(pos.c.x).toBe(120);
    expect(pos.d.x).toBe(390); // 120 + widest of {b:250, c:60} + xGap 20
  });

  it('with size, nodes in a layer are stacked by height plus yGap', () => {
    const heights: Record<string, number> = { a: 10, b: 40, c: 80, d: 25 };
    const pos = computeLayout(
      [n('a'), n('b'), n('c'), n('d')],
      [e('a', 'b'), e('a', 'c'), e('a', 'd')],
      { xGap: 20, yGap: 10, size: (id) => ({ w: 50, h: heights[id] }) },
    );

    const column = ['b', 'c', 'd'].sort((l, r) => pos[l].y - pos[r].y);
    for (let i = 0; i < column.length - 1; i++)
      expect(pos[column[i + 1]].y - pos[column[i]].y).toBe(heights[column[i]] + 10);
  });

  it('ignores unknown endpoints and self-loops', () => {
    const pos = computeLayout([n('a'), n('b')], [e('gone', 'a'), e('a', 'a'), e('a', 'b')], boxes);
    expect(pos.a.x).toBe(0);
    expect(pos.b.x).toBe(300);
  });
});
