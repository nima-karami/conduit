import { Body, type Edge, OUTWARD, type Pull, type Skin } from './body';
import { filletOf, overlapOf } from './joint';
import { type Box, type Outline, Spring } from './piece';

// A dropdown in motion. It is water: it runs out of the control it belongs to, the pressed place
// ahead, and is drawn back into it, that place last. The numbers are those of the approved mock.

const WATER: Skin = { tension: 900, drag: 46 };
const FIELD: Skin = { tension: 900, drag: 40 };
const OUT: Pull = [205, 22];
const BACK: Pull = [330, 33];
const AT_POINT: Pull = [215, 24.5];
/** The field swings about its place, and more freely once the list is back in it. */
const SWING: Pull = [260, 17];
const RIPPLE: Pull = [260, 15];
/** How far the two reach for each other while one runs out of the other. */
const SWELL = 24;
/** By now the list is out, and the swelling goes. */
const SWOLLEN_S = 0.26;
/** Half of the place it begins at. */
const MOUTH = 34;
const DROP = 6;
const RIPPLED_S = 0.5;
/** A control as wide as this swells as far as a field does; a small one has less room for it. */
const WIDE = 200;

/** What it comes out of. */
export type Source =
  /** The two are one shape for as long as it is open. */
  | { kind: 'joined'; toward: Edge; host: Box; radius: number }
  /** The side of the row that opened it. */
  | { kind: 'side'; toward: Edge; row: Box }
  | { kind: 'point'; x: number; y: number };

const clamp = (value: number, low: number, high: number) =>
  Math.min(Math.max(low, high), Math.max(low, value));
const bell = (x: number) => Math.exp(-x * x);
const across = (edge: Edge) => (edge % 2 ? 0 : 1);
const opposite = (edge: Edge) => ((edge + 2) % 4) as Edge;
const boxOf = (place: (edge: Edge) => number): Box => [place(0), place(1), place(2), place(3)];

/** Both sides of the list run on from the sides of its control. */
const isStraight = (host: Box, panel: Box) =>
  Math.abs(host[0] - panel[0]) < 1 && Math.abs(host[2] - panel[2]) < 1;

/**
 * The two shapes at rest. A list as wide as its field reaches up into it, so that the round corners
 * between them are covered; a narrower control reaches down into its menu for the same reason.
 */
export function restOf(
  panel: Box,
  radius: number,
  source: Source,
): { list: Box; neck: Box | null } {
  if (source.kind !== 'joined') return { list: panel, neck: null };
  const { host, toward } = source;
  const back = opposite(toward);
  const out = OUTWARD[toward];
  const seam = host[toward];
  if (isStraight(host, panel)) {
    const into = overlapOf(Math.abs(seam - host[back]), radius, source.radius);
    return { list: boxOf((edge) => (edge === back ? seam - out * into : panel[edge])), neck: host };
  }
  const into = source.radius + radius + 1;
  return { list: panel, neck: boxOf((edge) => (edge === toward ? seam + out * into : host[edge])) };
}

export class Pour implements Outline {
  readonly list: Body;
  readonly neck: Body | null;
  /** How strong its shadow is. */
  readonly shade = new Spring(0, 160, 25);
  readonly reach = new Spring(0, 150, 24);
  target: Box;
  private restReach = 0;
  private age = 0;
  private isOpen = false;
  /** Seconds since it was back. */
  private landed: number | null = null;
  /** Where along its control it was pressed, in the window. */
  private at: number;

  constructor(
    panel: Box,
    private readonly radius: number,
    public source: Source,
    pressed?: number,
  ) {
    this.target = panel;
    this.at = this.placeOf(pressed);
    this.list = new Body(this.mouth(), source.kind === 'joined' ? 8 : radius, WATER);
    this.neck = source.kind === 'joined' ? new Body(source.host, source.radius, FIELD) : null;
  }

  static standing(panel: Box, radius: number, source: Source): Pour {
    const pour = new Pour(panel, radius, source);
    pour.open(panel, radius);
    pour.settle();
    return pour;
  }

  /** Where it was pressed, or else near the end, where a field has its chevron. */
  private placeOf(pressed?: number): number {
    if (this.source.kind !== 'joined') return 0;
    const { host, toward } = this.source;
    const a = across(toward);
    const margin = Math.min(40, (host[a + 2] - host[a]) / 2);
    return clamp(pressed ?? host[a + 2] - 22, host[a] + margin, host[a + 2] - margin);
  }

