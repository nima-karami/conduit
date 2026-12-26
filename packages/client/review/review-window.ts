// Pure windowing math for the Review view's outer card list (spec
// 2026-06-27-review-virtualization.md §3). DOM-free and deterministic so it is unit-testable
// in Node exactly like packages/workspace/review/review-hunks.ts — the React layer feeds it scroll metrics and a
// measured-height cache and renders the resulting index range + spacer heights.

export interface WindowInput {
  /** Total cards in the list. */
  count: number;
  /** Current scroll offset of the scroller, in px. */
  scrollTop: number;
  /** Visible height of the scroller, in px. */
  viewportHeight: number;
  /** Extra px rendered above and below the viewport to absorb fling. */
  overscanPx: number;
  /** Estimated slot height for a card whose real height isn't measured yet. */
  estimate: (index: number) => number;
  /** index → measured slot height (the per-card cache). */
  measured: ReadonlyMap<number, number>;
}

/** Per-path measured slot heights, separated by the scroller width they were measured at. */
export type ReviewMeasurementsByWidth = Map<number, Map<string, number>>;

/** Skip anchoring until restore owns a stable layout; a mount width is only a table selection. */
export function shouldCaptureReviewWidthAnchor(
  previousWidth: number,
  nextWidth: number,
  hasPendingAnchor: boolean,
  scrollRestored: boolean,
): boolean {
  return (
    previousWidth > 0 &&
    nextWidth > 0 &&
    previousWidth !== nextWidth &&
    scrollRestored &&
    !hasPendingAnchor
  );
}

/** Return the path-height table for one exact scroller width, creating it on first use. */
export function measurementsAtWidth(
  measurements: ReviewMeasurementsByWidth,
  width: number,
): Map<string, number> {
  let table = measurements.get(width);
  if (!table) {
    table = new Map();
    measurements.set(width, table);
  }
  return table;
}

/** Preserve the active height for its scroll delta; other widths must remeasure changed card UI. */
export function invalidateReviewMeasurementPath(
  measurements: ReviewMeasurementsByWidth,
  path: string,
  activeWidth: number,
): void {
  for (const [width, table] of measurements) {
    if (width !== activeWidth) table.delete(path);
  }
}

export interface WindowResult {
  /** First mounted card (inclusive). */
  startIndex: number;
  /** Last mounted card (inclusive); `endIndex < startIndex` ⇒ nothing mounted. */
  endIndex: number;
  /** Spacer height before startIndex. */
  padTop: number;
  /** Spacer height after endIndex. */
  padBottom: number;
  /** Σ of all card heights — drives the scrollbar range. */
  totalHeight: number;
}

const EMPTY = { startIndex: 0, endIndex: -1, padTop: 0, padBottom: 0 } as const;

export function computeWindow(input: WindowInput): WindowResult {
  const { count, scrollTop, viewportHeight, overscanPx, estimate, measured } = input;

  const height = (i: number): number => measured.get(i) ?? estimate(i);

  // Prefix offsets in one pass; offsets[i] is the top edge of card i, total is the sum.
  const offsets = new Array<number>(count);
  let total = 0;
  for (let i = 0; i < count; i++) {
    offsets[i] = total;
    total += height(i);
  }

  if (count === 0 || viewportHeight <= 0) return { ...EMPTY, totalHeight: total };

  const top = Math.max(0, scrollTop - overscanPx);
  const bottom = scrollTop + viewportHeight + overscanPx;

  // startIndex: first card whose bottom edge is past the window top. If every card is above
  // the window (scrolled beyond content) clamp to the last card so something always mounts.
  let start = 0;
  while (start < count && offsets[start] + height(start) <= top) start++;
  if (start >= count) start = count - 1;

  // endIndex: last card whose top edge is before the window bottom. Never less than start.
  let end = start;
  while (end + 1 < count && offsets[end + 1] < bottom) end++;

  const padTop = offsets[start];
  const padBottom = total - (offsets[end] + height(end));
  return { startIndex: start, endIndex: end, padTop, padBottom, totalHeight: total };
}

// ── Card height estimate ──────────────────────────────────────────────────────────────────
// Seeded from a file's added+removed rows (known before the diff lands) so the scrollbar is
// roughly right on first paint; measurement replaces it once a card mounts. Clamped so a
// pathological file can't blow the estimated scroll height out of proportion.

const ROW_PX = 21;
const CARD_CHROME_PX = 63;
const MIN_CARD_PX = 96;
const MAX_EST_PX = CARD_CHROME_PX + 50_000 * ROW_PX;

export function estimateCardHeight(added: number, removed: number): number {
  const raw = CARD_CHROME_PX + (added + removed) * ROW_PX;
  return Math.min(MAX_EST_PX, Math.max(MIN_CARD_PX, raw));
}

