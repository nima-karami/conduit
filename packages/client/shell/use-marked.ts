import { type RefObject, useLayoutEffect } from 'react';

/**
 * Marks the `anchor` around this element while it is mounted. Stands in for `:has()` on a
 * page-level element, which restyles on every change below it (see has-cost.test.ts).
 */
export function useMarked(
  ref: RefObject<Element | null>,
  anchor: string,
  attribute: string,
  on = true,
): void {
  useLayoutEffect(() => {
    const marked = on ? ref.current?.closest(anchor) : null;
    if (!marked) return;
    marked.setAttribute(attribute, '');
    return () => marked.removeAttribute(attribute);
  }, [ref, anchor, attribute, on]);
}
