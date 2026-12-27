import type { Box } from './piece';
import type { Surface } from './surfaces';

/** Where a floating panel stands among what else floats. */
export interface Base {
  /** What holds it above the page: its own element, or the backdrop around it. */
  element: HTMLElement;
  z: number;
}

/** A surface as it stands in the page. */
export interface Found {
  surface: Surface;
  own: Box;
  panel: Box;
  radius: number;
  /** Null in the page and in the bar. */
  base: Base | null;
}

/** The page's canvas is behind it, the bar's between the page and the bar's controls. */
export const LAYER_Z: Partial<Record<Surface['spec']['layer'], number>> = {
  page: -1,
  bar: 197,
  view: 0,
};

export const toBox = ({ left, top, right, bottom }: DOMRect): Box => [left, top, right, bottom];
/** A tab sliding along its strip is drawn where it will stand (./strip.ts). */
const restBox = (element: Element): Box => {
  const [left, top, right, bottom] = toBox(element.getBoundingClientRect());
  const x =
    element instanceof HTMLElement
      ? Number.parseFloat(element.style.getPropertyValue('translate')) || 0
      : 0;
  return [left - x, top, right - x, bottom];
};

/** It stands by itself: when it changes, the whole page does. */
export const isRoot = ({ surface: { spec } }: Pick<Found, 'surface'>) =>
  !spec.home && !spec.joined && !spec.from;

export const hidden = (element: Element | null) =>
  !!element && getComputedStyle(element).visibility !== 'visible';

function baseOf(element: HTMLElement): Base {
  let base: Base = { element, z: 0 };
  for (let at: HTMLElement | null = element; at; at = at.parentElement) {
    const z = Number.parseInt(getComputedStyle(at).zIndex, 10);
    if (!Number.isNaN(z)) base = { element: at, z };
  }
  return base;
}

export function find(surface: Surface): Found | null {
  const { element, spec } = surface;
  const own = element.getBoundingClientRect();
  if (own.width < 1 || own.height < 1 || hidden(element.parentElement)) return null;
  const panel = spec.panel ? spec.panel() : element;
  if (!panel) return null;
  const { borderTopLeftRadius, borderBottomRightRadius } = getComputedStyle(panel);
  // What hangs from a bar is square at the top.
  const radius = Math.max(...[borderTopLeftRadius, borderBottomRightRadius].map(Number.parseFloat));
  return {
    surface,
    own: toBox(own),
    panel: panel === element ? toBox(own) : restBox(panel),
    radius: radius || 0,
    base: LAYER_Z[spec.layer] === undefined ? baseOf(element) : null,
  };
}