  /** What it begins with, all of it still inside what it comes out of. */
  private mouth(): Box {
    const { source } = this;
    if (source.kind === 'point') {
      const { x, y } = source;
      return [x - DROP, y - DROP, x + DROP, y + DROP];
    }
    const { toward } = source;
    const back = opposite(toward);
    const out = OUTWARD[toward];
    if (source.kind === 'side') {
      const { row } = source;
      return boxOf((edge) => {
        if (edge === toward) return row[toward] - out;
        return edge === back ? row[toward] - out * 14 : row[edge];
      });
    }
    const { host } = source;
    const a = across(toward);
    const half = Math.min(MOUTH, (host[a + 2] - host[a]) / 2 - 2);
    const depth = Math.abs(host[toward] - host[back]);
    return boxOf((edge) => {
      if (edge === toward) return host[toward] - out * 5;
      if (edge === back) return host[toward] - out * Math.min(22, depth - 4);
      return this.at + OUTWARD[edge] * half;
    });
  }

  open(panel: Box, radius: number) {
    const { source, list, neck } = this;
    const isResized = this.isOpen;
    this.isOpen = true;
    this.landed = null;
    this.target = panel;
    const rest = restOf(panel, radius, source);
    if (isResized) {
      list.to(rest.list, radius, { out: BACK, in: BACK });
      if (rest.neck) neck?.to(rest.neck, neck.radius, { out: BACK, in: BACK });
      return;
    }
    this.age = 0;
    this.shade.target = 1;
    if (source.kind === 'point') return this.spread(panel, radius, source);
    const { toward } = source;
    const a = across(toward);
    const from = source.kind === 'joined' ? this.at : (source.row[a] + source.row[a + 2]) / 2;
    const lead = (from - panel[a]) / Math.max(1, panel[a + 2] - panel[a]);
    const isField = source.kind === 'joined' && isStraight(source.host, panel);
    list.to(rest.list, radius, {
      out: OUT,
      in: OUT,
      wait: (edge, s) => {
        if (edge === opposite(toward)) return 0;
        // The edges of what is wider than its control are in the open from the start, and one that
        // set off long before its neighbour would run ahead as a blade.
        const far = OUTWARD[toward] > 0 ? s : 1 - s;
        if (!isField)
          return edge === toward ? 0.028 + 0.045 * (1 - bell((s - lead) / 0.6)) : 0.05 * far;
        return edge === toward ? 0.03 + 0.2 * (s - lead) ** 2 : 0.02 + 0.07 * far;
      },
    });
    if (source.kind !== 'joined' || !this.neck || !rest.neck) return;
    const { host } = source;
    const depth = Math.abs(host[toward] - host[opposite(toward)]);
    this.restReach = isStraight(host, panel) ? 0 : filletOf(depth, source.radius);
    this.reach.target = SWELL;
    this.neck.to(rest.neck, source.radius, { out: OUT, in: OUT });
    this.neck.loosen(SWING);
    const width = host[a + 2] - host[a];
    const pressed = (this.at - host[a]) / width;
    const push = Math.min(1, width / WIDE);
    this.neck.kick(toward, pressed, 300 * push, 0.13);
    this.neck.kick(opposite(toward), pressed, -60 * push, 0.2);
  }

  /** Round at first and square at last; what is near the point sets off before what is far. */
  private spread(panel: Box, radius: number, { x, y }: { x: number; y: number }) {
    const [left, top, right, bottom] = panel;
    const [width, height] = [right - left, bottom - top];
    const far = Math.max(1, Math.hypot(width, height));
    this.list.round(Math.max(width, height) / 2);
    this.list.to(panel, radius, {
      out: AT_POINT,
      in: AT_POINT,
      wait: (edge, s) => {
        const px = edge % 2 ? left + width * s : panel[edge];
        const py = edge % 2 ? panel[edge] : top + height * s;
        return (0.05 * Math.hypot(px - x, py - y)) / far;
      },
    });
  }

