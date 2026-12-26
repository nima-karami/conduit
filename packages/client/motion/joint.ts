// The shape a control makes with the list under it, as the page draws it at rest
// (../components/seam.tsx) and as the motion ends (./pour.ts): the two have to agree to the pixel.

const FILLET = 12;

/** How far the curve between a control and a wider list reaches along each of the two. */
export const filletOf = (depth: number, hostRadius: number) =>
  Math.max(0, Math.min(FILLET, depth - hostRadius));

/** How far a list reaches into a control of its width, so that no round corner shows between them. */
export const overlapOf = (depth: number, radius: number, hostRadius: number) =>
  Math.max(0, Math.min(radius + hostRadius + 1, depth - hostRadius));

/** As the browser snaps what it paints, or a line would shift as the canvas goes. */
export function onPixel(value: number): number {
  const scale = window.devicePixelRatio || 1;
  return Math.round(value * scale) / scale;
}

const ROUNDEST = 10;
/** How round the control's own corners are, as far as the shared outline follows them. */
export function hostRadius(element: Element): number {
  const { borderTopLeftRadius, borderBottomRightRadius } = getComputedStyle(element);
  const own = [borderTopLeftRadius, borderBottomRightRadius].map((r) => Number.parseFloat(r) || 0);
  return Math.min(Math.max(...own), ROUNDEST);
}
