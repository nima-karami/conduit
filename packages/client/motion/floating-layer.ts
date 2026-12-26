import type { Entrance } from './content';
import { Drop } from './drop';
import { type Found, toBox } from './found';
import { inSteps } from './frames';
import { FADING_S, isInside, Layer, type Next, type Panel, REPLACED } from './layer';
import { type Box, joinedTo, Piece, tuckedInto } from './piece';
import { Scrims } from './scrim';
import type { Renderer, Shape, Tone } from './shapes';
import type { SurfaceLayer, SurfaceSpec } from './surfaces';

// What opens out of a control and closes into it: dialogs, toasts, and what hangs from a bar.
// Dropdowns and menus are in ./pour-layer.ts.

type FloatingName = Exclude<SurfaceLayer, 'page' | 'pour'>;

/** How far a joined shape reaches, so that its curve ends on the outline in shell/bar-menu.tsx. */
const JOINED = 26;
const RAISED_PX = 36;

const COMES: Record<FloatingName, number> = {
  bar: 1.05,
  dialog: 1.05,
  toast: 1.05,
  menu: 1.7,
  view: 1,
};
const GOES: Record<FloatingName, number> = {
  bar: 1.05,
  dialog: 1.9,
  toast: 1.9,
  menu: 2.2,
  view: 1,
};
/** What closes into its control is gone before it has quite arrived; in a bar, the bar hides it. */
const GONE_S: Record<FloatingName, number> = {
  bar: Number.POSITIVE_INFINITY,
  dialog: 0.3,
  toast: 0.3,
  menu: 0.24,
  view: 0,
};
const ENTRANCES: Record<FloatingName, Entrance> = {
  bar: { how: 'fade', wait: 0, time: 0.16 },
  dialog: { how: 'fade', wait: 0.1, time: 0.18 },
  toast: { how: 'fade', wait: 0.1, time: 0.18 },
  menu: { how: 'fade', wait: 0.05, time: 0.14 },
  view: { how: 'fade', wait: 0.04, time: 0.16 },
};
const IN_DROP: Entrance = { how: 'fade', wait: 0, time: 0.15 };
const TURNED: Entrance = { how: 'wipe', wait: 0.2, time: 0.44 };

const holds = (box: Box, x: number, y: number) =>
  x > box[0] && x < box[2] && y > box[1] && y < box[3];
/** The backdrop that holds a dialog above the page, where it has one. */
const backdropOf = ({ surface, base }: Pick<Found, 'surface' | 'base'>) =>
  base && base.element !== surface.element ? base.element : null;

/** Four edges on springs, or a drop. */
export type Gliding = Piece | Drop;

export class FloatingLayer extends Layer<Gliding> {
  protected readonly scrims = new Scrims();
  /** Panels of the page that something in this layer is joined to: drawn here as well. Kept after
   *  that has closed, which still needs the place it goes back into. */
  private readonly lent = new Map<string, Found>();
  private before = new Map<string, Box>();
  /** Those that something is joined to. */
  private hosts = new Set<string | undefined>();

  constructor(
    protected override readonly name: FloatingName,
    ...rest: [host: HTMLElement, scrolls: ConstructorParameters<typeof Layer>[2]]
  ) {
    super(name, ...rest);
  }

  lend(hosts: Next) {
    for (const [id, found] of hosts) this.lent.set(id, found);
  }

  private hostOf(joined: string | undefined): Box | undefined {
    if (!joined) return undefined;
    return this.panels.get(joined)?.piece.box ?? this.lent.get(joined)?.panel;
  }

  protected override begin(next: Next) {
    this.before = new Map([...this.panels].map(([id, { piece }]) => [id, piece.box]));
    this.hosts = new Set(
      [...this.panels.values(), ...next.values()].map(({ surface }) => surface.spec.joined),
    );
    if (this.name === 'dialog') this.dim(next);
  }

  protected override isAlone(id: string, found: Found) {
    return !!found.base || (this.name === 'bar' && !this.hosts.has(id));
  }

