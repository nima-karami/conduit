import { type RefObject, useLayoutEffect, useRef } from 'react';
import { motionLevel } from '../../motion/allowed';

/** Fixed, so rows can be placed without measuring. */
export const ROW_PX = 45;
const HEADING_PX = 47;
const GAP_PX = 14;
/** How long rows are on their way to a new place. */
export const MOVE_MS = 420;
const EASE = 'cubic-bezier(.3,1.12,.4,1)';

export interface PlacedRow {
  readonly key: string;
  /** In a tree: the row it stands under. */
  readonly parent: string | null;
  readonly depth: number;
}
export interface RowGroup<R> {
  readonly id: string;
  /** Null when the table isn't grouped. */
  readonly label: string | null;
  readonly rows: readonly R[];
}

interface Placed<G> {
  key: string;
  top: number;
  height: number;
  group: G;
}
type RowEntry<R, G> = Placed<G> & {
  kind: 'row';
  row: R;
  position: number;
  size: number;
};
type Entry<R, G> = (Placed<G> & { kind: 'heading' }) | RowEntry<R, G>;

/** Where every heading and row stands, down one list. */
export function layOut<R extends PlacedRow, G extends RowGroup<R>>(
  groups: readonly G[],
  folded: ReadonlySet<string>,
) {
  const entries: Entry<R, G>[] = [];
  const spans: { group: G; top: number; height: number }[] = [];
  let top = 0;
  for (const group of groups) {
    const from = top;
    const shut = group.label !== null && folded.has(group.id);
    if (group.label !== null) {
      const key = `group ${group.id}`;
      entries.push({ kind: 'heading', key, top, height: HEADING_PX, group });
      top += HEADING_PX;
    }
    if (!shut) {
      const sizes = new Map<string | null, number>();
      const positions = group.rows.map((row) => {
        const next = (sizes.get(row.parent) ?? 0) + 1;
        sizes.set(row.parent, next);
        return next;
      });
      group.rows.forEach((row, i) => {
        const size = sizes.get(row.parent) ?? 1;
        const position = positions[i];
        const at = { key: row.key, top, height: ROW_PX, group };
        entries.push({ kind: 'row', ...at, row, position, size });
        top += ROW_PX;
      });
    }
    spans.push({ group, top: from, height: top - from });
    if (group.label !== null && !shut) top += GAP_PX;
  }
  return { entries, spans, height: top };
}

/**
 * Takes what is drawn (`data-key`) from where it stood to where it stands now. Only a new order or
 * grouping changes a place, so a scroll moves nothing.
 */
export function useMoves(
  body: RefObject<HTMLElement | null>,
  entries: readonly { key: string; top: number }[],
  /** Set while something else takes the rows to their places (./table-motion.tsx). */
  elsewhere?: RefObject<boolean>,
): void {
  const last = useRef<{
    entries: typeof entries | null;
    tops: Map<string, number>;
    from: Map<string, number>;
    until: number;
    moved: Set<string>;
  }>({ entries: null, tops: new Map(), from: new Map(), until: 0, moved: new Set() });
  // Every commit: the window of drawn rows may only catch up with a new order one commit later.
  useLayoutEffect(() => {
    const state = last.current;
    if (state.entries !== entries) {
      state.entries = entries;
      state.from = elsewhere?.current ? new Map() : state.tops;
      if (elsewhere) elsewhere.current = false;
      state.tops = new Map(entries.map((entry) => [entry.key, entry.top]));
      state.until = performance.now() + 100;
      state.moved = new Set();
    }
    if (performance.now() > state.until || state.from.size === 0 || motionLevel() !== 'full')
      return;
    for (const element of body.current?.querySelectorAll<HTMLElement>(
      '[data-key]:not([aria-hidden])',
    ) ?? []) {
      const key = element.dataset.key ?? '';
      if (state.moved.has(key)) continue;
      state.moved.add(key);
      const from = state.from.get(key);
      const to = state.tops.get(key) ?? 0;
      if (from === undefined) element.animate?.([{ opacity: 0 }, { opacity: 1 }], MOVE_MS);
      else if (from !== to) {
        // One still on its way goes on from where it is.
        const { transform } = getComputedStyle(element);
        const under = transform && transform !== 'none' ? new DOMMatrix(transform).m42 : 0;
        // From far off the page it comes in from just past the edge.
        const far = window.innerHeight;
        const by = Math.max(-far, Math.min(far, from - to + under));
        for (const running of element.getAnimations?.() ?? []) running.cancel();
        element.animate?.([{ transform: `translateY(${by}px)` }, { transform: 'none' }], {
          duration: MOVE_MS,
          easing: EASE,
        });
      }
    }
  });
}
