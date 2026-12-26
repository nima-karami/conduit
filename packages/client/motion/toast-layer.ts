import type { Scrolls } from './content';
import { Drained } from './drained';
import type { Drop } from './drop';
import { FloatingLayer, type Gliding } from './floating-layer';
import type { Found } from './found';
import type { Next, Panel } from './layer';
import type { Box } from './piece';
import type { Removing } from './removals';
import type { Shape } from './shapes';

/** Notices, and the rows that were removed on their way to become one or to fall. */
export class ToastLayer extends FloatingLayer {
  constructor(host: HTMLElement, scrolls: Scrolls) {
    super('toast', host, scrolls);
  }

  drain({ removal, element, box, radius, x }: Removing) {
    const { id, paint } = removal;
    const surface = { element, spec: { id, layer: 'toast' } } as const;
    this.panels.set(id, {
      surface,
      own: box,
      panel: box,
      radius,
      base: { element, z: this.level() },
      piece: new Drained(box, radius, paint, x),
      shows: undefined,
      content: null,
      going: Number.POSITIVE_INFINITY,
      parted: true,
    });
    this.moving = true;
  }

  /** Over the page and what floats there, as the notice will be. */
  private level(): number {
    const stack = document.querySelector('[data-toast-stack]');
    return (stack && Number.parseInt(getComputedStyle(stack).zIndex, 10)) || 1;
  }

  /** The row is back in the list. False if nothing is left of it that could go there. */
  restore(id: string, box: Box, radius: number): boolean {
    for (const [key, { surface, piece, going }] of this.panels) {
      if (!(piece instanceof Drained) || piece.isOver) continue;
      if (key !== id && surface.spec.removal?.id !== id) continue;
      piece.restore(box, radius, going !== null);
      this.moving = true;
      return true;
    }
    return false;
  }

  protected override shape(found: Found, known: Panel<Gliding> | undefined, next: Next): Gliding {
    const { removal } = found.surface.spec;
    const row = !known && removal && this.panels.get(removal.id);
    if (!row || !(row.piece instanceof Drained) || row.piece.isOver)
      return super.shape(found, known, next);
    this.panels.delete(removal.id);
    row.piece.become(found.panel, found.radius);
    return row.piece;
  }

  protected override dismiss(panel: Panel<Gliding>, next: Next): boolean {
    if (!(panel.piece instanceof Drained)) return super.dismiss(panel, next);
    panel.piece.leave();
    panel.going = Number.POSITIVE_INFINITY;
    return true;
  }

  protected override dropShapes(panel: Panel<Gliding>, drop: Drop, at: number): Shape[] {
    const [shape] = super.dropShapes(panel, drop, at);
    return [drop instanceof Drained ? { ...shape, tone: drop.paint } : shape];
  }
}
