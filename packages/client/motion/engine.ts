import { log } from '../log';
import { motionAllowed } from './allowed';
import { Content, type Entrance, Farewell, type Scrolls } from './content';
import { inSteps } from './frames';
import { type Box, joinedTo, Piece, Spring, tuckedInto } from './piece';
import { Scrims } from './scrim';
import { createRenderer, MAX_SHAPES, type Raise, type Renderer, type Shape } from './shapes';
import { type Surface, type SurfaceLayer, type SurfaceSpec, watchSurfaces } from './surfaces';
import { Travel } from './travel';

// How far a joined shape reaches, so its curve ends on the one the page draws at rest: the tab's is
// --tab-join, a menu's is the outline in shell/bar-menu.tsx.
const JOINED = 26;
const TAB_JOINED = 23.5;
const RAISED_PX = 36;
/** How far neighbours reach for each other while a page changes, and for how long. */
const SOAK = 46;
const SOAK_TURN_S = 0.42;
const SOAK_S = 0.3;
const MAX_STEP_S = 0.05;
const STILL = 0.8;

/** The page's canvas is behind it, the bar's between the page and the bar's controls. */
const Z: Partial<Record<SurfaceLayer, number>> = { page: -1, bar: 197, view: 0 };
const COMES: Record<SurfaceLayer, number> = {
  page: 1,
  bar: 1.05,
  dialog: 1.05,
  toast: 1.05,
  menu: 1.7,
  view: 1,
};
const GOES: Record<SurfaceLayer, number> = {
  page: 1,
  bar: 1.05,
  dialog: 1.9,
  toast: 1.9,
  menu: 2.2,
  view: 1,
};
/** A whole new page takes its time. */
const TURN = 0.5;
/** What closes into its control is gone before it has quite arrived; in a bar, the bar hides it. */
const GONE_S: Partial<Record<SurfaceLayer, number>> = {
  dialog: 0.3,
  toast: 0.3,
  menu: 0.24,
  view: 0,
};
/** The empty shape it leaves fades over the last of that. */
const FADING_S = 0.12;
const ENTRANCES: Record<SurfaceLayer, Entrance> = {
  page: { how: 'wipe', wait: 0, time: 0.44 },
  bar: { how: 'fade', wait: 0, time: 0.16 },
  dialog: { how: 'fade', wait: 0.1, time: 0.18 },
  toast: { how: 'fade', wait: 0.1, time: 0.18 },
  menu: { how: 'fade', wait: 0.05, time: 0.14 },
  view: { how: 'fade', wait: 0.04, time: 0.16 },
};
const TURNED: Entrance = { how: 'wipe', wait: 0.2, time: 0.44 };
/** Around a panel there is nothing to uncover from the top. */
const BESIDE: Entrance = { how: 'fade', wait: 0.04, time: 0.26 };
const REPLACED: Entrance = { how: 'fade', wait: 0, time: 0.13 };

const toBox = ({ left, top, right, bottom }: DOMRect): Box => [left, top, right, bottom];
/** A tab sliding along its strip is drawn where it will stand (./strip.ts). */
const restBox = (element: Element): Box => {
  const [left, top, right, bottom] = toBox(element.getBoundingClientRect());
  const x =
    element instanceof HTMLElement
      ? Number.parseFloat(element.style.getPropertyValue('translate')) || 0
      : 0;
  return [left - x, top, right - x, bottom];
};
/** The backdrop that holds a dialog above the page, where it has one. */
const backdropOf = ({ surface, base }: Pick<Found, 'surface' | 'base'>) =>
  base && base.element !== surface.element ? base.element : null;
const same = (a: Box, b: Box) => a.every((edge, i) => Math.abs(edge - b[i]) <= 0.5);
const holds = (box: Box, x: number, y: number) =>
  x > box[0] && x < box[2] && y > box[1] && y < box[3];

/** Where a floating panel stands among what else floats. */
interface Base {
  /** What holds it above the page: its own element, or the backdrop around it. */
  element: HTMLElement;
  z: number;
}

