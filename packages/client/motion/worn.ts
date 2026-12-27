import { INSIDE, wearMoving } from './host';
import type { Box } from './piece';
import type { Paint } from './shapes';

/** What a layer's shapes have put on their controls while its canvas draws the edge around them. */
export class Worn {
  private readonly on = new Map<string, { host: HTMLElement; off(): void }>();

  put(id: string, host: HTMLElement | null, paint: Paint | undefined) {
    if (this.on.get(id)?.host === host) return;
    this.takeOff(id);
    if (paint && host?.isConnected) this.on.set(id, { host, off: wearMoving(host, paint) });
  }
  takeOff(id: string) {
    this.on.get(id)?.off();
    this.on.delete(id);
  }
  clear() {
    for (const id of [...this.on.keys()]) this.takeOff(id);
  }
  get ids(): string[] {
    return [...this.on.keys()];
  }
}

/** A control is under the canvas, and is seen through it with all that changes on it. */
export function seeThrough(canvas: HTMLCanvasElement, controls: readonly Box[]) {
  const holes = controls.map(
    ([left, top, right, bottom]) =>
      `M${left + INSIDE} ${top + INSIDE}H${right - INSIDE}V${bottom - INSIDE}H${left + INSIDE}Z`,
  );
  const { innerWidth, innerHeight } = window;
  const clip = holes.length
    ? `path(evenodd, "M0 0H${innerWidth}V${innerHeight}H0Z${holes.join('')}")`
    : '';
  if (canvas.style.clipPath !== clip) canvas.style.clipPath = clip;
}
