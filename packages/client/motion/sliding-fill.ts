import { type RefObject, useLayoutEffect, useRef } from 'react';
import { motionAllowed } from './allowed';
import { inSteps, play } from './frames';
import { type Box, Spring } from './piece';

const STILL = 1;

type Pull = [stiffness: number, damping: number];
/** How the side that leads and the one that follows are pulled. */
interface Pace {
  lead: Pull;
  trail: Pull;
}
const SELECTION: Pace = { lead: [330, 27], trail: [120, 18] };
/** A choice between a few, side by side: a drop that runs to the other one. */
export const DROP: Pace = { lead: [430, 34], trail: [200, 24] };
/** Under a pointer that goes on it has to keep up. */
export const HIGHLIGHT: Pace = { lead: [620, 40], trail: [340, 31] };

/** The side that leads is quick and the other one follows, so the fill stretches on its way. */
function edges(
  from: readonly [number, number],
  to: readonly [number, number],
  { lead: quick, trail: slow }: Pace,
) {
  const forward = to[0] > from[0];
  const near = new Spring(from[0], ...(forward ? slow : quick));
  const far = new Spring(from[1], ...(forward ? quick : slow));
  near.target = to[0];
  far.target = to[1];
  return [near, far] as const;
}

/** Where an item stands in all that the list can scroll. */
function placeIn(list: HTMLElement, item: HTMLElement): Box {
  const outer = list.getBoundingClientRect();
  const inner = item.getBoundingClientRect();
  // The rects are as drawn: inside a scaled parent they are not the list's own pixels.
  const scale = list.offsetWidth ? outer.width / list.offsetWidth : 1;
  const x = list.scrollLeft - list.clientLeft;
  const y = list.scrollTop - list.clientTop;
  return [
    (inner.left - outer.left) / scale + x,
    (inner.top - outer.top) / scale + y,
    (inner.right - outer.left) / scale + x,
    (inner.bottom - outer.top) / scale + y,
  ];
}

interface Slide {
  readonly box: Box;
  /** The list may have laid itself out again while the fill was on its way. */
  aim(): void;
  stop(): void;
}

function slide(list: HTMLElement, item: HTMLElement, from: Box, pace: Pace): Slide {
  // Its own colour change would be read half-way, and seen again at the end.
  item.style.transition = 'none';
  const { backgroundColor, borderTopLeftRadius } = getComputedStyle(item);
  const to = placeIn(list, item);
  let { scrollWidth: width, scrollHeight: height } = list;
  const [left, right] = edges([from[0], from[2]], [to[0], to[2]], pace);
  const [top, bottom] = edges([from[1], from[3]], [to[1], to[3]], pace);
  const springs = [left, top, right, bottom];

  const fill = document.createElement('div');
  fill.setAttribute('aria-hidden', 'true');
  fill.dataset.slidingFill = '';
  // As large as the list and only clipped, so nothing is laid out while it moves.
  fill.style.cssText = `position:absolute;left:0;top:0;width:${width}px;height:${height}px;margin:0;z-index:-1;pointer-events:none`;
  fill.style.backgroundColor = backgroundColor;
  const box = (): Box => [left.value, top.value, right.value, bottom.value];
  // Between two that stand side by side, the longer it is drawn the thinner it is.
  const beside = Math.abs(to[1] - from[1]) < 1;
  const widest = Math.max(to[2] - to[0], from[2] - from[0]);
  const paint = () => {
    let [l, t, r, b] = box();
    if (beside && r - l > widest) {
      const thins = ((b - t) * Math.min(0.38, 1 - Math.sqrt(widest / (r - l)))) / 2;
      t += thins;
      b -= thins;
    }
    fill.style.clipPath = `inset(${t.toFixed(1)}px ${(width - r).toFixed(1)}px ${(height - b).toFixed(1)}px ${l.toFixed(1)}px round ${borderTopLeftRadius || '0px'})`;
  };
  paint();
  const placed = getComputedStyle(list).position !== 'static';
  if (!placed) list.style.position = 'relative';
  list.style.isolation = 'isolate';
  item.style.backgroundColor = 'transparent';
  list.append(fill);

  let still = false;
  const stop = play(
    (seconds) => {
      // One more frame: the item has its colour back before its colour may change slowly again.
      if (still) return false;
      inSteps(seconds, (part) => {
        for (const spring of springs) spring.step(part);
      });
      paint();
      still = springs.reduce((sum, { unrest }) => sum + unrest, 0) < STILL;
      if (still) settle();
      return true;
    },
    () => {
      settle();
      item.style.removeProperty('transition');
    },
  );
  function settle() {
    fill.remove();
    item.style.removeProperty('background-color');
    list.style.removeProperty('isolation');
    if (!placed) list.style.removeProperty('position');
  }
  return {
    get box() {
      return box();
    },
    aim() {
      if (!fill.isConnected) return;
      const next = placeIn(list, item);
      [left.target, right.target] = [next[0], next[2]];
      [top.target, bottom.target] = [next[1], next[3]];
      // Out of the flow while measuring, or the fill's old size would hold the scroll size up.
      fill.style.display = 'none';
      ({ scrollWidth: width, scrollHeight: height } = list);
      fill.style.display = '';
      fill.style.width = `${width}px`;
      fill.style.height = `${height}px`;
      paint();
    },
    stop,
  };
}