/** A surface as it stands in the page. */
interface Found {
  surface: Surface;
  own: Box;
  panel: Box;
  radius: number;
  /** Null in the page and in the bar. */
  base: Base | null;
}
interface Panel extends Found {
  piece: Piece;
  shows: string | undefined;
  content: Content | null;
  /** Seconds until it is taken away, or null while it is in the page. */
  going: number | null;
  /** What was on it is already fading. */
  parted: boolean;
}

/** It stands by itself: when it changes, the whole page does. */
const isRoot = ({ surface: { spec } }: Pick<Found, 'surface'>) =>
  !spec.home && !spec.joined && !spec.from;

const hidden = (element: Element | null) =>
  !!element && getComputedStyle(element).visibility !== 'visible';

function baseOf(element: HTMLElement): Base {
  let base: Base = { element, z: 0 };
  for (let at: HTMLElement | null = element; at; at = at.parentElement) {
    const z = Number.parseInt(getComputedStyle(at).zIndex, 10);
    if (!Number.isNaN(z)) base = { element: at, z };
  }
  return base;
}

function find(surface: Surface): Found | null {
  const { element, spec } = surface;
  const own = element.getBoundingClientRect();
  if (own.width < 1 || own.height < 1 || hidden(element.parentElement)) return null;
  const panel = spec.panel ? spec.panel() : element;
  if (!panel) return null;
  const { borderTopLeftRadius, borderBottomRightRadius } = getComputedStyle(panel);
  // What hangs from a bar is square at the top.
  const radius = Math.max(...[borderTopLeftRadius, borderBottomRightRadius].map(Number.parseFloat));
  return {
    surface,
    own: toBox(own),
    panel: panel === element ? toBox(own) : restBox(panel),
    radius: radius || 0,
    base: Z[spec.layer] === undefined ? baseOf(element) : null,
  };
}

/** A panel being dragged wider follows the pointer, and nothing else. */
const beingDragged = () => !!document.querySelector('body.resizing, [data-resizing]');

class Layer {
  readonly panels = new Map<string, Panel>();
  private farewells: Farewell[] = [];
  private canvas: CanvasRenderingContext2D | null = null;
  private readonly soak = new Spring(0, 70, 16);
  private soaking = 0;
  private readonly scrims = new Scrims();
  /** Panels of the page that something in this layer is joined to: drawn here as well. Kept after
   *  that has closed, which still needs the place it goes back into. */
  private readonly lent = new Map<string, Found>();
  moving = false;

  constructor(
    private readonly name: SurfaceLayer,
    private readonly host: HTMLElement,
    private readonly scrolls: Scrolls,
    /** Holds the panels that views stand on. */
    private readonly under?: Layer,
  ) {}

  lend(hosts: ReadonlyMap<string, Found>) {
    for (const [id, found] of hosts) this.lent.set(id, found);
  }

  private hostOf(joined: string | undefined): Box | undefined {
    if (!joined) return undefined;
    return this.panels.get(joined)?.piece.box ?? this.lent.get(joined)?.panel;
  }

  /** Everything is where `next` has it, at once. */
  rest(next: ReadonlyMap<string, Found>) {
    this.release();
    this.panels.clear();
    for (const [id, found] of next) this.panels.set(id, this.panelOf(found, found.panel));
  }

  private panelOf(found: Found, start: Box, radius = found.radius): Panel {
    return {
      ...found,
      piece: new Piece(start, radius),
      shows: found.surface.spec.shows,
      content: null,
      going: null,
      parted: false,
    };
  }

