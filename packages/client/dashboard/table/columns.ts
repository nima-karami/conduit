import { type CSSProperties, type RefObject, useLayoutEffect, useState } from 'react';

export interface Column<C extends string = string> {
  readonly id: C;
  readonly label: string;
  /** For the first column, the least it may have: it takes what the others leave. */
  readonly width: number;
  /** Its own way is the largest or newest first. */
  readonly descendingFirst?: boolean;
}

/** Room at a row's end, for its "…". */
const END_PX = 44;

/**
 * The columns after the first that fit, each with how far it stands from the row's end, and the room
 * they take together. `goes` is the order they leave in. A width of 0 is not known.
 */
export function placeColumns<C extends string>(
  first: Column<C>,
  others: readonly Column<C>[],
  goes: readonly C[],
  width: number,
) {
  let shown = others;
  const needs = () => shown.reduce((sum, column) => sum + column.width, first.width + END_PX);
  for (const going of goes) {
    if (width === 0 || needs() <= width) break;
    shown = shown.filter((column) => column.id !== going);
  }
  let end = END_PX;
  const places = new Map<C, CSSProperties>();
  for (const column of [...shown].reverse()) {
    places.set(column.id, { insetInlineEnd: end, width: column.width });
    end += column.width;
  }
  return { shown, places, end };
}

export function useWidth(element: RefObject<HTMLElement | null>): number {
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const measured = element.current;
    if (!measured) return;
    const measure = () => setWidth(measured.clientWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(measured);
    return () => observer.disconnect();
  }, [element]);
  return width;
}