  protected override standing({ panel, radius }: Found): Gliding {
    return new Piece(panel, radius);
  }

  protected override entrance(
    as: 'panel' | 'page' | 'other',
    _isElement: boolean,
    piece: Gliding,
  ): Entrance {
    if (as === 'other') return REPLACED;
    if (piece instanceof Drop) return { ...IN_DROP, once: () => piece.isWide };
    return as === 'page' ? TURNED : ENTRANCES[this.name];
  }

  protected override shape(found: Found, known: Panel<Gliding> | undefined, next: Next): Gliding {
    let piece = known?.piece;
    if (!piece) {
      const from = found.surface.spec.from?.();
      const waits = () =>
        this.name === 'view' ? found.panel : this.waitingPlace(found, this.before);
      piece = new Piece(from ? toBox(from) : waits(), from ? 12 : found.radius);
    }
    piece.to(this.reach(found, next), found.radius, COMES[this.name]);
    return piece;
  }

  /** Backdrops come and go with their dialogs; one that takes another's place does neither. */
  private dim(next: Next) {
    const before = new Map<HTMLElement, number>();
    for (const panel of this.panels.values()) {
      const backdrop = panel.going === null && backdropOf(panel);
      if (backdrop) before.set(backdrop, panel.base?.z ?? 0);
    }
    const after = new Set([...next.values()].flatMap((found) => backdropOf(found) ?? []));
    const come = [...after].filter((backdrop) => !before.has(backdrop));
    const gone = [...before].filter(([backdrop]) => !after.has(backdrop) && !backdrop.isConnected);
    if (come.length && gone.length) return;
    for (const backdrop of come) this.scrims.come(backdrop);
    for (const [, z] of gone) this.scrims.go(z);
  }

  /** Where a joined panel's shape ends: inside the one it is attached to. */
  private reach({ surface, panel }: Found, all: Next): Box {
    const { joined } = surface.spec;
    const host = joined && (all.get(joined) ?? this.lent.get(joined));
    return host ? joinedTo(host.panel, panel) : panel;
  }

  private waitingPlace(found: Found, before: ReadonlyMap<string, Box>): Box {
    const { home, joined } = found.surface.spec;
    const [left, top, right, bottom] = found.panel;
    if (this.name === 'toast') {
      // It rises from under the window's edge and sinks behind it.
      const below = window.innerHeight + 8;
      return [left, below, right, below + bottom - top];
    }
    const x = (left + right) / 2;
    const y = (top + bottom) / 2;
    const place =
      before.get(home ?? joined ?? '') ??
      [...before.values()].find((box) => holds(box, x, y)) ??
      before.values().next().value;
    return tuckedInto(place ?? found.panel, found.panel);
  }

  protected override dismiss(panel: Panel<Gliding>, next: Next) {
    const { spec } = panel.surface;
    const pace = GOES[this.name];
    const control = spec.from?.();
    if (control) {
      // What closes ends in the control's own shape; a joined piece has to fit inside its bar, and
      // what was opened at a point has no shape to end in.
      const x = (control.left + control.right) / 2;
      const y = (control.top + control.bottom) / 2;
      const half = (size: number) => (spec.joined ? 8 : Math.max(16, size) / 2);
      const w = half(control.width);
      const h = half(control.height);
      panel.piece.to([x - w, y - h, x + w, y + h], Math.min(panel.radius, w, h), pace);
    } else {
      const homes = new Map([...next].map(([key, { panel: box }]) => [key, box]));
      panel.piece.to(this.waitingPlace(panel, homes), panel.radius, pace);
    }
    panel.going = this.lasts(spec);
    return true;
  }

  private lasts({ joined }: SurfaceSpec): number {
    return joined ? Number.POSITIVE_INFINITY : GONE_S[this.name];
  }

