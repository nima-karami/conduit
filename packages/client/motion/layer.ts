import { Content, type Entrance, Farewell, type Scrolls } from './content';
import { type Found, hidden, isRoot, LAYER_Z } from './found';
import type { Box, Outline } from './piece';
import { samePlace } from './section-plan';
import type { Renderer, Shape } from './shapes';
import type { Surface, SurfaceLayer } from './surfaces';

export interface Panel<Shaped extends Outline> extends Found {
  piece: Shaped;
  shows: string | undefined;
  content: Content | null;
  /** Seconds until it is taken away, or null while it is in the page. */
  going: number | null;
  /** What was on it is already fading. */
  parted: boolean;
}
export type Next = ReadonlyMap<string, Found>;

/** The empty shape of what closes fades over the last of its time. */
const FADING_S = 0.12;
const STILL = 0.8;
/** Around a panel there is nothing to uncover from the top. */
const BESIDE: Entrance = { how: 'fade', wait: 0.04, time: 0.26 };
export const REPLACED: Entrance = { how: 'fade', wait: 0, time: 0.13 };

/** Surfaces that are drawn together, with what stands on them. How their shapes move is decided below. */
export abstract class Layer<Shaped extends Outline = Outline> {
  readonly panels = new Map<string, Panel<Shaped>>();
  private farewells: Farewell[] = [];
  private canvas: CanvasRenderingContext2D | null = null;
  moving = false;

  constructor(
    protected readonly name: SurfaceLayer,
    private readonly host: HTMLElement,
    private readonly scrolls: Scrolls,
  ) {}

  /** Before anything is sent anywhere. */
  protected abstract begin(next: Next, turned: boolean): void;
  /** The shape of a panel that is there now, on its way. `known` is the panel it has been. */
  protected abstract shape(
    found: Found,
    known: Panel<Shaped> | undefined,
    next: Next,
    turned: boolean,
  ): Shaped;
  /** Its element has gone. False if nothing of its shape is left to go. */
  protected abstract dismiss(panel: Panel<Shaped>, next: Next, turned: boolean): boolean;
  protected abstract standing(found: Found): Shaped;
  /** How content comes: with its panel, with another page, or in place of what was on the panel. */
  protected abstract entrance(
    as: 'panel' | 'page' | 'other',
    isElement: boolean,
    piece: Shaped,
  ): Entrance;
  /** Returns how much still moves. */
  protected abstract advance(seconds: number): number;
  /** A shape that is going and is no longer seen. */
  protected abstract isBack(panel: Panel<Shaped>): boolean;
  protected abstract shapes(moving: readonly Panel<Shaped>[]): Shape[];
  /** Every shape at its end, at once. */
  protected abstract settleShapes(): void;
  /** Whether it is painted as something that floats, or as the panels are. */
  protected get raised(): boolean {
    return true;
  }
  /** It takes no part in what others do. */
  protected isAlone(_id: string, found: Found, _next: Next): boolean {
    return !!found.base;
  }
  /** How far what stands on a panel still is from its place. */
  protected awayFrom(_panel: Panel<Shaped>): { by: number; end: number } | null {
    return null;
  }

  /** Everything is where `next` has it, at once. */
  rest(next: Next) {
    this.release();
    this.panels.clear();
    for (const [id, found] of next)
      this.panels.set(id, {
        ...found,
        piece: this.standing(found),
        shows: found.surface.spec.shows,
        content: null,
        going: null,
        parted: false,
      });
  }

  /** Begins to move if anything has changed. True if it is another page. */
  change(next: Next): boolean {
    const turned = [...next].some(([id, { surface }]) => {
      const { shows } = surface.spec;
      const known = this.panels.get(id);
      const root = isRoot({ surface });
      return root && known && (known.surface.element !== surface.element || known.shows !== shows);
    });
    const come = [...next].some(([id]) => this.panels.get(id)?.going !== null);
    const gone = [...this.panels].filter(([id, { going }]) => !next.has(id) && going === null);
    const other = [...next].some(([id, found]) => {
      const known = this.panels.get(id);
      return (
        known?.going === null &&
        (known.surface.element !== found.surface.element ||
          known.shows !== found.surface.spec.shows ||
          !samePlace(known.panel, found.panel))
      );
    });
    if (!turned && !come && !gone.length && !other) return false;

    this.begin(next, turned);
    for (const [id, panel] of gone) {
      this.part(panel);
      if (!this.dismiss(panel, next, turned)) this.panels.delete(id);
    }
    for (const [id, found] of next) this.bring(id, found, next, turned);
    this.moving = true;
    return turned;
  }

  private bring(id: string, found: Found, next: Next, turned: boolean) {
    const { spec, element } = found.surface;
    const known = this.panels.get(id);
    const isNew = !known || known.going !== null;
    const isOther = known?.surface.element !== element || known.shows !== spec.shows;
    const isKept = this.isAlone(id, found, next) && !isNew && !isOther;
    if (known && isKept && !known.content && samePlace(known.panel, found.panel)) {
      Object.assign(known, found);
      return;
    }
    if (known && known.surface.element !== element && !isNew) this.part(known);
    const piece = this.shape(found, known, next, turned);
    this.stopFarewell(element);
    const content: Content =
      known?.content ?? new Content(element, !spec.panel && this.name !== 'view');
    const fresh = { piece, shows: spec.shows, content, going: null, parted: false };
    this.panels.set(id, { ...found, ...fresh });
    // Part of an element that now shows something else is the same content at another place.
    if (isNew || (isOther && (turned || !spec.panel))) {
      const as = turned ? 'page' : isNew ? 'panel' : 'other';
      const isElement = known?.surface.element !== element;
      content.enter(turned && spec.panel ? BESIDE : this.entrance(as, isElement, piece));
    }
  }