  /** Begins to move if anything has changed. True if it is another page. */
  change(next: ReadonlyMap<string, Found>): boolean {
    const turned = [...next].some(([id, { surface }]) => {
      const { shows } = surface.spec;
      const known = this.panels.get(id);
      const root = isRoot({ surface });
      return root && known && (known.surface.element !== surface.element || known.shows !== shows);
    });
    const before = new Map([...this.panels].map(([id, { piece }]) => [id, piece.box]));
    const stays = (id: string) => this.panels.get(id)?.going === null;
    const come = [...next].filter(([id]) => !stays(id));
    const gone = [...this.panels].filter(([id, { going }]) => !next.has(id) && going === null);
    const other = [...next].filter(([id, found]) => {
      const known = this.panels.get(id);
      return (
        known?.going === null &&
        (known.surface.element !== found.surface.element ||
          known.shows !== found.surface.spec.shows ||
          !same(known.panel, found.panel))
      );
    });
    if (!turned && !come.length && !gone.length && !other.length) return false;

    if (this.name === 'dialog') this.dim(next);

    const pace = this.name === 'page' && turned ? TURN : 1;
    const hosts = new Set(
      [...this.panels.values(), ...next.values()].map(({ surface }) => surface.spec.joined),
    );
    for (const [id, panel] of gone) this.sendAway(id, panel, next, pace * GOES[this.name]);
    for (const [id, found] of next) {
      const { spec, element } = found.surface;
      let panel = this.panels.get(id);
      const isNew = !panel || panel.going !== null;
      const isOther = panel?.surface.element !== element || panel.shows !== spec.shows;
      // What floats alone does not take part in what another does, nor does a bar without a menu.
      const isAlone = found.base || (this.name === 'bar' && !hosts.has(id));
      const isKept = isAlone && !isNew && !isOther;
      if (panel && isKept && !panel.content && same(panel.panel, found.panel)) {
        Object.assign(panel, found);
        continue;
      }
      if (!panel) {
        const from = spec.from?.();
        const waits = () => (this.name === 'view' ? found.panel : this.waitingPlace(found, before));
        const start = from ? toBox(from) : waits();
        panel = this.panelOf(found, start, from ? 12 : found.radius);
      }
      if (panel.surface.element !== element && !isNew) this.part(panel);
      Object.assign(panel, found, { shows: spec.shows, going: null, parted: false });
      this.panels.set(id, panel);
      panel.piece.to(this.reach(found, next), found.radius, pace * COMES[this.name]);
      this.stopFarewell(element);
      panel.content ??= new Content(
        element,
        !spec.panel && this.name !== 'view',
        !isNew && !!(spec.rides || next.get(spec.joined ?? '')?.surface.spec.rides),
      );
      if (turned) panel.content.rides = false;
      const turn = spec.panel ? BESIDE : TURNED;
      if (isNew) panel.content.enter(turned ? turn : ENTRANCES[this.name]);
      // Part of an element that now shows something else is the same content at another place.
      else if (isOther && (turned || !spec.panel)) panel.content.enter(turned ? turn : REPLACED);
    }
    if (this.name === 'page' && (turned || come.length || gone.length)) {
      this.soak.target = SOAK;
      this.soaking = turned ? SOAK_TURN_S : SOAK_S;
    }
    this.moving = true;
    return turned;
  }

