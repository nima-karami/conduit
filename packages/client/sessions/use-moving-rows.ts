import { type RefObject, useLayoutEffect, useRef } from 'react';
import { motionAllowed } from '../motion/allowed';
import { inSteps, play } from '../motion/frames';
import { Spring } from '../motion/piece';

/** A filter can take away hundreds of rows at once, and each leaver is a copy. */
const MOST_LEAVING = 20;
const STILL = 1;

interface Place {
  element: HTMLElement;
  top: number;
  left: number;
  width: number;
  height: number;
}

interface Moving {
  /** How far from its own place it still is. */
  y: Spring;
  shown: Spring;
  /** A copy of a row that has gone. */
  leaving: boolean;
}

function copyOf({ element, top, left, width, height }: Place): HTMLElement {
  const copy = element.cloneNode(true) as HTMLElement;
  // Nothing may find it as a row: not the keyboard, not a query, not a screen reader.
  for (const each of [copy, ...copy.querySelectorAll<HTMLElement>('[id], [data-sessionid]')]) {
    each.removeAttribute('id');
    each.removeAttribute('data-sessionid');
  }
  copy.removeAttribute('data-agent-group');
  copy.removeAttribute('data-path');
  copy.removeAttribute('role');
  copy.setAttribute('aria-hidden', 'true');
  copy.inert = true;
  Object.assign(copy.style, {
    position: 'absolute',
    top: `${top}px`,
    left: `${left}px`,
    width: `${width}px`,
    height: `${height}px`,
    margin: '0',
    pointerEvents: 'none',
  });
  return copy;
}

/** Each new row starts this much later than the one above it, up to the eighth. */
const STAGGER = 0.25;

/**
 * Rows of a flat list go to their new places, come and go, instead of jumping. `order` is every
 * row of the list, mounted or not, so that scrolling a windowed list moves nothing. The list must
 * be the rows' offset parent. `held` keeps them where they are under a pressed pointer.
 */
export function useMovingRows(
  list: RefObject<HTMLElement | null>,
  order: readonly string[],
  keyOf: (element: HTMLElement) => string | null,
  held: boolean,
): void {
  const seen = useRef<{ order: string; keys: Set<string>; places: Map<string, Place> } | null>(
    null,
  );
  const moving = useRef(new Map<HTMLElement, Moving>());
  const stop = useRef<(() => void) | null>(null);
  const pressed = useRef(held);
  pressed.current = held;

  useLayoutEffect(() => {
    const within = list.current;
    if (!within) {
      seen.current = null;
      stop.current?.();
      return;
    }
    const places = new Map<string, Place>();
    // Rows may sit inside the loading wrapper, which has no box once the content stands.
    for (const element of within.querySelectorAll<HTMLElement>(
      ':scope > *, :scope > .loading > .loading__content > *',
    )) {
      const key = keyOf(element);
      if (key === null) continue;
      places.set(key, {
        element,
        top: element.offsetTop,
        left: element.offsetLeft,
        width: element.offsetWidth,
        height: element.offsetHeight,
      });
    }
    const before = seen.current;
    const now = { order: order.join('\n'), keys: new Set(order), places };
    seen.current = now;
    // A list that had no row yet is arriving, which its loading shapes uncover.
    if (!before || before.keys.size === 0 || before.order === now.order) return;
    if (typeof matchMedia !== 'function' || !motionAllowed()) return;

    const add = (element: HTMLElement, leaving: boolean) => {
      let each = moving.current.get(element);
      if (!each) {
        each = { y: new Spring(0, 260, 27), shown: new Spring(1, 210, 29), leaving };
        moving.current.set(element, each);
      }
      return each;
    };
    let arriving = 0;
    for (const [key, place] of places) {
      const old = before.places.get(key);
      if (old) {
        const by = old.top - place.top;
        if (Math.abs(by) < 1) continue;
        const each = add(place.element, false);
        each.y.value += by;
      } else if (!before.keys.has(key)) {
        const each = add(place.element, false);
        each.shown.value = -STAGGER * Math.min(arriving++, 8);
      }
    }
    let leavers = 0;
    for (const [key, place] of before.places) {
      if (now.keys.has(key) || leavers++ >= MOST_LEAVING) continue;
      const copy = copyOf(place);
      within.append(copy);
      add(copy, true).shown.target = 0;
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
}