  /** What is on the panel fades where it is, while the panel goes on without it. */
  private part(panel: Panel<Shaped>) {
    const { surface, own, content, parted, base } = panel;
    const { element } = surface;
    // On its way in it was still mostly unseen.
    const seen = !content?.entering;
    content?.release();
    panel.content = null;
    panel.parted = true;
    if (parted || !seen) return;
    const inPlace = element.isConnected && element.getClientRects().length > 0;
    const farewell = inPlace
      ? hidden(element) && Farewell.of(element, own, this.edgesOf(panel))
      : Farewell.copy(element, own, this.scrolls, base?.z, this.edgesOf(panel));
    if (farewell) this.farewells.push(farewell);
  }

  /** What a panel's content must stay inside. A strip is not all panel, and ends at its own edges. */
  protected edgesOf({ surface: { spec }, piece }: Panel<Shaped>): Outline | undefined {
    return spec.panel ? undefined : piece;
  }

  /** The page removes the element next, and a copy can only be made while it is there. */
  leaving(surface: Surface) {
    const panel = this.panels.get(surface.spec.id);
    if (panel?.surface !== surface || panel.going !== null || panel.content?.entering) return;
    const { own, base } = panel;
    const edges = this.edgesOf(panel);
    const farewell = Farewell.copy(surface.element, own, this.scrolls, base?.z, edges);
    if (farewell) this.farewells.push(farewell);
    panel.parted = true;
    this.moving = true;
  }

  /** What has just gone, as it stood. */
  get left(): HTMLElement[] {
    return this.farewells.map(({ element }) => element);
  }

  forget(id: string) {
    this.panels.get(id)?.content?.release();
    this.panels.delete(id);
  }

  private stopFarewell(element: HTMLElement) {
    this.farewells = this.farewells.filter((farewell) => {
      if (!farewell.is(element)) return true;
      farewell.stop();
      return false;
    });
  }

  step(seconds: number) {
    let unrest = this.advance(seconds);
    this.farewells = this.farewells.filter((farewell) => farewell.step(seconds));
    for (const [id, panel] of this.panels) {
      panel.content?.step(seconds);
      if (panel.content?.entering) unrest += 9;
      if (panel.going === null) continue;
      panel.going = this.isBack(panel) ? 0 : panel.going - seconds;
      if (panel.going <= 0) this.panels.delete(id);
    }
    this.moving = unrest > STILL || this.farewells.length > 0;
  }

  paint(renderer: Renderer) {
    this.drawPanels(renderer);
    for (const panel of this.panels.values()) {
      const away = this.awayFrom(panel);
      panel.content?.paint(panel.own, panel.piece, away?.by, away?.end);
    }
  }

  /** What rides is back at its place, so that the page can be measured. */
  settle() {
    for (const panel of this.panels.values()) panel.content?.settle();
  }

  protected drawPanels(renderer: Renderer) {
    if (!this.canvas) {
      const canvas = document.createElement('canvas');
      canvas.dataset.motion = this.name;
      canvas.setAttribute('aria-hidden', 'true');
      canvas.style.cssText =
        'position:fixed;inset:0;width:100vw;height:100vh;margin:0;pointer-events:none';
      this.canvas = canvas.getContext('2d');
      if (!this.canvas) throw new Error('no 2D canvas');
    }
    // What does not take part is painted by the page.
    const moving = [...this.panels.values()].filter((p) => p.content || p.going !== null);
    this.place(this.canvas.canvas, moving);
    const longest = Math.max(...moving.map(({ going }) => going ?? Number.POSITIVE_INFINITY));
    this.canvas.canvas.style.opacity = Math.min(1, longest / FADING_S).toFixed(3);
    renderer.draw(this.canvas, this.shapes(moving), this.raised);
  }

  /** Right under the topmost panel it draws, and over that panel's own backdrop. */
  private place(canvas: HTMLCanvasElement, moving: readonly Panel<Shaped>[]) {
    let parent = this.host;
    let z = LAYER_Z[this.name];
    if (z === undefined) {
      const bases = moving.flatMap(({ surface, base }) => (base ? [{ surface, base }] : []));
      const top = bases.reduce<(typeof bases)[number] | null>(
        (best, one) => (best && best.base.z >= one.base.z ? best : one),
        null,
      );
      const holder = top && top.base.element !== top.surface.element ? top.base.element : null;
      // On its way out the panel has lost its backdrop.
      const backdrop = holder?.isConnected ? holder : null;
      parent = backdrop ?? document.body;
      z = backdrop ? -1 : (top?.base.z ?? 1) - 1;
    }
    if (canvas.parentElement !== parent) parent.append(canvas);
    canvas.style.zIndex = String(z);
  }

  /** The page paints itself again. */
  release() {
    this.settleShapes();
    for (const [id, panel] of this.panels) {
      panel.content?.release();
      panel.content = null;
      if (panel.going !== null) this.panels.delete(id);
    }
    for (const farewell of this.farewells) farewell.stop();
    this.farewells = [];
    this.moving = false;
    if (!this.canvas) return;
    const { canvas } = this.canvas;
    canvas.remove();
    canvas.width = canvas.height = 0;
    this.canvas = null;
  }
}

/** Inside its host nothing of it shows; the edge it came out of is the one it has to be clear of. */
export function isInside(host: Box, box: Box, hungUp: boolean): boolean {
  return (
    box[0] >= host[0] &&
    box[2] <= host[2] &&
    box[1] >= host[1] + (hungUp ? 1 : 0) &&
    box[3] <= host[3] - (hungUp ? 0 : 1)
  );
}