  /** Its control stands somewhere else now, and all of it goes there at once. */
  follow(source: Source) {
    const before = this.source;
    this.source = source;
    if (source.kind !== 'joined' || before.kind !== 'joined') return;
    const [x, y] = [source.host[0] - before.host[0], source.host[1] - before.host[1]];
    if (!x && !y) return;
    this.list.shift(x, y);
    this.neck?.shift(x, y);
    this.at += across(source.toward) ? y : x;
    const [left, top, right, bottom] = this.target;
    this.target = [left + x, top + y, right + x, bottom + y];
  }

  /** `pressed` is where a row was chosen, if one was. */
  close(source: Source, pressed?: number) {
    this.source = source;
    if (pressed !== undefined) this.at = this.placeOf(pressed);
    this.isOpen = false;
    this.age = 0;
    this.shade.target = 0;
    const pull = { out: BACK, in: BACK };
    if (source.kind !== 'joined') {
      this.list.to(this.mouth(), source.kind === 'point' ? DROP : this.radius, pull);
      return;
    }
    const { host, toward } = source;
    const a = across(toward);
    const out = OUTWARD[toward];
    const depth = Math.abs(host[toward] - host[opposite(toward)]);
    const [start, end] = [this.target[a], this.target[a + 2]];
    const last = (this.at - start) / Math.max(1, end - start);
    const inset = Math.min(5, (host[a + 2] - host[a]) / 5);
    const place = (edge: Edge) => {
      if (edge === toward) return host[toward] - out * Math.min(7, depth / 3);
      if (edge === opposite(toward)) return host[toward] - out * Math.min(26, depth - 3);
      return host[edge] - OUTWARD[edge] * inset;
    };
    this.list.to(boxOf(place), 9, {
      ...pull,
      wait: (edge, s) => (edge === toward ? 0.05 * bell((s - last) / 0.34) : 0),
    });
    this.neck?.to(host, source.radius, pull);
    this.reach.target = SWELL / 2;
  }

  step(seconds: number) {
    this.age += seconds;
    if (this.landed !== null) this.landed += seconds;
    for (const part of [this.list, this.neck, this.reach, this.shade]) part?.step(seconds);
    if (this.isOpen && this.age > SWOLLEN_S) this.reach.target = this.restReach;
    if (!this.isOpen && this.landed === null && this.isBack) this.land();
  }

  private get isBack(): boolean {
    const { source, list } = this;
    const [left, top, right, bottom] = list.box;
    if (source.kind === 'point') return Math.max(right - left, bottom - top) < 4 * DROP;
    const { toward } = source;
    const edge = source.kind === 'joined' ? source.host[toward] : source.row[toward];
    return (list.box[toward] - edge) * OUTWARD[toward] < 10;
  }

  /** The control takes it with a ripple. */
  private land() {
    this.landed = 0;
    this.reach.target = 0;
    const { source } = this;
    if (source.kind !== 'joined' || !this.neck) return;
    const { host, toward } = source;
    const a = across(toward);
    const width = host[a + 2] - host[a];
    this.neck.loosen(RIPPLE);
    this.neck.kick(toward, (this.at - host[a]) / width, 170 * Math.min(1, width / WIDE), 0.12);
  }

  /** It has been taken back, and nothing is left of it but its control. */
  get isOver(): boolean {
    if (this.landed === null) return false;
    return !this.neck || (this.neck.calm && this.list.calm) || this.landed > RIPPLED_S;
  }
  get isMoving(): boolean {
    if (!this.list.calm || Math.abs(this.shade.target - this.shade.value) > 0.01) return true;
    if (!this.neck) return false;
    const isSwollen = this.isOpen && this.age <= SWOLLEN_S;
    const away = Math.abs(this.reach.target - this.reach.value);
    return !this.neck.calm || isSwollen || away > 0.2;
  }

  settle() {
    this.age = Number.POSITIVE_INFINITY;
    this.list.settle();
    this.neck?.settle();
    this.reach.set(this.isOpen ? this.restReach : 0);
    this.shade.set(this.shade.target);
  }

  get box(): Box {
    return this.list.box;
  }
  /** The corners are rounder while it grows from a point, and cut into what stands on it. */
  get window(): Box {
    const [left, top, right, bottom] = this.list.clear;
    const round = Math.min(this.list.radius, (right - left) / 2, (bottom - top) / 2);
    const cut = 0.3 * Math.max(0, round - this.radius);
    return [left + cut, top + cut, right - cut, bottom - cut];
  }
}