  protected override advance(seconds: number) {
    const pieces = [...this.panels.values()].map(({ piece }) => piece);
    inSteps(seconds, (part) => {
      for (const piece of pieces) piece.step(part);
    });
    this.scrims.step(seconds);
    for (const [id, panel] of this.panels) {
      if (panel.going !== Number.POSITIVE_INFINITY) continue;
      if (!(panel.piece instanceof Drop) || !panel.piece.isOver) continue;
      this.over(id);
      panel.going = FADING_S;
    }
    return pieces.reduce((sum, { unrest }) => sum + unrest, this.scrims.moving ? 9 : 0);
  }

  /** A drop is where it was going, and only its picture is left. */
  protected over(_id: string) {}

  protected override isBack({ surface, panel, piece }: Panel<Gliding>) {
    const host = this.hostOf(surface.spec.joined);
    return !!host && isInside(host, piece.box, panel[1] < host[1]);
  }

  protected override drawPanels(renderer: Renderer) {
    // A view has no shape of its own.
    if (this.name !== 'view') super.drawPanels(renderer);
  }

  protected override shapes(moving: readonly Panel<Gliding>[]) {
    // What hangs from a bar is one surface with it, all the way down.
    const tone: Tone = this.name === 'bar' ? 'panel' : 'raised';
    const plain = { gap: null, soft: 0, strings: null, tone };
    const shapes: Shape[] = [];
    const places = new Map<string, number>();
    for (const [id, { surface, panel, radius }] of this.lent) {
      if (moving.some((one) => one.surface.spec.joined === id)) {
        surface.element.dataset.lent = '';
        places.set(id, shapes.length);
        shapes.push({ ...plain, box: panel, radius, reach: JOINED, kin: [], lift: null });
      } else delete surface.element.dataset.lent;
    }
    // What the others melt into comes first.
    const rank = ({ surface: { spec } }: Panel<Gliding>) =>
      this.hosts.has(spec.id) ? 0 : spec.joined ? 1 : 2;
    for (const one of [...moving].sort((a, b) => rank(a) - rank(b))) {
      const { id, joined } = one.surface.spec;
      const { box, radius } = one.piece;
      if (one.piece instanceof Drop) {
        shapes.push(...this.dropShapes(one, one.piece, shapes.length));
        continue;
      }
      const host = joined === undefined ? undefined : places.get(joined);
      places.set(id, shapes.length);
      shapes.push({
        ...plain,
        box,
        radius,
        reach: joined || this.hosts.has(id) ? JOINED : 0,
        kin: host === undefined ? [] : [host],
        lift: this.lift(one),
      });
    }
    return shapes;
  }

  /** `at` is the place of the first of them among all that are drawn. */
  protected dropShapes(_panel: Panel<Gliding>, drop: Drop, _at: number): Shape[] {
    const lift = Math.min(1, Math.max(0, drop.shade.value));
    const plain = { gap: null, soft: 0, reach: 0, kin: [] } as const;
    const { box } = drop;
    return [{ ...plain, box, strings: drop.strings, radius: drop.radius, lift, tone: 'raised' }];
  }

  private lift({ surface, panel, piece }: Panel<Gliding>): number | null {
    if (this.name !== 'bar') return 1;
    const bar = this.hostOf(surface.spec.joined);
    if (!bar) return null;
    // It rises off the page as it comes out of the bar.
    const out = panel[1] < bar[1] ? bar[1] - piece.box[1] : piece.box[3] - bar[3];
    return Math.min(1, Math.max(0, out / RAISED_PX));
  }

  protected override settleShapes() {
    for (const { piece } of this.panels.values()) piece.settle();
    this.scrims.stop();
    for (const { surface } of this.lent.values()) delete surface.element.dataset.lent;
  }
}

/** A view stands on a panel of the page, and ends where that does. */
export class ViewLayer extends FloatingLayer {
  constructor(
    private readonly under: Layer,
    ...rest: [host: HTMLElement, scrolls: ConstructorParameters<typeof Layer>[2]]
  ) {
    super('view', ...rest);
  }
  protected override edgesOf({ surface }: Panel<Gliding>) {
    return this.under.panels.get(surface.spec.home ?? '')?.piece;
  }
}
