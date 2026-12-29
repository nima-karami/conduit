import { type RefObject, useCallback, useLayoutEffect, useRef } from 'react';
import { motionAllowed } from './allowed';
import { inSteps, play } from './frames';
import { hostPaint } from './paint';
import { type Box, Spring } from './piece';
import { drain, restore } from './removals';
import { copyRow, type RowPlace, seenPart } from './row-copy';
import type { Removal } from './surfaces';

/** A filter can take away hundreds of rows at once, and each leaver is a copy. */
const MOST_LEAVING = 20;
const STILL = 1;

interface Place extends RowPlace {
  element: HTMLElement;
}

interface Moving {
  /** Seconds until it sets off. */
  wait: number;
  /** How far from its own place it still is. */
  y: Spring;
  shown: Spring;
  /** A copy of a row that has gone. */
  leaving: boolean;
}

/** Each new row starts this much later than the one above it, up to the eighth. */
const STAGGER = 0.25;

/** Below a row that has gone, each one follows the one above it. */
const WAVE_S = 0.035;
const MOST_WAVES = 10;
const CLOSING_UP = [210, 20] as const;
/** A row that a person removes drains first, and one that comes back needs its room first. */
const DRAINING_S = 0.13;
const MAKING_ROOM_S = 0.08;
/** By now what comes back has the shape of its row. */
const RETURNED_S = 0.5;
/** Longer than a host takes to answer. Later, it was somebody else who removed the row. */
const MARKED_MS = 10_000;

const boxIn = (list: HTMLElement, { top, left, width, height }: RowPlace): Box => {
  const outer = list.getBoundingClientRect();
  const x = outer.left + list.clientLeft - list.scrollLeft + left;
  const y = outer.top + list.clientTop - list.scrollTop + top;
  return [x, y, x + width, y + height];
};
const around = (boxes: readonly Box[]): Box => [
  Math.min(...boxes.map(([left]) => left)),
  Math.min(...boxes.map(([, top]) => top)),
  Math.max(...boxes.map(([, , right]) => right)),
  Math.max(...boxes.map(([, , , bottom]) => bottom)),
];
const radiusOf = (element: Element) =>
  Number.parseFloat(getComputedStyle(element).borderTopLeftRadius) || 0;

/** They may sit inside the loading wrapper, which has no box once the content stands. */
const CHILDREN = ':scope > *, :scope > .still-water > .still-water__content > *';

let removals = 0;

function changeOf(
  before: ReadonlySet<string>,
  now: ReadonlySet<string>,
  marked: ReadonlyMap<string, unknown>,
  drained: ReadonlyMap<string, unknown>,
): OrderChange {
  const gone = [...before].filter((key) => !now.has(key));
  const came = [...now].filter((key) => !before.has(key));
  const kept = [...before].filter((key) => now.has(key));
  return {
    person: gone.some((key) => marked.has(key)) || came.some((key) => drained.has(key)),
    onlyGone: !came.length && gone.length > 0 && [...now].every((key, i) => key === kept[i]),
  };
}

/** Called as a person removes a row. Undefined where nothing will move. */
export type Removes = (key: string) => Removal | undefined;

/** A change of the order, for a list where something else places the rows of some changes. */
export interface OrderChange {
  /** A row that a person removed has gone, or one that drained is back. */
  person: boolean;
  /** Rows only went, and the rest kept their order. */
  onlyGone: boolean;
}

/**
 * Rows of a flat list go to their new places, come and go, instead of jumping. `order` is every
 * row of the list, mounted or not, so that scrolling a windowed list moves nothing. The list must
 * be the rows' offset parent, and a row may be several elements of one key. `held` keeps them
 * where they are under a pressed pointer.
 *
 * A row that has gone fades and the others close up. One that the returned function was called for
 * drains into a drop: that falls, or becomes the notice that is given what the function returned
 * (`removal` of `pushToast`), and goes back into the row if it comes back while the notice stands.
 *
 * Without an `order` it is that of the rows in the page, for a list that draws all of its rows.
 */