  /** Backdrops come and go with their dialogs; one that takes another's place does neither. */
  private dim(next: ReadonlyMap<string, Found>) {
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
  private reach({ surface, panel }: Found, all: ReadonlyMap<string, Found>): Box {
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

  private sendAway(id: string, panel: Panel, next: ReadonlyMap<string, Found>, pace: number) {
    this.part(panel);
    const { spec } = panel.surface;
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
      panel.going = this.lasts(spec);
      return;
    }
    const homes = new Map([...next].map(([key, { panel: box }]) => [key, box]));
    homes.delete(id);
    panel.piece.to(this.waitingPlace(panel, homes), panel.radius, pace);
    panel.going = this.lasts(spec);
  }

  private lasts({ joined }: SurfaceSpec): number {
    return (joined ? undefined : GONE_S[this.name]) ?? Number.POSITIVE_INFINITY;
  }

  /** What is on the panel fades where it is, while the panel goes on without it. */
  private part(panel: Panel) {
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
  private edgesOf({ surface: { spec }, piece }: Panel): Piece | undefined {
    if (this.under) return this.under.panels.get(spec.home ?? '')?.piece;
    return spec.panel ? undefined : piece;
  }

  /** The page removes the element next, and a copy can only be made while it is there. */
  leaving(surface: Surface) {
    const panel = this.panels.get(surface.spec.id);
    if (panel?.surface !== surface || panel.going !== null || panel.content?.entering) return;
    const { own, base } = panel;
    const farewell = Farewell.copy(
      surface.element,
      own,
      this.scrolls,
      base?.z,
      this.edgesOf(panel),
    );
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
    inSteps(seconds, (part) => {
      this.soak.step(part);
      for (const { piece } of this.panels.values()) piece.step(part);
    });
    if (this.soaking > 0) {
      this.soaking -= seconds;
      if (this.soaking <= 0) this.soak.target = 0;
    }
    this.farewells = this.farewells.filter((farewell) => farewell.step(seconds));
    this.scrims.step(seconds);
    let unrest = Math.abs(this.soak.velocity) + (this.soak.value > 0.3 ? 9 : 0);
    for (const [id, panel] of this.panels) {
      panel.content?.step(seconds);
      if (panel.going !== null) panel.going = this.isBack(panel) ? 0 : panel.going - seconds;
      if (panel.going !== null && panel.going <= 0) this.panels.delete(id);
      else unrest += panel.piece.unrest + (panel.content?.entering ? 9 : 0);
    }
    this.moving = unrest > STILL || this.farewells.length > 0 || this.scrims.moving;
  }

  /** Inside what it is joined to nothing of it shows, however long its springs still swing. */
  private isBack({ surface, panel, piece }: Panel): boolean {
    const host = this.hostOf(surface.spec.joined);
    if (!host) return false;
    const [left, top, right, bottom] = piece.box;
    // The edge it came out of is the one it has to be clear of.
    const up = panel[1] < host[1];
    return (
      left >= host[0] &&
      right <= host[2] &&
      top >= host[1] + (up ? 1 : 0) &&
      bottom <= host[3] - (up ? 0 : 1)
    );
  }

  paint(renderer: Renderer) {
    if (this.name !== 'view') this.drawPanels(renderer);
    for (const { content, own, piece, surface } of this.panels.values()) {
      const cover: Content | null = content;
      // Tabs ride on their group: the shape of the active one also goes from tab to tab.
      const under = this.panels.get(surface.spec.joined ?? '')?.piece ?? piece;
      cover?.paint(own, piece, under);
    }
  }

  /** What rides is back at its place, so that the page can be measured. */
  settle() {
    for (const panel of this.panels.values()) {
      const content: Content | null = panel.content;
      content?.settle();
    }
  }

  private drawPanels(renderer: Renderer) {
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
    const fields = [...new Set([...this.panels.values()].map((p) => p.surface.spec.field))];
    const soak = Math.max(0, this.soak.value);
    // The first of a field is the one the others melt into.
    const shapes: Shape[] = [];
    for (const [id, { surface, panel, radius }] of this.lent) {
      if (moving.some((one) => one.surface.spec.joined === id)) {
        surface.element.dataset.lent = '';
        shapes.push({ box: panel, radius, blend: soak, field: 0, lift: null });
      } else delete surface.element.dataset.lent;
    }
    // What is joined meets its own panel before any neighbour, or it would reach for that as well.
    const hosts = new Set(moving.map((one) => one.surface.spec.joined));
    const rank = ({ surface: { spec } }: Panel) => (hosts.has(spec.id) ? 0 : spec.joined ? 1 : 2);
    moving.sort((a, b) => rank(a) - rank(b) || Number(isRoot(b)) - Number(isRoot(a)));
    for (const one of moving) {
      const { spec } = one.surface;
      const piece: Piece = one.piece;
      shapes.push({
        box: piece.box,
        radius: piece.radius,
        blend: spec.joined ? (this.name === 'page' ? TAB_JOINED : JOINED) : soak,
        field: Math.max(0, fields.indexOf(spec.field)),
        lift: this.lift(one),
      });
    }
    shapes.sort((a, b) => a.field - b.field);
    renderer.draw(this.canvas, shapes, this.raise());
  }

  /** Right under the topmost panel it draws, and over that panel's own backdrop. */
  private place(canvas: HTMLCanvasElement, moving: readonly Panel[]) {
    let parent = this.host;
    let z = Z[this.name];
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

  private lift({ surface, panel, piece }: Panel): number | null {
    if (this.name === 'page') return null;
    if (this.name !== 'bar') return 1;
    const bar = this.hostOf(surface.spec.joined);
    if (!bar) return null;
    // It rises off the page as it comes out of the bar.
    const out = panel[1] < bar[1] ? bar[1] - piece.box[1] : piece.box[3] - bar[3];
    return Math.min(1, Math.max(0, out / RAISED_PX));
  }

  /** What hangs from a bar has the bar's colour at the top and a menu's at the bottom. */
  private raise(): Raise {
    if (this.name === 'page') return null;
    if (this.name !== 'bar') return [-2, -1];
    const panels = [...this.panels.values()];
    const hung =
      panels.find((one) => one.surface.spec.joined && one.going === null) ??
      panels.find((one) => one.surface.spec.joined);
    const bar = this.hostOf(hung?.surface.spec.joined) ?? panels.find(isRoot)?.panel;
    if (!bar) return null;
    if (hung && hung.panel[1] < bar[1]) return [bar[1] - 2, bar[1] - RAISED_PX];
    return [bar[3] + 2, bar[3] + RAISED_PX];
  }

  /** The page paints itself again. */
  release() {
    for (const [id, panel] of this.panels) {
      panel.content?.release();
      panel.content = null;
      panel.piece.settle();
      if (panel.going !== null) this.panels.delete(id);
    }
    for (const farewell of this.farewells) farewell.stop();
    this.farewells = [];
    this.scrims.stop();
    for (const { surface } of this.lent.values()) delete surface.element.dataset.lent;
    this.soak.set(0);
    this.soaking = 0;
    this.moving = false;
    if (!this.canvas) return;
    const { canvas } = this.canvas;
    canvas.remove();
    canvas.width = canvas.height = 0;
    this.canvas = null;
  }
}

/** Moves the surfaces from where they were to where the page puts them, whenever it does. */
export function startMotion(host: HTMLElement): () => void {
  const scrolls: Scrolls = new WeakMap();
  const layer = (name: SurfaceLayer, under?: Layer) => new Layer(name, host, scrolls, under);
  const page = layer('page');
  const layers = {
    page,
    bar: layer('bar'),
    dialog: layer('dialog'),
    toast: layer('toast'),
    menu: layer('menu'),
    view: layer('view', page),
  } satisfies Record<SurfaceLayer, Layer>;
  const all = Object.entries(layers) as [SurfaceLayer, Layer][];
  const travel = new Travel(scrolls);
  const surfaces = new Set<Surface>();
  let renderer: Renderer | null = null;
  let retry: 'unused' | 'waiting' | 'used' = 'unused';
  let frame = 0;
  let last = 0;
  /** What is known of the page is out of date, so there is nothing to move from. */
  let blind = true;
  let size = '';

  const windowSize = () => `${window.innerWidth} ${window.innerHeight} ${window.devicePixelRatio}`;
  const isMoving = () => travel.moving || all.some(([, one]) => one.moving);

  function finish() {
    cancelAnimationFrame(frame);
    frame = 0;
    for (const [, one] of all) one.release();
    travel.stop();
    renderer?.rest();
  }

  /** After layout and before paint, so what changed is never seen before it moves. */
  function look() {
    page.settle();
    const found = new Map<SurfaceLayer, Map<string, Found>>(all.map(([name]) => [name, new Map()]));
    for (const surface of surfaces) {
      const one = find(surface);
      if (one) found.get(surface.spec.layer)?.set(surface.spec.id, one);
    }
    const now = windowSize();
    const still =
      !renderer || blind || now !== size || document.hidden || !motionAllowed() || beingDragged();
    blind = false;
    size = now;
    if (still) finish();
    const bar = found.get('bar') as Map<string, Found>;
    const lent = new Map<string, Found>();
    for (const { surface } of bar.values()) {
      const { joined } = surface.spec;
      const host = joined && !bar.has(joined) && found.get('page')?.get(joined);
      if (joined && host) lent.set(joined, host);
    }
    layers.bar.lend(lent);
    for (const [name, one] of all) {
      const next = found.get(name) as Map<string, Found>;
      if (still || next.size > MAX_SHAPES) one.rest(next);
      else if (one.change(next) && name === 'page') {
        for (const element of one.left) travel.leaving(element);
        travel.turn();
      }
    }
    travel.forget();
    if (!renderer || !isMoving()) return;
    renderer.measure();
    draw();
    if (frame || !renderer) return;
    last = performance.now();
    frame = requestAnimationFrame(tick);
  }

  function draw() {
    if (!renderer) return;
    try {
      for (const [, one] of all) if (one.moving) one.paint(renderer);
    } catch (error) {
      off(error);
    }
  }

  function tick(now: number) {
    frame = 0;
    if (!motionAllowed()) return finish();
    const seconds = Math.min(MAX_STEP_S, Math.max(0, (now - last) / 1000));
    last = now;
    for (const [, one] of all) {
      if (!one.moving) continue;
      one.step(seconds);
      if (!one.moving) one.release();
    }
    travel.step(seconds);
    if (!isMoving()) return finish();
    draw();
    if (renderer) frame = requestAnimationFrame(tick);
  }

  function off(reason: unknown) {
    log.warn('motion', `panels do not move: ${reason instanceof Error ? reason.message : reason}`);
    const last = renderer;
    renderer = null;
    finish();
    last?.dispose();
  }

  function start() {
    try {
      const own = createRenderer(() => {
        if (own !== renderer) return;
        if (retry === 'unused') retry = 'waiting';
        off('context lost');
      });
      renderer = own;
    } catch (error) {
      off(error);
    }
  }

  function onVisibility() {
    if (document.hidden) return finish();
    // The page may have changed unseen.
    blind = true;
    if (retry === 'waiting') {
      retry = 'used';
      start();
    }
    look();
  }
  const onScroll = ({ target }: Event) => {
    if (target instanceof Element) scrolls.set(target, target.scrollTop);
  };

  const sizes = new ResizeObserver(look);
  /** An observer reports what it has just been given, once, after the next layout. */
  const ask = (element: HTMLElement) => {
    sizes.unobserve(element);
    sizes.observe(element);
  };
  start();
  const stopWatching = watchSurfaces({
    added(surface) {
      surfaces.add(surface);
      surface.element.dataset.surface = surface.spec.id;
      ask(surface.element);
    },
    removed(surface) {
      surfaces.delete(surface);
      const { id, layer, home } = surface.spec;
      if (layer === 'view' && ![...surfaces].some(({ spec }) => spec.id === home)) {
        // It leaves with its panel, and is on that panel's copy already.
        layers.view.forget(id);
      } else if (renderer && !document.hidden && motionAllowed()) {
        layers[layer].leaving(surface);
        if (layer === 'page') travel.leaving(surface.element);
      }
      sizes.unobserve(surface.element);
      delete surface.element.dataset.surface;
      ask(document.documentElement);
    },
    changed: (surface) => ask(surface.element),
  });
  document.addEventListener('visibilitychange', onVisibility);
  document.addEventListener('scroll', onScroll, { capture: true, passive: true });

  return () => {
    stopWatching();
    sizes.disconnect();
    document.removeEventListener('visibilitychange', onVisibility);
    document.removeEventListener('scroll', onScroll, { capture: true });
    const last = renderer;
    renderer = null;
    finish();
    last?.dispose();
    for (const { element } of surfaces) delete element.dataset.surface;
  };
}