/**
 * The fill of the selected item slides to the next one selected. At rest the item paints its own
 * fill, so a list looks the same without this. `selected` finds the item inside the list.
 */
export function useSlidingFill(
  list: RefObject<HTMLElement | null>,
  selected: string,
  pace = SELECTION,
): void {
  const last = useRef<HTMLElement | null>(null);
  const running = useRef<Slide | null>(null);
  // After every render: what is selected is the page's to say, and looking costs no layout.
  useLayoutEffect(() => {
    const within = list.current;
    const item = within?.querySelector<HTMLElement>(selected) ?? null;
    const before = last.current;
    if (item === before) return running.current?.aim();
    last.current = item;
    const under = running.current?.box;
    running.current?.stop();
    running.current = null;
    if (!within || !item || !before || !within.contains(before) || !motionAllowed()) return;
    running.current = slide(within, item, under ?? placeIn(within, before), pace);
  });
  useLayoutEffect(() => () => running.current?.stop(), []);
}

const LIGHT = 'data-lit';

/**
 * For a menu whose rows are lit by the pointer or by the focus and not by the page: one row at a
 * time has `data-lit`, the last one either came to, and its fill slides there. `opening` is false
 * while there is no menu, and another value for each frame that `frame` comes to hold.
 */
export function useSlidingLight(
  frame: RefObject<HTMLElement | null>,
  rows: string,
  opening: string | boolean = true,
): void {
  useLayoutEffect(() => {
    const list = opening !== false ? frame.current : null;
    if (!list) return;
    let lit: HTMLElement | null = null;
    let running: Slide | null = null;
    const light = (row: HTMLElement | null) => {
      if (row === lit) return;
      const before = lit?.isConnected ? lit : null;
      const under = running?.box;
      running?.stop();
      running = null;
      lit?.removeAttribute(LIGHT);
      row?.setAttribute(LIGHT, '');
      lit = row;
      if (row && before && motionAllowed())
        running = slide(list, row, under ?? placeIn(list, before), HIGHLIGHT);
    };
    const rowAt = (target: EventTarget | null) => {
      const row = target instanceof Element ? target.closest<HTMLElement>(rows) : null;
      return row && list.contains(row) && !row.matches(':disabled, [aria-disabled="true"]')
        ? row
        : null;
    };
    const onMove = ({ target }: Event) => light(rowAt(target));
    const onLeave = () => light(rowAt(list.querySelector(':focus-visible')));
    const onFocus = ({ target }: Event) => {
      if (target instanceof Element && target.matches(':focus-visible')) light(rowAt(target));
    };
    list.addEventListener('pointermove', onMove);
    list.addEventListener('pointerleave', onLeave);
    list.addEventListener('focusin', onFocus);
    return () => {
      list.removeEventListener('pointermove', onMove);
      list.removeEventListener('pointerleave', onLeave);
      list.removeEventListener('focusin', onFocus);
      running?.stop();
      lit?.removeAttribute(LIGHT);
    };
  }, [frame, rows, opening]);
}
