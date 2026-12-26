import { type RefObject, useLayoutEffect, useRef } from 'react';
import { motionAllowed } from './allowed';
import { copyRow, type RowPlace } from './row-copy';

const SPRING = 'cubic-bezier(0.3, 1.25, 0.4, 1)';
const BUD_MS = 380;
/** The drop is under way before it opens into its chip. */
const OPENS_MS = 100;
const DRAWN_IN_MS = 240;
/** The others close up once the one that goes is on its way. */
const CLOSING_MS = 130;
/** Each chip sets off this much after the one before it. */
const WAVE_MS = 45;

interface Place extends RowPlace {
  element: HTMLElement;
}

const placeOf = (element: HTMLElement): Place => ({
  element,
  top: element.offsetTop,
  left: element.offsetLeft,
  width: element.offsetWidth,
  height: element.offsetHeight,
});
/** The chip drawn as a round drop of `size` at its leading end. */
const drop = ({ width, height }: RowPlace, size: number) => {
  const side = (height - size) / 2;
  return `inset(${side}px ${Math.max(0, width - side - size)}px ${side}px ${side}px round ${size}px)`;
};

/**
 * A new chip buds off its control, and a removed one is drawn in while the others close up. Chips
 * are the `[data-chip]` elements in `box`, which must be their offset parent; `control` finds what
 * adds them.
 */
export function useChips(box: RefObject<HTMLElement | null>, control: string): void {
  const seen = useRef<{ chips: Map<string, Place>; control: Place | null } | null>(null);
  useLayoutEffect(() => {
    const within = box.current;
    if (!within) {
      seen.current = null;
      return;
    }
    const chips = new Map<string, Place>();
    for (const element of within.querySelectorAll<HTMLElement>('[data-chip]'))
      chips.set(element.dataset.chip ?? '', placeOf(element));
    const adds = within.querySelector<HTMLElement>(control);
    const before = seen.current;
    const now = { chips, control: adds && placeOf(adds) };
    seen.current = now;
    if (!before) return;
    const gone = [...before.chips].filter(([key]) => !chips.has(key));
    if (!gone.length && [...chips.keys()].every((key) => before.chips.has(key))) return;
    if (typeof matchMedia !== 'function' || !motionAllowed() || !within.animate) return;

    const order = [...before.chips.keys()];
    for (const [key, old] of gone) {
      const next = order.slice(order.indexOf(key) + 1).find((other) => chips.has(other));
      const into = next === undefined ? now.control : (before.chips.get(next) as Place);
      // Into its neighbour, or into its own far end where that is on another line.
      const x =
        into && Math.abs(into.top - old.top) < old.height / 2
          ? into.left + 14
          : old.left + old.width - old.height / 2;
      const size = old.height / 2;
      const copy = copyRow(old.element, old);
      copy.removeAttribute('data-chip');
      within.append(copy);
      copy.animate(
        [
          { translate: '0 0', clipPath: `inset(0 round ${size}px)`, opacity: 1 },
          // Round before it arrives, or it would cross its neighbour as a whole chip.
          { clipPath: drop(old, size), opacity: 1, offset: 0.5 },
          {
            translate: `${x - old.left - old.height / 2}px 0`,
            clipPath: drop(old, size),
            opacity: 0,
          },
        ],
        { duration: DRAWN_IN_MS, easing: 'ease-in', fill: 'forwards' },
      ).onfinish = () => copy.remove();
    }

    const late = gone.length ? CLOSING_MS : 0;
    const from = before.control;
    let moved = 0;
    const move = (place: Place, was: RowPlace) => {
      const x = was.left - place.left;
      const y = was.top - place.top;
      if (Math.abs(x) < 1 && Math.abs(y) < 1) return;
      place.element.animate(
        { translate: [`${x}px ${y}px`, '0 0'] },
        { duration: BUD_MS, delay: late + moved++ * WAVE_MS, easing: SPRING, fill: 'backwards' },
      );
    };
    for (const [key, place] of chips) {
      const was = before.chips.get(key);
      if (was) {
        move(place, was);
        continue;
      }
      if (!from) continue;
      const { element, height } = place;
      const x = from.left + from.width / 2 - place.left - height / 2;
      const y = from.top + from.height / 2 - place.top - height / 2;
      element.animate(
        { translate: [`${x}px ${y}px`, '0 0'] },
        { duration: BUD_MS, easing: SPRING, fill: 'backwards' },
      );
      const radius = getComputedStyle(element).borderTopLeftRadius || '0px';
      element.animate(
        { clipPath: [drop(place, height - 8), `inset(0 round ${radius})`] },
        { duration: BUD_MS - OPENS_MS, delay: OPENS_MS, easing: 'ease-out', fill: 'backwards' },
      );
    }
    if (now.control && from) move(now.control, from);
  });
}
