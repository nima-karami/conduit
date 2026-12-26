import { wornPaint } from './host';
import type { Paint } from './shapes';

type Rgba = [red: number, green: number, blue: number, alpha: number];

function parse(colour: string): Rgba {
  const numbers = colour.match(/-?[\d.]+(?:e-?\d+)?%?/g)?.map(Number.parseFloat) ?? [];
  if (numbers.length < 3) return [0, 0, 0, 0];
  const [red, green, blue, alpha = 1] = numbers;
  const scale = colour.startsWith('color(') ? 255 : 1;
  return [red * scale, green * scale, blue * scale, alpha];
}
const over = ([r, g, b, a]: Rgba, under: Rgba): Rgba => {
  const mix = (top: number, below: number) => top * a + below * (1 - a);
  return [mix(r, under[0]), mix(g, under[1]), mix(b, under[2]), 1];
};

/** What an element is painted with. While it moves the canvas paints it, and it has no fill itself. */
function painted(element: Element): { fill: string; edge: string } {
  const style = getComputedStyle(element);
  const token = (...names: string[]) =>
    names.map((name) => style.getPropertyValue(name).trim()).find(Boolean) ?? '';
  if (element.matches('[data-moving], [data-lent]')) {
    if (element.matches('.popover, .modal, .confirm, .ctxmenu'))
      return {
        fill: token('--popover-background', '--raise'),
        edge: token('--popover-border', '--border-2'),
      };
    return { fill: token('--panel'), edge: token('--border') };
  }
  const isBordered = Number.parseFloat(style.borderTopWidth) > 0;
  return { fill: style.backgroundColor, edge: isBordered ? style.borderTopColor : '' };
}

/** The colours of a frame that something comes out from under. */
export const paintOf = (frame: Element): Paint => painted(frame);

/**
 * The colours of a control and of what opens out of it. A field has its own; a button has those of
 * what it stands on. Opaque, for a list also covers what is behind it.
 */
export function hostPaint(control: Element): Paint {
  const worn = wornPaint(control);
  if (worn) return worn;
  const root = getComputedStyle(control);
  const plain = root.getPropertyValue('--border').trim();
  const isField = parse(painted(control).edge)[3] > 0;
  // Pointed at or focused, its edge is another one than at rest.
  let edge = isField ? root.getPropertyValue('--edge-color').trim() || plain : '';
  const layers: Rgba[] = [];
  for (let at = isField ? control : control.parentElement; at; at = at.parentElement) {
    const { fill, edge: line } = painted(at);
    const colour = parse(fill);
    const isEdged = parse(line)[3] > 0;
    // A row that is only tinted while it is pointed at is no surface.
    if (colour[3] === 0 || (colour[3] < 1 && !isEdged && at !== control)) continue;
    layers.push(colour);
    if (isEdged) edge ||= line;
    if (colour[3] === 1) break;
  }
  const [r, g, b] = layers.reduceRight<Rgba>(
    (under, layer) => over(layer, under),
    parse(root.getPropertyValue('--bg')),
  );
  const fill = `rgb(${[r, g, b].map((c) => Math.round(c)).join(', ')})`;
  return { fill, edge: edge || plain };
}
