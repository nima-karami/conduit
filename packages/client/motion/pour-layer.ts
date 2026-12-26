import type { Entrance, Scrolls } from './content';
import { type Found, toBox } from './found';
import { inSteps } from './frames';
import { INSIDE, isWhole, wearMoving } from './host';
import { hostRadius, onPixel } from './joint';
import { FADING_S, Layer, type Panel, REPLACED } from './layer';
import type { Box } from './piece';
import { Pour, type Source } from './pour';
import type { Renderer, Shape, Tone } from './shapes';

/** Where and when the mouse was last pressed; a key press has no place. */
export interface Press {
  x: number;
  y: number;
  at: number;
}
/** Longer than a press takes to open a menu. */
const FRESH_MS = 700;

const EDGE_OF = { left: 0, up: 1, right: 2, down: 3 } as const;
const SIDES = ['left', 'top', 'right', 'bottom'] as const;
const holds = ([left, top, right, bottom]: Box, x: number, y: number) =>
  x >= left && x <= right && y >= top && y <= bottom;
const snapped = ([left, top, right, bottom]: Box): Box => [
  onPixel(left),
  onPixel(top),
  onPixel(right),
  onPixel(bottom),
];
const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));

/** Dropdowns and menus: each runs out of what opened it and is drawn back into it. */
export class PourLayer extends Layer<Pour> {
  /** What each has put on its control while the canvas draws the edge around it. */
  private readonly worn = new Map<string, { host: HTMLElement; off(): void }>();

  constructor(
    private readonly press: () => Press | null,
    ...rest: [host: HTMLElement, scrolls: Scrolls]
  ) {
    super('pour', ...rest);
  }

  protected override begin() {}

  private sourceOf({ surface, panel }: Pick<Found, 'surface' | 'panel'>, before?: Source): Source {
    const { pours, from } = surface.spec;
    const host = pours?.joined?.();
    if (pours && host?.isConnected) {
      const { left, top, right, bottom, width } = host.getBoundingClientRect();
      if (width > 0)
        return {
          kind: 'joined',
          toward: EDGE_OF[pours.toward],
          host: snapped([left, top, right, bottom]),
          radius: before?.kind === 'joined' ? before.radius : hostRadius(host),
        };
    }
    // What it came out of has gone too: it goes to where that was.
    if (before) return before;
    const rect = from?.();
    if (pours?.under && rect)
      return { kind: 'side', toward: EDGE_OF[pours.toward], row: toBox(rect) };
    const [left, top, right, bottom] = panel;
    const x = rect ? (rect.left + rect.right) / 2 : (left + right) / 2;
    const y = rect ? (rect.top + rect.bottom) / 2 : (top + bottom) / 2;
    return { kind: 'point', x: clamp(x, left, right), y: clamp(y, top, bottom) };
  }

  /** Where along the control it was pressed just now. */
  private pressedIn(place: Box, { toward }: { toward: number }): number | undefined {
    const press = this.press();
    if (!press || performance.now() - press.at > FRESH_MS) return undefined;
    if (!holds(place, press.x, press.y)) return undefined;
    return toward % 2 ? press.x : press.y;
  }

  protected override standing(found: Found) {
    return Pour.standing(snapped(found.panel), found.radius, this.sourceOf(found));
  }

  protected override shape(found: Found, known: Panel<Pour> | undefined) {
    const source = this.sourceOf(found, known?.piece.source);
    const panel = snapped(found.panel);
    let pour = known?.piece.source.kind === source.kind ? known.piece : null;
    if (!pour) {
      const pressed = source.kind === 'joined' ? this.pressedIn(source.host, source) : undefined;
      pour = new Pour(panel, found.radius, source, pressed);
    }
    pour.source = source;
    pour.open(panel, found.radius);
    this.putOn(found);
    return pour;
  }

  protected override dismiss(panel: Panel<Pour>) {
    const { piece } = panel;
    const source = this.sourceOf(panel, piece.source);
    const pressed = source.kind === 'joined' ? this.pressedIn(panel.panel, source) : undefined;
    piece.follow(source);
    piece.close(source, pressed);
    this.putOn(panel);
    // Until it is back (see `advance`).
    panel.going = Number.POSITIVE_INFINITY;
    this.stay(panel);
    return true;
  }

  /** The page can scroll on under a list that goes back. What it goes back into takes it along. */
  private stay(panel: Panel<Pour>) {
    const { piece, surface } = panel;
    const host = surface.spec.pours?.joined?.();
    if (!host?.isConnected || piece.source.kind !== 'joined') return;
    piece.follow(this.sourceOf(panel, piece.source));
    if (isWhole(host, host.getBoundingClientRect())) return;
    // Half of the outline would stand over what hides the control.
    this.takeOff(surface.spec.id);
    panel.going = FADING_S;
  }