// ── Per-card row cap ────────────────────────────────────────────────────────────────────────
// Guards the one-giant-file case (spec Decision D2): cap the total rendered diff rows across a
// card's hunks, then a "Show remaining" expander reveals the rest. Pure so the cap walk is
// testable independent of React.

export function planRowCap(
  lineCounts: readonly number[],
  cap: number,
  expanded: boolean,
): { shown: number[]; remaining: number } {
  const total = lineCounts.reduce((a, b) => a + b, 0);
  if (expanded || total <= cap) return { shown: [...lineCounts], remaining: 0 };
  let budget = cap;
  const shown = lineCounts.map((n) => {
    const s = Math.min(n, budget);
    budget -= s;
    return s;
  });
  return { shown, remaining: total - shown.reduce((a, b) => a + b, 0) };
}

// ── Review scroll anchor ─────────────────────────────────────────────────────────────────────
// The card list is windowed, so a raw px scrollTop is only as good as the height table it was
// taken against — and that table is estimate-based for every card not yet measured (spec §4).
// Instead we remember the top-most visible card's PATH plus the px offset scrolled within it,
// and resolve it back to a scrollTop against the current (estimate-or-measured) heights.
// (The heights themselves now survive a tab switch in `view-state-store.ts`, so a remount
// resolves against measurements rather than estimates — but folds, the row cap and a collapse
// still move a card's height under a LIVE list, which is why the anchor stays path-based.)

interface ReviewAnchor {
  topPath: string;
  offset: number;
}

/** Top-visible card path + intra-card offset for a scroll position. `null` when the list is
 *  empty (nothing to anchor to). `heightOf(i)` is the card i slot height (measured or estimate). */
export function computeReviewAnchor(
  scrollTop: number,
  count: number,
  heightOf: (index: number) => number,
  pathOf: (index: number) => string,
): ReviewAnchor | null {
  if (count <= 0) return null;
  let top = 0;
  for (let i = 0; i < count; i++) {
    const h = heightOf(i);
    if (top + h > scrollTop || i === count - 1) {
      return { topPath: pathOf(i), offset: Math.max(0, scrollTop - top) };
    }
    top += h;
  }
  return { topPath: pathOf(0), offset: 0 };
}

/** Resolve an anchor back to a scrollTop against the current height table. Falls back to the
 *  top (0) when the anchored path no longer exists (file dropped from the changeset).
 *  `cardSlot` is the anchored card's measured slot, absent while only estimated: a card that wraps
 *  less at this width can end above the saved offset, which would put a later file on top. The
 *  anchor holds no line, so such an offset stops on the card's last one. */
export function resolveReviewAnchor(
  anchor: ReviewAnchor,
  count: number,
  heightOf: (index: number) => number,
  indexOfPath: (path: string) => number | undefined,
  cardSlot?: number,
): number {
  const idx = indexOfPath(anchor.topPath);
  if (idx === undefined || idx < 0 || idx >= count) return 0;
  let top = 0;
  for (let i = 0; i < idx; i++) top += heightOf(i);
  const offset =
    cardSlot !== undefined && anchor.offset >= cardSlot ? cardSlot - 2 * ROW_PX : anchor.offset;
  return top + Math.max(0, offset);
}

/** How far to move the scroller when the card at `itemTop` is measured `prevSlot` → `nextSlot`, so
 *  the content under the viewport stays put: only a card that sat wholly above the viewport top. */
export function measuredScrollShift(
  scrollTop: number,
  itemTop: number,
  prevSlot: number,
  nextSlot: number,
): number {
  return itemTop + prevSlot <= scrollTop ? nextSlot - prevSlot : 0;
}

export type ReviewListItem =
  | { kind: 'group'; groupIndex: number }
  | { kind: 'file'; fileIndex: number };

export interface ReviewListItems {
  items: ReviewListItem[];
  itemOfFile: number[];
}

/** Fixed, never measured, and includes the gap — see spec 2026-09-23-mf-review §2.4. */
export const REVIEW_GROUP_HEAD_H = 36;

export function reviewListItems(
  groupSizes: readonly number[] | null,
  fileCount: number,
): ReviewListItems {
  const items: ReviewListItem[] = [];
  const itemOfFile: number[] = [];
  const pushFile = (fileIndex: number) => {
    itemOfFile.push(items.length);
    items.push({ kind: 'file', fileIndex });
  };
  if (groupSizes === null) {
    for (let f = 0; f < fileCount; f++) pushFile(f);
    return { items, itemOfFile };
  }
  let f = 0;
  groupSizes.forEach((size, groupIndex) => {
    items.push({ kind: 'group', groupIndex });
    for (let k = 0; k < size; k++) pushFile(f++);
  });
  return { items, itemOfFile };
}

export function fileAtOrAfter(list: ReviewListItems, itemIndex: number): number {
  for (let i = Math.max(0, itemIndex); i < list.items.length; i++) {
    const item = list.items[i];
    if (item.kind === 'file') return item.fileIndex;
  }
  return -1;
}
