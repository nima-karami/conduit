import { type RefObject, useLayoutEffect, useState } from 'react';

/** How far past the view rows are still drawn. */
const SPARE_PX = 500;

/**
 * Which rows are near the part of the page that shows. `tops` holds where each starts and, last,
 * where the list ends. The frame owns the scroller, and several lists share it.
 */
export function useNear(list: RefObject<HTMLElement | null>, tops: readonly number[]) {
  const count = tops.length - 1;
  // Until measured: the rows of a first screenful, however many there come to be.
  const [near, setNear] = useState({ first: 0, end: 40 });
  useLayoutEffect(() => {
    const root = list.current;
    const scroller = root?.closest<HTMLElement>('.dash__content');
    if (!root || !scroller) return;
    const measure = () => {
      if (scroller.clientHeight === 0) return;
      const above = scroller.getBoundingClientRect().top - root.getBoundingClientRect().top;
      let first = 0;
      while (first < count && tops[first + 1] <= above - SPARE_PX) first++;
      let end = first;
      while (end < count && tops[end] < above + scroller.clientHeight + SPARE_PX) end++;
      setNear((now) => (now.first === first && now.end === end ? now : { first, end }));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(scroller);
    // A list above this one that grows or shrinks moves it without a scroll.
    if (scroller.firstElementChild) observer.observe(scroller.firstElementChild);
    scroller.addEventListener('scroll', measure, { passive: true });
    return () => {
      observer.disconnect();
      scroller.removeEventListener('scroll', measure);
    };
  }, [list, tops, count]);
  return { first: Math.min(near.first, count), end: Math.min(near.end, count) };
}