  private putOn({ surface: { spec } }: Pick<Found, 'surface'>) {
    const host = spec.pours?.joined?.() ?? null;
    if (this.worn.get(spec.id)?.host === host) return;
    this.takeOff(spec.id);
    if (spec.pours && host?.isConnected)
      this.worn.set(spec.id, { host, off: wearMoving(host, spec.pours.paint) });
  }
  private takeOff(id: string) {
    this.worn.get(id)?.off();
    this.worn.delete(id);
  }

  protected override entrance(
    as: 'panel' | 'page' | 'other',
    _isElement: boolean,
    { source }: Pour,
  ): Entrance {
    if (as === 'other') return REPLACED;
    if (source.kind === 'point') return { how: 'fade', wait: 0.05, time: 0.14 };
    return { how: 'follow', toward: SIDES[source.toward], wait: 0, time: 0.4 };
  }

  protected override advance(seconds: number) {
    const panels = [...this.panels];
    for (const [, panel] of panels) if (panel.going === Number.POSITIVE_INFINITY) this.stay(panel);
    inSteps(seconds, (part) => {
      for (const [, { piece }] of panels) piece.step(part);
    });
    for (const [id, panel] of panels) {
      if (panel.going !== Number.POSITIVE_INFINITY || !panel.piece.isOver) continue;
      // The control has its own look again under what is left of the picture.
      this.takeOff(id);
      panel.going = FADING_S;
    }
    return panels.some(([, { piece, going }]) => going !== null || piece.isMoving) ? 9 : 0;
  }

  protected override isBack() {
    return false;
  }

  protected override shapes(moving: readonly Panel<Pour>[]) {
    const shapes: Shape[] = [];
    // What came first lies under what came later.
    for (const { piece, surface } of moving) {
      const { pours } = surface.spec;
      const tone: Tone = pours?.paint ?? 'raised';
      const plain = { gap: null, soft: 0, tone, reach: Math.max(0, piece.reach.value) };
      const kin: number[] = [];
      if (piece.neck) {
        const { box, at: strings, radius } = piece.neck;
        kin.push(shapes.length);
        shapes.push({ ...plain, box, strings, radius: Math.max(0, radius), kin: [], lift: 0 });
      }
      const { box, at: strings, radius } = piece.list;
      const lift = clamp(piece.shade.value, 0, 1);
      shapes.push({ ...plain, box, strings, radius: Math.max(0, radius), kin, lift });
    }
    return shapes;
  }

  protected override drawPanels(renderer: Renderer) {
    super.drawPanels(renderer);
    const canvas = this.canvas?.canvas;
    if (!canvas) return;
    const holes = this.holes().map(
      ([left, top, right, bottom]) => `M${left} ${top}H${right}V${bottom}H${left}Z`,
    );
    const { innerWidth, innerHeight } = window;
    const clip = holes.length
      ? `path(evenodd, "M0 0H${innerWidth}V${innerHeight}H0Z${holes.join('')}")`
      : '';
    if (canvas.style.clipPath !== clip) canvas.style.clipPath = clip;
  }

  /** A control is under the canvas, and is seen through it with all that changes on it. */
  private holes(): Box[] {
    return [...this.worn.keys()].flatMap((id) => {
      const source = this.panels.get(id)?.piece.source;
      if (source?.kind !== 'joined') return [];
      const [left, top, right, bottom] = source.host;
      const [x, y] = [(left + right) / 2, (top + bottom) / 2];
      const isCovered = [...this.panels].some(
        ([other, { going, piece }]) => other !== id && going === null && holds(piece.box, x, y),
      );
      if (isCovered) return [];
      return [[left + INSIDE, top + INSIDE, right - INSIDE, bottom - INSIDE] as Box];
    });
  }

  /**
   * Right under the first frame that moves, among all that floats: a list opened in a floating panel
   * is drawn over that panel, and what comes out from under a menu is drawn under it.
   */
  protected override place(canvas: HTMLCanvasElement, moving: readonly Panel<Pour>[]) {
    const frames = moving.flatMap(({ surface, going }) => {
      const frame = surface.spec.pours?.under?.() ?? (going === null ? surface.element : null);
      return frame?.isConnected ? [frame] : [];
    });
    const [first] = [...frames, ...(canvas.isConnected ? [] : this.left)].sort((a, b) =>
      a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1,
    );
    canvas.style.zIndex = String(moving.find(({ base }) => base)?.base?.z ?? 0);
    if (first && canvas.nextSibling !== first) first.before(canvas);
    else if (!canvas.isConnected) document.body.append(canvas);
  }

  protected override settleShapes() {
    for (const { piece } of this.panels.values()) piece.settle();
    for (const id of [...this.worn.keys()]) this.takeOff(id);
  }
}
