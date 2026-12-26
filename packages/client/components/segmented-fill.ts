import { type RefObject, useLayoutEffect } from 'react';

/**
 * Tells the stylesheet where the chosen segment is, so its one selected fill can travel there.
 * Without a box to measure the attribute stays off and the button paints its own fill.
 */
export function useSegmentFill(ref: RefObject<HTMLElement | null>, value: string): void {
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new value moves the chosen button
  useLayoutEffect(() => {
    const group = ref.current;
    if (!group) return;
    const place = () => {
      const chosen = group.querySelector<HTMLElement>('.seg__btn--active');
      if (!chosen?.offsetWidth) {
        delete group.dataset.fill;
        return;
      }
      group.style.setProperty('--seg-x', `${chosen.offsetLeft}px`);
      group.style.setProperty('--seg-y', `${chosen.offsetTop}px`);
      group.style.setProperty('--seg-w', `${chosen.offsetWidth}px`);
      group.style.setProperty('--seg-h', `${chosen.offsetHeight}px`);
      group.dataset.fill = '';
    };
    place();
    if (typeof ResizeObserver === 'undefined') return;
    // A font that loads or a density that changes resizes the buttons under the fill.
    const watch = new ResizeObserver(place);
    watch.observe(group);
    for (const button of group.querySelectorAll('.seg__btn')) watch.observe(button);
    return () => watch.disconnect();
  }, [ref, value]);
}
