import type { Scrolls } from './content';
import { FloatingLayer, type Gliding } from './floating-layer';
import { type Found, toBox } from './found';
import { isWhole } from './host';
import { hostRadius, onPixel } from './joint';
import type { Next, Panel } from './layer';
import { dimmed } from './paint';
import type { Box } from './piece';
import { Pop, type Start } from './pop';
import type { Paint, Renderer, Shape } from './shapes';
import type { Popping } from './surfaces';
import { seeThrough, Worn } from './worn';

/** Colours are mixed once for each of so many steps of the scrim. */
const SHADES = 12;

function startOf(control: HTMLElement | null, rect: DOMRect | null, joined: boolean): Start | null {
  const place = control?.isConnected ? control.getBoundingClientRect() : rect;
  if (!place?.width) return null;
  const [left, top, right, bottom] = toBox(place);
  const box: Box = [onPixel(left), onPixel(top), onPixel(right), onPixel(bottom)];
  // Half of its outline would stand over what hides the control.
  const isOne = joined && !!control && isWhole(control, place);
  return { box, radius: control ? hostRadius(control) : 8, joined: isOne };
}

/** Dialogs. One that `pops` is a drop out of the control that was pressed. */
export class DialogLayer extends FloatingLayer {
  private readonly worn = new Worn();
  private shades = new Map<Paint, Paint[]>();
  /** Open ones that have changed their size: what is on them rides with their top left corner. */
  private readonly resized = new Set<string>();

  constructor(host: HTMLElement, scrolls: Scrolls) {
    super('dialog', host, scrolls);
  }

  protected override standing(found: Found): Gliding {
    const { panel, radius, surface } = found;
    return surface.spec.pops ? Pop.standing(panel, radius) : super.standing(found);
  }

  protected override shape(found: Found, known: Panel<Gliding> | undefined, next: Next): Gliding {
    const { surface, panel, radius } = found;
    const { pops, id } = surface.spec;
    if (!pops) return super.shape(found, known, next);
    let pop = known?.piece instanceof Pop ? known.piece : null;
    if (!pop) {
      const control = pops.leaves();
      const start = startOf(control, pops.from(), !!control);
      pop = new Pop(panel, radius, start);
      this.wear(id, pops, start?.joined ? control : null);
    } else if (known?.going === null && known.panel.some((at, i) => Math.abs(at - panel[i]) > 0.5))
      this.resized.add(id);
    pop.open(panel, radius);
    return pop;
  }

  protected override awayFrom({ surface, panel, piece }: Panel<Gliding>) {
    if (!this.resized.has(surface.spec.id)) return null;
    return { by: piece.box[0] - panel[0], down: piece.box[1] - panel[1] };
  }

  protected override dismiss(panel: Panel<Gliding>, next: Next): boolean {
    const { piece, surface } = panel;
    const { pops, id } = surface.spec;
    this.resized.delete(id);
    if (!pops || !(piece instanceof Pop)) return super.dismiss(panel, next);
    const back = pops.returns();
    const start = back && startOf(back.control, null, back.joined);
    piece.close(start);
    this.wear(id, pops, back && start?.joined ? back.control : null);
    // Until it is back.
    panel.going = Number.POSITIVE_INFINITY;
    return true;
  }

  private wear(id: string, { paint }: Popping, control: HTMLElement | null) {
    this.worn.put(id, control, paint ?? undefined);
  }
  protected override over(id: string) {
    this.worn.takeOff(id);
  }

  protected override advance(seconds: number) {
    const unrest = super.advance(seconds);
    for (const id of this.worn.ids) {
      const piece = this.panels.get(id)?.piece;
      if (!(piece instanceof Pop) || !piece.neck) this.worn.takeOff(id);
    }
    return unrest;
  }

  protected override dropShapes(panel: Panel<Gliding>, drop: Pop, at: number): Shape[] {
    const { pops } = panel.surface.spec;
    const tone = pops?.paint ?? 'raised';
    const [body] = super.dropShapes(panel, drop, at);
    const { neck } = drop;
    if (!neck || !pops?.paint) return drop.isIn ? [] : [{ ...body, tone }];
    const reach = Math.max(0, drop.reach.value);
    const { box, at: strings, radius } = neck;
    const shapes: Shape[] = [
      {
        ...body,
        box,
        strings,
        radius: Math.max(0, radius),
        lift: 0,
        reach,
        tone: this.seen(pops.paint),
      },
    ];
    if (!drop.isIn) shapes.push({ ...body, tone, reach, kin: [at] });
    return shapes;
  }

  /** The control is drawn over the scrim, and stands under it. */
  private seen(paint: Paint): Paint {
    const level = Math.round(this.scrims.dimmed * SHADES);
    const known = this.shades.get(paint) ?? [];
    this.shades.set(paint, known);
    known[level] ??= dimmed(
      paint,
      getComputedStyle(document.documentElement).getPropertyValue('--scrim'),
      level / SHADES,
    );
    return known[level];
  }

  protected override drawPanels(renderer: Renderer) {
    super.drawPanels(renderer);
    if (!this.canvas) return;
    const controls = this.worn.ids.flatMap((id) => {
      const piece = this.panels.get(id)?.piece;
      return piece instanceof Pop && piece.control ? [piece.control] : [];
    });
    seeThrough(this.canvas.canvas, controls);
  }

  protected override settleShapes() {
    super.settleShapes();
    this.worn.clear();
    this.resized.clear();
    this.shades.clear();
  }
}
