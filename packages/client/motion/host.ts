// The control a dropdown is one shape with. It keeps its place and its content and wears the shape's
// fill; the outline around the two is the dropdown's (../components/seam.tsx).

import type { Rect } from '../workbench/menu-position';
import type { Paint } from './shapes';

/** While the shape moves the canvas draws its edge, so the control only fills what is inside. */
export const INSIDE = 3;

const WORN = {
  transition: 'none',
  opacity: '1',
  'border-color': 'transparent',
  outline: 'none',
  'box-shadow': 'none',
};
const NAMES = [...Object.keys(WORN), 'background', 'border-radius'];

interface Wearing {
  before: Map<string, string>;
  paint: Paint;
  radius: string | null;
  open: number;
  moving: number;
}
const wearing = new Map<HTMLElement, Wearing>();

function dress({ style }: HTMLElement, { paint: { fill }, radius, moving }: Wearing) {
  for (const [name, value] of Object.entries(WORN)) style.setProperty(name, value);
  const size = `calc(100% - ${2 * INSIDE}px)`;
  style.setProperty(
    'background',
    moving > 0
      ? `linear-gradient(${fill}, ${fill}) center / ${size} ${size} no-repeat border-box`
      : fill,
  );
  if (radius !== null) style.setProperty('border-radius', radius);
}

/** Returns the way to take it off again. What two have put on stays until both are done with it. */
function wear(
  element: HTMLElement,
  why: 'open' | 'moving',
  paint: Paint,
  radius: string | null,
): () => void {
  const { style } = element;
  const worn = wearing.get(element) ?? {
    before: new Map(NAMES.map((name) => [name, style.getPropertyValue(name)])),
    paint,
    radius: null,
    open: 0,
    moving: 0,
  };
  wearing.set(element, worn);
  worn[why]++;
  worn.paint = paint;
  worn.radius = radius ?? worn.radius;
  dress(element, worn);
  let isOn = true;
  return () => {
    if (!isOn) return;
    isOn = false;
    worn[why]--;
    if (worn.open || worn.moving) return dress(element, worn);
    wearing.delete(element);
    for (const [name, value] of worn.before) {
      if (value) style.setProperty(name, value);
      else style.removeProperty(name);
    }
  };
}

export const wearOpen = (element: HTMLElement, paint: Paint, radius: string) =>
  wear(element, 'open', paint, radius);
export const wearMoving = (element: HTMLElement, paint: Paint) =>
  wear(element, 'moving', paint, null);

/** Its colours while it wears any: they are not its own to be read. */
export const wornPaint = (element: Element): Paint | null =>
  wearing.get(element as HTMLElement)?.paint ?? null;

/** Scrolled half out of its pane, a control has no whole edge to be one shape with. */
export function isWhole(control: Element, { left, top, right, bottom }: Rect): boolean {
  for (let at = control.parentElement; at; at = at.parentElement) {
    if (getComputedStyle(at).overflow === 'visible') continue;
    const box = at.getBoundingClientRect();
    if (
      left < box.left - 1 ||
      top < box.top - 1 ||
      right > box.right + 1 ||
      bottom > box.bottom + 1
    )
      return false;
  }
  return true;
}
