export const EDITOR_GROUP_MIN_PX = 240;

const RATIO_MIN = 0.15;
const RATIO_MAX = 0.85;

function bounds(widthPx: number): [number, number] | null {
  if (!(widthPx >= 2 * EDITOR_GROUP_MIN_PX)) return null;
  // The persisted range caps a wide pane too, so a committed ratio survives the load-time coerce.
  return [
    Math.max(RATIO_MIN, EDITOR_GROUP_MIN_PX / widthPx),
    Math.min(RATIO_MAX, (widthPx - EDITOR_GROUP_MIN_PX) / widthPx),
  ];
}

/** Neither side under its minimum when width ≥ 2·min; below that only [0.15, 0.85] (spec §2.6 narrow). */
export function splitRatioBounds(widthPx: number): [least: number, most: number] {
  return bounds(widthPx) ?? [RATIO_MIN, RATIO_MAX];
}

export function clampSplitRatio(ratio: number, widthPx: number): number {
  const [lo, hi] = splitRatioBounds(widthPx);
  return Math.min(hi, Math.max(lo, ratio));
}
