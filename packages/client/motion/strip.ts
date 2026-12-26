import { type RefObject, useLayoutEffect, useRef } from 'react';
import { motionAllowed } from './allowed';
import { inSteps, play } from './frames';
import { Spring } from './piece';

const STILL = 1;

const offsetOf = (element: HTMLElement) =>
  Number.parseFloat(element.style.getPropertyValue('translate')) || 0;

/**
 * When the items of a row change (one comes, goes or changes places), those that are somewhere else
 * slide there sideways. `item` finds them; each is known by its `data-tabid`.
 */
export function useSlidingStrip(row: RefObject<HTMLElement | null>, item: string): void {
  const places = useRef(new Map<string, number>());
  const order = useRef<string | null>(null);
  const running = useRef<(() => void) | null>(null);
  // After every render: the items are the page's to say.
  useLayoutEffect(() => {
    const within = row.current;
    if (!within) return;
    const left = within.getBoundingClientRect().left - within.scrollLeft;
    const items = [...within.querySelectorAll<HTMLElement>(item)].map((element) => {
      const key = element.dataset.tabid ?? '';
      const offset = offsetOf(element);
      // Where it is laid out, whatever it is still sliding from.
      return { element, key, offset, at: element.getBoundingClientRect().left - left - offset };
    });
    const keys = items.map(({ key }) => key).join('\n');
    const before = places.current;
    const changed = order.current !== null && order.current !== keys;
    order.current = keys;
    places.current = new Map(items.map(({ key, at }) => [key, at]));
    if (!changed || !motionAllowed()) return;
    running.current?.();
    const slides = items.flatMap(({ element, key, offset, at }) => {
      const was = before.get(key);
      const from = was === undefined ? 0 : was + offset - at;
      if (Math.abs(from) < 0.5) return [];
      const spring = new Spring(from, 210, 23);
      spring.target = 0;
      element.style.setProperty('translate', `${from.toFixed(1)}px`);
      return [{ element, spring }];
    });
    if (!slides.length) return;
    running.current = play(
      (seconds) => {
        let unrest = 0;
        for (const { element, spring } of slides) {
          inSteps(seconds, (part) => spring.step(part));
          unrest += spring.unrest;
          element.style.setProperty('translate', `${spring.value.toFixed(1)}px`);
        }
        return unrest > STILL;
      },
      () => {
        for (const { element } of slides) element.style.removeProperty('translate');
      },
    );
  });
  useLayoutEffect(() => () => running.current?.(), []);
}
