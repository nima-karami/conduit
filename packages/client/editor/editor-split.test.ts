import { describe, expect, it } from 'vitest';
import { clampSplitRatio, EDITOR_GROUP_MIN_PX, splitRatioBounds } from './editor-split';

describe('clampSplitRatio', () => {
  it('clamp keeps each side ≥ 240px at 1000px', () => {
    expect(EDITOR_GROUP_MIN_PX).toBe(240);
    expect(clampSplitRatio(0.1, 1000)).toBe(0.24);
    expect(clampSplitRatio(0.9, 1000)).toBe(0.76);
    expect(clampSplitRatio(0.5, 1000)).toBe(0.5);
  });

  it('narrower than 480px returns the ratio unchanged', () => {
    expect(clampSplitRatio(0.3, 479)).toBe(0.3);
    expect(clampSplitRatio(0.8, 300)).toBe(0.8);
  });

  it('narrower than 480px still bounds the ratio to [0.15, 0.85]', () => {
    expect(clampSplitRatio(0.05, 300)).toBe(0.15);
    expect(clampSplitRatio(0.95, 300)).toBe(0.85);
  });

  it('never leaves the persisted range [0.15, 0.85] on a wide pane', () => {
    expect(clampSplitRatio(0.01, 4000)).toBe(0.15);
    expect(clampSplitRatio(0.99, 4000)).toBe(0.85);
  });
});

describe('splitRatioBounds', () => {
  it('is 240px from either side, and only [0.15, 0.85] below 480px', () => {
    expect(splitRatioBounds(1000)).toEqual([0.24, 0.76]);
    expect(splitRatioBounds(400)).toEqual([0.15, 0.85]);
  });
});
