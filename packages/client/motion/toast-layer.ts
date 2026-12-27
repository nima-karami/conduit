import type { Scrolls } from './content';
import { Drained } from './drained';
import { type Drop, middle } from './drop';
import { FloatingLayer, type Gliding } from './floating-layer';
import type { Found } from './found';
import type { Next, Panel } from './layer';
import type { Box } from './piece';
import { Pop, type Start } from './pop';
import type { Removing } from './removals';
import type { Shape } from './shapes';

/** Where the drop of a notice rises from and sinks back to: under the window's edge, or, for one
 *  that stands high in the window, just over itself. */
function floorOf(panel: Box): Start {
  const [x] = middle(panel);
  const top = panel[3] > window.innerHeight / 2 ? window.innerHeight + 8 : panel[1] - 30;
  return { box: [x - 20, top, x + 20, top + 26], radius: 13, joined: false };
}

/** Notices, and the rows that were removed on their way to become one or to fall. */
export class ToastLayer extends FloatingLayer {
  /** Notices that make room for another: what they say goes along. */
  private readonly rides = new Set<string>();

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

  protected override standing({ panel, radius }: Found): Gliding {
    return Pop.standing(panel, radius);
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
    if (!row || !(row.piece instanceof Drained) || row.piece.isOver) {
      // A notice that was a row stays the drop that the row became.
      if (known?.piece instanceof Drained) return super.shape(found, known, next);
      const { panel, radius } = found;
      const pop =
        known?.piece instanceof Pop ? known.piece : new Pop(panel, radius, floorOf(panel));
      if (known && !known.content?.entering && pop.target[1] !== panel[1])
        this.rides.add(found.surface.spec.id);
      pop.open(panel, radius);
      return pop;
    }
    this.panels.delete(removal.id);
    row.piece.become(found.panel, found.radius);
    return row.piece;
  }

  protected override awayFrom({ surface, piece }: Panel<Gliding>) {
    const { id } = surface.spec;
    if (!(piece instanceof Pop) || !this.rides.has(id)) return null;
    if (!piece.unrest) this.rides.delete(id);
    return { by: 0, down: middle(piece.box)[1] - middle(piece.target)[1] };
  }

  protected override dismiss(panel: Panel<Gliding>, next: Next): boolean {
    const { piece } = panel;
    this.rides.delete(panel.surface.spec.id);
    if (piece instanceof Pop) piece.close(floorOf(panel.panel));
    else if (piece instanceof Drained) piece.leave();
    else return super.dismiss(panel, next);
    panel.going = Number.POSITIVE_INFINITY;
    return true;
  }

  protected override dropShapes(panel: Panel<Gliding>, drop: Drop, at: number): Shape[] {
    const [shape] = super.dropShapes(panel, drop, at);
    const tone = drop instanceof Drained ? drop.paint : panel.surface.spec.removal?.paint;
    return [tone ? { ...shape, tone } : shape];
  }
}