export function useMovingRows(
  list: RefObject<HTMLElement | null>,
  order: readonly string[] | null,
  keyOf: (element: HTMLElement) => string | null,
  held: boolean,
  rows = CHILDREN,
  takes?: (change: OrderChange) => boolean,
): Removes {
  const seen = useRef<{ order: string; keys: Set<string>; places: Map<string, Place[]> } | null>(
    null,
  );
  const moving = useRef(new Map<HTMLElement, Moving>());
  const stop = useRef<(() => void) | null>(null);
  const pressed = useRef(held);
  pressed.current = held;
  /** Rows that a person removes, until they have gone, and those that have gone so. */
  const marked = useRef(new Map<string, { removal: Removal; x: number | null; at: number }>());
  const drained = useRef(new Map<string, string>());

  const removes = useCallback<Removes>((key) => {
    const row = seen.current?.places.get(key);
    if (!row || !motionAllowed()) return undefined;
    // While it is in the page: afterwards nobody can say what it stood on, or where its control was.
    const button = row.flatMap(({ element }) => [...element.querySelectorAll('button')]).at(-1);
    const rect = button?.getBoundingClientRect();
    const removal = { id: `removal:${++removals}`, paint: hostPaint(row[0].element, true) };
    const x = rect?.width ? (rect.left + rect.right) / 2 : null;
    marked.current.set(key, { removal, x, at: performance.now() });
    return removal;
  }, []);

  useLayoutEffect(() => {
    const within = list.current;
    if (!within) {
      seen.current = null;
      stop.current?.();
      return;
    }
    const places = new Map<string, Place[]>();
    for (const element of within.querySelectorAll<HTMLElement>(rows)) {
      const key = keyOf(element);
      if (key === null) continue;
      const place = {
        element,
        top: element.offsetTop,
        left: element.offsetLeft,
        width: element.offsetWidth,
        height: element.offsetHeight,
      };
      const row = places.get(key);
      if (row) row.push(place);
      else places.set(key, [place]);
    }
    const before = seen.current;
    const ids = order ?? [...places.keys()];
    const now = { order: ids.join('\n'), keys: new Set(ids), places };
    seen.current = now;
    // A list that had no row yet is arriving, which its loading shapes uncover.
    if (!before || before.keys.size === 0 || before.order === now.order) return;
    if (typeof matchMedia !== 'function' || !motionAllowed()) return;
    if (takes && !takes(changeOf(before.keys, now.keys, marked.current, drained.current))) return;

    const view = seenPart(within);
    const isSeen = (place: RowPlace, by = 0) => {
      const [, top, , bottom] = boxIn(within, place);
      return bottom + Math.max(0, by) > view.top && top + Math.min(0, by) < view.bottom;
    };
    const add = (element: HTMLElement, leaving: boolean) => {
      let each = moving.current.get(element);
      if (!each) {
        each = {
          wait: 0,
          y: new Spring(0, 260, 27),
          shown: new Spring(1, 210, 29),
          leaving,
        };
        moving.current.set(element, each);
      }
      return each;
    };

    let leavers = 0;
    let isDrained = false;
    let isRestored = false;
    /** Where the topmost row was that has gone. */
    let gap = Number.POSITIVE_INFINITY;
    for (const [key, row] of before.places) {
      if (now.keys.has(key)) continue;
      gap = Math.min(gap, row[0].top);
      const mark = marked.current.get(key);
      marked.current.delete(key);
      if (!row.some((place) => isSeen(place))) continue;
      if (mark && performance.now() - mark.at < MARKED_MS) {
        const box = around(row.map((place) => boxIn(within, place)));
        const { removal, x } = mark;
        const radius = radiusOf(row[0].element);
        if (drain({ removal, element: row[0].element, box, radius, x: x ?? box[2] })) {
          drained.current.set(key, removal.id);
          isDrained = true;
          continue;
        }
      }
      for (const place of row) {
        if (leavers++ >= MOST_LEAVING) break;
        const copy = copyRow(place.element, place);
        within.append(copy);
        add(copy, true).shown.target = 0;
      }
    }
    let arriving = 0;
    for (const [key, row] of places) {
      if (before.keys.has(key)) continue;
      const from = drained.current.get(key);
      drained.current.delete(key);
      const box = around(row.map((place) => boxIn(within, place)));
      const isBack = !!from && restore(from, box, radiusOf(row[0].element));
      isRestored ||= isBack;
      const late = Math.min(arriving++, 8);
      for (const { element } of row) {
        const each = add(element, false);
        if (isBack) {
          each.wait = RETURNED_S;
          each.shown.value = 0;
        } else each.shown.value = -STAGGER * late;
      }
    }
    const start = isDrained ? DRAINING_S : isRestored ? MAKING_ROOM_S : 0;
    let followers = 0;
    for (const [key, row] of places) {
      const old = before.places.get(key);
      if (!old) continue;
      let isMoved = false;
      for (const [i, place] of row.entries()) {
        const by = (old[i]?.top ?? place.top) - place.top;
        if (Math.abs(by) < 1) continue;
        const known = moving.current.get(place.element);
        // A list can be far longer than its window.
        if (!known && !isSeen(place, by)) continue;
        const each = known ?? add(place.element, false);
        each.y.value += by;
        isMoved = true;
        if (!isRestored && (old[i]?.top ?? 0) < gap) continue;
        if (gap < Number.POSITIVE_INFINITY || isRestored) {
          [each.y.stiffness, each.y.damping] = CLOSING_UP;
          // Making room, one that lagged would be run over by the one above it.
          const late = by > 0 ? WAVE_S * Math.min(followers, MOST_WAVES) : 0;
          if (!known) each.wait = start + late;
        }
      }
      if (isMoved) followers++;
    }

    const paint = (element: HTMLElement, { y, shown }: Moving) => {
      element.style.translate = `0 ${y.value.toFixed(1)}px`;
      element.style.opacity = Math.min(1, Math.max(0, shown.value)).toFixed(3);
    };
    const settle = (element: HTMLElement, { leaving }: Moving) => {
      moving.current.delete(element);
      if (leaving) return element.remove();
      element.style.removeProperty('translate');
      element.style.removeProperty('opacity');
    };
    // Before the browser paints, or the row shows at its new place for one frame.
    for (const [element, each] of moving.current) paint(element, each);
    if (stop.current || moving.current.size === 0) return;
    stop.current = play(
      (seconds) => {
        if (pressed.current) return true;
        for (const [element, each] of moving.current) {
          each.wait -= seconds;
          if (each.wait > 0) continue;
          inSteps(seconds, (part) => {
            each.y.step(part);
            each.shown.step(part);
          });
          const rest = each.leaving
            ? each.shown.value < 0.02
            : each.y.unrest < STILL && each.shown.unrest < 0.05;
          if (rest) settle(element, each);
          else paint(element, each);
        }
        return moving.current.size > 0;
      },
      () => {
        for (const [element, each] of moving.current) settle(element, each);
        stop.current = null;
      },
    );
  });
  useLayoutEffect(() => () => stop.current?.(), []);
  return removes;
}
