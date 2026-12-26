import { type RefObject, useLayoutEffect, useRef } from 'react';
import { motionAllowed } from './allowed';
import { inSteps, play } from './frames';
import { type Box, Spring } from './piece';

const STILL = 1;

/** The side that leads is quick and the other one follows, so the fill stretches on its way. */
function edges(from: readonly [number, number], to: readonly [number, number]) {
  const forward = to[0] > from[0];
  const quick: [number, number] = [330, 27];
  const slow: [number, number] = [120, 18];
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
  const x = list.scrollLeft - outer.left - list.clientLeft;
  const y = list.scrollTop - outer.top - list.clientTop;
  return [inner.left + x, inner.top + y, inner.right + x, inner.bottom + y];
}

interface Slide {
  readonly box: Box;
  stop(): void;
}

function slide(list: HTMLElement, item: HTMLElement, from: Box): Slide {
  // Its own colour change would be read half-way, and seen again at the end.
  item.style.transition = 'none';
  const { backgroundColor, borderTopLeftRadius } = getComputedStyle(item);
  const to = placeIn(list, item);
  const { scrollWidth: width, scrollHeight: height } = list;
  const [left, right] = edges([from[0], from[2]], [to[0], to[2]]);
  const [top, bottom] = edges([from[1], from[3]], [to[1], to[3]]);
  const springs = [left, top, right, bottom];

  const fill = document.createElement('div');
  fill.setAttribute('aria-hidden', 'true');
  fill.dataset.slidingFill = '';
  // As large as the list and only clipped, so nothing is laid out while it moves.
  fill.style.cssText = `position:absolute;left:0;top:0;width:${width}px;height:${height}px;margin:0;z-index:-1;pointer-events:none`;
  fill.style.backgroundColor = backgroundColor;
  const box = (): Box => [left.value, top.value, right.value, bottom.value];
  const paint = () => {
    const [l, t, r, b] = box();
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
    stop,
  };
}

/**
 * The fill of the selected item slides to the next one selected. At rest the item paints its own
 * fill, so a list looks the same without this. `selected` finds the item inside the list.
 */
export function useSlidingFill(list: RefObject<HTMLElement | null>, selected: string): void {
  const last = useRef<HTMLElement | null>(null);
  const running = useRef<Slide | null>(null);
  // After every render: what is selected is the page's to say, and looking costs no layout.
  useLayoutEffect(() => {
    const within = list.current;
    const item = within?.querySelector<HTMLElement>(selected) ?? null;
    const before = last.current;
    if (item === before) return;
    last.current = item;
    const under = running.current?.box;
    running.current?.stop();
    running.current = null;
    if (!within || !item || !before || !within.contains(before) || !motionAllowed()) return;
    running.current = slide(within, item, under ?? placeIn(within, before));
  });
  useLayoutEffect(() => () => running.current?.stop(), []);
}
