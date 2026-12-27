import { describe, expect, it } from 'vitest';
import {
  anchorPopover,
  clampMenuPosition,
  joinPopover,
  selectMenuMinWidth,
  triggerMenu,
} from './menu-position';

// Pure viewport-clamp positioning for the shared context menu.
// Given the requested cursor position, the measured menu size, and the
// viewport size, it returns a top-left that keeps the menu on-screen with an
// 8px margin whenever it fits.
describe('clampMenuPosition', () => {
  const VIEWPORT = { width: 1000, height: 800 };

  it('leaves a position untouched when the menu fits at the cursor', () => {
    const pos = clampMenuPosition({ x: 100, y: 100 }, { width: 200, height: 300 }, VIEWPORT);
    expect(pos).toEqual({ x: 100, y: 100 });
  });

  it('shifts left/up so the menu does not overflow the right/bottom edge', () => {
    const pos = clampMenuPosition({ x: 980, y: 780 }, { width: 200, height: 300 }, VIEWPORT);
    // right edge: 1000 - 200 - 8 = 792 ; bottom edge: 800 - 300 - 8 = 492
    expect(pos).toEqual({ x: 792, y: 492 });
  });

  it('pins the top-left to the 8px margin, never negative', () => {
    const pos = clampMenuPosition({ x: 0, y: 0 }, { width: 200, height: 300 }, VIEWPORT);
    expect(pos).toEqual({ x: 8, y: 8 });
  });

  it('pins top-left to the margin when the menu is larger than the viewport', () => {
    const pos = clampMenuPosition({ x: 500, y: 500 }, { width: 2000, height: 2000 }, VIEWPORT);
    // min(500, 1000-2000-8 = -1008) = -1008, then max(8, -1008) = 8
    expect(pos).toEqual({ x: 8, y: 8 });
  });

  it('clamps each axis independently', () => {
    const pos = clampMenuPosition({ x: 980, y: 100 }, { width: 200, height: 300 }, VIEWPORT);
    expect(pos).toEqual({ x: 792, y: 100 });
  });

  it('uses a custom margin when provided', () => {
    const pos = clampMenuPosition({ x: 0, y: 0 }, { width: 200, height: 300 }, VIEWPORT, 16);
    expect(pos).toEqual({ x: 16, y: 16 });
  });
});

describe('anchorPopover', () => {
  const RECT = { left: 100, right: 200, top: 10, bottom: 30 };

  it('end/below', () => {
    const p = anchorPopover(
      RECT,
      { width: 150, height: 0 },
      { align: 'end', side: 'below', gap: 4 },
    );
    expect(p).toEqual({ x: 50, y: 34 });
  });

  it('start/below', () => {
    const p = anchorPopover(
      RECT,
      { width: 150, height: 0 },
      { align: 'start', side: 'below', gap: 4 },
    );
    expect(p).toEqual({ x: 100, y: 34 });
  });

  it('end/above with height 80, gap 4', () => {
    const p = anchorPopover(
      RECT,
      { width: 150, height: 80 },
      { align: 'end', side: 'above', gap: 4 },
    );
    expect(p).toEqual({ x: 50, y: -74 });
  });

  it('start/above', () => {
    const p = anchorPopover(
      RECT,
      { width: 150, height: 80 },
      { align: 'start', side: 'above', gap: 4 },
    );
    expect(p).toEqual({ x: 100, y: -74 });
  });
});

describe('triggerMenu', () => {
  it('hands placement to the anchor, below by default', () => {
    const rect = { left: 300, right: 328, top: 40, bottom: 64 };
    expect(triggerMenu(rect)).toMatchObject({ anchor: rect, side: 'below' });
    expect(triggerMenu(rect, 'above')).toMatchObject({ anchor: rect, side: 'above' });
  });
});

describe('selectMenuMinWidth', () => {
  it.each([
    [120, 600, 160],
    [240, 600, 240],
    [590, 600, 584],
    [120, 100, 84],
    [120, 12, 0],
  ])('fits a %dpx trigger in a %dpx viewport', (trigger, viewport, expected) => {
    expect(selectMenuMinWidth(trigger, viewport)).toBe(expected);
  });
});

describe('joinPopover', () => {
  const viewport = { width: 1000, height: 800 };
  const host = { left: 300, right: 460, top: 100, bottom: 138 };
  const down = { align: 'end', side: 'below' } as const;

  it('is as wide as its control where it is hardly wider', () => {
    const at = joinPopover(host, { width: 170, height: 200 }, viewport, down);
    expect(at).toMatchObject({ side: 'below', x: 300, y: 138, straight: true, room: 654 });
  });
  it('keeps one side in line where it is wider, the other one where that does not fit', () => {
    const wide = { width: 260, height: 200 };
    expect(joinPopover(host, wide, viewport, down)).toMatchObject({ x: 200, straight: false });
    const near = { ...host, left: 20, right: 180 };
    expect(joinPopover(near, wide, viewport, down)).toMatchObject({ x: 20 });
  });
  it('goes up where there is no room below, and stays there while it is open', () => {
    const low = { ...host, top: 700, bottom: 738 };
    const size = { width: 160, height: 200 };
    expect(joinPopover(low, size, viewport, down)).toMatchObject({ side: 'above', y: 500 });
    const less = { width: 160, height: 30 };
    const held = joinPopover(low, less, viewport, { ...down, held: 'above' });
    expect(held).toMatchObject({ side: 'above', y: 670 });
  });
  it('takes the side with more room when it fits on neither', () => {
    const at = joinPopover(host, { width: 160, height: 2000 }, viewport, down);
    expect(at).toMatchObject({ side: 'below', room: 654 });
  });
  it('is not joined where the two cannot touch', () => {
    const wide = { width: 990, height: 200 };
    expect(joinPopover(host, wide, viewport, down)).toBeNull();
  });
});
