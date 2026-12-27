// The choreography of the app's start: what moves when and how far it is. No DOM, no WebGL.
// see docs/plans/2026-12-26-water-loading-and-app-start.plan.md, Group B
import { type Body, EDGES, type Edge, OUTWARD, type Pull } from '../motion/body';
import { water } from '../motion/drop';
import { inSteps } from '../motion/frames';
import { type Box, joinedTo } from '../motion/piece';
import type { Shape } from '../motion/shapes';

/** A panel, or what stands for one, where the page has it now. */
export interface Place {
  id: string;
  box: Box;
  radius: number;
  /** A tab: the panel it stands on. */
  on?: string;
}
export interface Mark {
  x: number;
  y: number;
  size: number;
}
export interface Pose extends Mark {
  stretch: number;
  angle: number;
  /** How liquid it still is. */
  amp: number;
  opacity: number;
}
/** How much of what stands on a panel is there: rows up to `full`, fading out until `edge`. */
export interface Surfacing {
  across: boolean;
  full: number;
  edge: number;
  /** Where rows don't matter, it all comes at once. */
  opacity: number | null;
  blur: number;
  rise: number;
  complete: boolean;
}

/** The drawing's clock, in which every constant here is, runs this much faster than real time. */
export const PACE = 1.45;
/** Stiffness 610 and damping ratio 0.9 in real time. */
const FOLLOW: Pull = [290, 2 * 0.9 * Math.sqrt(290)];
const CORNER: Pull = [FOLLOW[0] * 4, FOLLOW[1] * 2];
const SWUNG = 0.25;
const GLIDE = { from: 0.27, time: 0.65 };
const BAR_AT = 0.73;
/** From the bar's start to the last panel's, where all are there: the longest it may be. */
const LONGEST = 1.03;
const AFTER = 0.3;
const TAB_AFTER = 0.17;
const TAB_JOINED = 23.5;
/** Rows this close to the top come first together. */
const HEAD = 14;
const ROW_S = 0.32;
const ROWS_S = 0.46;

interface Role {
  /** After the panel before it. */
  gap: number;
  /** How long its goal is under way. */
  time: number;
  round: number;
  /** The edge that leads. */
  way: Edge;
  /** How far behind the middle of the front its ends are. */
  bow: number;
  /** How far the other edges lag, where that is not the bow's doing. */
  lag?: number;
  neck: number;
  /** When what stands on it begins to surface, and how much later per pixel. */
  text: number;
  row: number;
  /** A push on an edge of its own: when after its start, where along it, how hard, how wide. */
  push?: readonly (readonly [number, Edge, number, number, number])[];
}
const BAR: Role = {
  gap: 0,
  time: 0.74,
  round: 28,
  way: 2,
  bow: 0,
  neck: 0,
  text: 0.43,
  row: 0.00028,
  push: [[0.13, 3, 0.02, 150, 0.05]],
};
const FIRST: Role = {
  gap: 0.2,
  time: 0.63,
  round: 44,
  way: 3,
  bow: 0.02,
  neck: 34,
  text: 0.45,
  row: 0.00095,
  push: [
    [0.43, 3, 0.4, 70, 0.35],
    [0.69, 2, 0.55, -60, 0.3],
  ],
};
const MIDDLE: Role = {
  gap: 0.3,
  time: 0.73,
  round: 160,
  way: 2,
  bow: 0.05,
  neck: 54,
  text: 0.51,
  row: 0.0018,
  push: [
    [0.55, 3, 0.6, 60, 0.3],
    [0.75, 2, 0.5, -60, 0.3],
  ],
};
const LAST: Role = {
  gap: 0.35,
  time: 0.62,
  round: 190,
  way: 2,
  bow: 0.05,
  lag: 0.17,
  neck: 54,
  text: 0.37,
  row: 0.0011,
  push: [[0.46, 3, 0.5, 45, 0.35]],
};
const FOOT: Role = {
  gap: 0.18,
  time: 0.46,
  round: 16,
  way: 3,
  bow: 0.03,
  neck: 40,
  text: 0.32,
  row: 0,
};
const TAB: Role = {
  gap: 0,
  time: 0.44,
  round: 30,
  way: 1,
  bow: 0.02,
  neck: 40,
  text: 0.28,
  row: 0,
};

interface Part {
  role: Role;
  at: number;
  mother: string | null;
  body: Body | null;
  /** Where its goal left from. */
  from: Box;
  /** Where it ends up, as last seen. */
  to: Box;
  radius: number;
}

const unit = (value: number) => Math.min(1, Math.max(0, value));
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const smooth = (a: number, b: number, value: number) => {
  const t = unit((value - a) / (b - a));
  return t * t * (3 - 2 * t);
};
/** Every goal leaves from standstill and has the longer half of its way to slow down in. */
const ease = (value: number, lean = 0.76) => {
  const x = unit(value) ** lean;
  return x * x * x * (x * (6 * x - 15) + 10);
};

export class Entrance {
  private t = 0;
  private readonly parts = new Map<string, Part>();
  /** The panels beside each other, left to right. */
  private readonly columns: string[] = [];

  constructor(
    places: readonly Place[],
    private readonly start: Mark,
    private readonly home: Mark,
    private readonly width: number,
  ) {
    this.plan(places);
  }

  /**
   * Who comes when, out of whom. Panels that are not there are left out and the rest moves up.
   * What has set off keeps its plan; what comes into the page later takes its turn in the new one.
   */
  private plan(places: readonly Place[]): void {
    const columns = places
      .filter(({ id, on }) => !on && id !== 'app' && id !== 'bottom')
      .sort((a, b) => a.box[0] - b.box[0]);
    this.columns.splice(0, this.columns.length, ...columns.map(({ id }) => id));
    const bar = places.find(({ id }) => id === 'app');
    if (bar) this.put(bar, BAR, BAR_AT, null);
    const chain = columns.map((place, i) => {
      const role = i === 0 ? FIRST : i === columns.length - 1 && i > 1 ? LAST : MIDDLE;
      return { place, role, mother: i === 0 ? 'app' : columns[i - 1].id };
    });
    const foot = places.find(({ id }) => id === 'bottom');
    if (foot) chain.push({ place: foot, role: FOOT, mother: holding(columns, foot) ?? 'app' });
    const span = chain.reduce((sum, { role }) => sum + role.gap, 0);
    const pace = Math.min(1, LONGEST / span);
    let at = BAR_AT;
    for (const { place, role, mother } of chain) {
      at += role.gap * pace;
      this.put(place, role, at, mother);
    }
    for (const place of places) {
      const mother = place.on && this.parts.get(place.on);
      if (mother) this.put(place, TAB, mother.at + TAB_AFTER, place.on ?? null);
    }
  }

  private put(place: Place, role: Role, at: number, mother: string | null): void {
    const known = this.parts.get(place.id);
    if (known?.body) return;
    const { box, radius } = place;
    const planned = { role, at: Math.max(this.t, at), mother, body: null, from: box, to: box };
    this.parts.set(place.id, { ...planned, radius });
  }

  /** Seconds on the drawing's clock at which all is still. */
  private get end(): number {
    let end = 0;
    for (const { at, role } of this.parts.values()) end = Math.max(end, at + role.time);
    return end + AFTER;
  }

  get over(): boolean {
    return this.t >= this.end;
  }

  /** Real seconds on, with the panels where `places` has them. What it lacks has left the page. */
  step(seconds: number, places: ReadonlyMap<string, Place>): void {
    for (const [id, part] of this.parts) {
      const place = places.get(id);
      if (place) {
        part.to = place.box;
        part.radius = place.radius;
      } else part.body = null;
    }
    if ([...places.keys()].some((id) => !this.parts.has(id))) this.plan([...places.values()]);
    // Mothers before their children, so that each starts from where she is now.
    const order = [...this.parts].sort(([, a], [, b]) => a.at - b.at);
    inSteps(seconds * PACE, (part) => {
      this.t += part;
      for (const [id, one] of order) if (this.t >= one.at && places.has(id)) this.move(one, part);
    });
  }

  private move(part: Part, seconds: number): void {
    const { role, radius } = part;
    const target = this.target(part);
    let { body } = part;
    if (!body) {
      part.from = this.origin(part, target);
      body = water(part.from, role.round);
      body.loosen(FOLLOW);
      if (role === BAR) {
        const { vx, vy } = this.glide(this.t);
        for (const edge of EDGES) {
          const speed = edge % 2 ? vy : vx;
          // An edge that the logo's way takes to its place would be carried past it.
          if ((target[edge] - part.from[edge]) * speed < 0)
            body.kick(edge, 0.5, OUTWARD[edge] * speed, 1e9);
        }
      }
      part.body = body;
    }
    // The bar begins as a bead that the logo carries along under itself.
    if (role === BAR) part.from = this.origin(part, target);
    const corner = mix(role.round, radius, ease((this.t - part.at - role.time * 0.25) / role.time));
    body.to((edge, s) => this.goal(part, target, edge, s), corner, {
      out: FOLLOW,
      in: FOLLOW,
      corner: CORNER,
    });
    for (const [after, edge, along, push, width] of role.push ?? []) {
      const since = this.t - part.at - after;
      if (since <= 0 || since >= 0.24) continue;
      const share = (Math.sin((since / 0.24) * Math.PI) ** 2 / 0.12) * seconds;
      body.kick(edge, along, push * share, width);
    }
    body.step(seconds);
  }

  private target({ role, mother, to }: Part): Box {
    const on = role === TAB && mother ? this.parts.get(mother) : null;
    return on ? joinedTo(on.to, to) : to;
  }

  private origin({ role, mother }: Part, to: Box): Box {
    if (role === BAR) {
      const { x, y, vx, vy } = this.glide(this.t);
      const lag = FOLLOW[1] / FOLLOW[0];
      const [cx, cy] = [x + vx * lag, y + vy * lag];
      // The logo's way runs on past where it lands, and the bead must not leave the bar's place.
      const left = Math.max(cx - 3, to[0]);
      const top = Math.max(cy - 3, to[1]);
      return [left, top, Math.max(cx + 3, left + 6), Math.max(cy + 3, top + 6)];
    }
    const from = mother ? this.parts.get(mother) : undefined;
    const [left, top, right, bottom] = from?.body?.box ?? from?.to ?? to;
    if (role === TAB) return [left + 30, top + 16, Math.min(right, left + 170), top + 70];
    if (role === FOOT) return [left + 90, bottom - 52, right - 90, bottom - 20];
    if (role === FIRST) {
      // The bar is still in flight, so it is under the bar's place and not under the bar.
      const low = from?.to[3] ?? bottom;
      return [to[0] + 18, low - 43, to[2] - 22, low - 13];
    }
    if (role === LAST) return [Math.max(left + 20, right - 260), top + 46, right - 50, bottom - 46];
    return [left + 20, top + 56, right - 50, bottom - 24];
  }

  /** The way of one point of an edge: its goal is eased, and the spring only has to follow. */
  private goal({ role, at, from }: Part, to: Box, edge: Edge, s: number): number {
    const { way, bow, time, lag } = role;
    const leads = edge === way;
    const trails = edge === (way + 2) % 4;
    const late =
      !leads && !trails && lag
        ? lag
        : leads
          ? bow * 4 * (s - 0.5) ** 2
          : trails
            ? 0.06
            : bow * 0.8 * (way > 1 ? s : 1 - s);
    // A body finds its height before its length, so its front is broad from the start.
    const wide = to[2] > this.width - 40;
    const short = leads || (trails && way === 2 && !wide) ? 1 : wide ? 0.44 : lag ? 0.82 : 0.72;
    return mix(from[edge], to[edge], ease((this.t - at - late) / (time * short)));
  }

  shapes(): (Shape & { id: string })[] {
    const shown = [...this.parts].filter(([, part]) => part.body);
    const place = new Map(shown.map(([id], i) => [id, i]));
    const tabbed = new Set(
      shown.flatMap(([, p]) => (p.role === TAB && p.mother ? [p.mother] : [])),
    );
    const necks = shown.map(([id, part]) => {
      const { role, at, mother } = part;
      if (role === TAB) return TAB_JOINED;
      // Two that carry tabs would hold on to each other by the reach their tabs need.
      if (!mother || (tabbed.has(id) && tabbed.has(mother))) return 0;
      const gone = smooth(0, 1, unit((this.t - at - role.time * 0.66) / (role.time * 0.62)) * 1.45);
      return role.neck * smooth(at + 0.02, at + 0.26, this.t) * (1 - gone);
    });
    const kin = shown.map(([, { mother }], i) => {
      const at = mother === null ? undefined : place.get(mother);
      return at !== undefined && necks[i] > 0.5 ? [at] : [];
    });
    const reach = necks.map((neck, i) => (kin[i].length ? neck : 0));
    kin.forEach(([mother], i) => {
      if (mother !== undefined) reach[mother] = Math.max(reach[mother], necks[i]);
    });
    const end = this.end;
    return shown.map(([id, part], i) => {
      const body = part.body as Body;
      const { at, role } = part;
      return {
        id,
        box: body.box,
        strings: body.at,
        radius: body.radius,
        reach: reach[i],
        kin: kin[i],
        gap: null,
        soft: 0,
        lift: null,
        tone: 'panel',
        wet: 1 - smooth(at + role.time * 0.5, Math.min(end - 0.03, at + role.time + 0.34), this.t),
      };
    });
  }

  /** `length` is how far the rows run: down a panel, or along the bar. What has no panel of its own
      comes with the panel next to the first. */
  surfacing(id: string, length: number): Surfacing {
    const part = this.parts.get(id) ?? this.parts.get(this.columns[1] ?? this.columns[0] ?? 'app');
    const role = part?.role ?? MIDDLE;
    const since = this.t - (part?.at ?? BAR_AT) - role.text;
    const end = this.end;
    const all = smooth(end - 0.3, end - 0.03, this.t);
    const coming = unit(since / 0.55);
    const rows = (after: number) => {
      const reached =
        after <= 0 ? 0 : after >= ROWS_S || !role.row ? length : after / role.row + HEAD;
      return Math.max(Math.min(length, reached), all * length);
    };
    const opacity = role.row ? null : Math.max(unit(since / ROW_S), all);
    const full = rows(since - ROW_S);
    return {
      across: role === BAR,
      full,
      edge: rows(since),
      opacity,
      blur: 5.5 * (1 - coming) ** 1.4,
      rise: 5 * (1 - coming) ** 2,
      complete: (opacity === null ? full >= length : opacity >= 1) && (coming >= 1 || all >= 1),
    };
  }

  /** Where the logo is on its one arc, and how fast. */
  private glide(t: number) {
    const { start, home } = this;
    // The bend of the arc, as a part of the way from where it lands.
    const cx = mix(home.x, start.x, 0.61);
    const cy = mix(home.y, start.y, 0.2);
    const at = (time: number) => {
      const u = ease((time - GLIDE.from) / GLIDE.time, 0.82);
      const v = 1 - u;
      return [
        v * v * start.x + 2 * v * u * cx + u * u * home.x,
        v * v * start.y + 2 * v * u * cy + u * u * home.y,
        u,
      ];
    };
    const [x, y, u] = at(t);
    const [x1, y1] = at(t + 0.004);
    const [x0, y0] = at(t - 0.004);
    return { x, y, u, vx: (x1 - x0) / 0.008, vy: (y1 - y0) / 0.008 };
  }

  logo(): Pose {
    const { x, y, u, vx, vy } = this.glide(this.t);
    // It gathers before it goes.
    const gather = Math.sin(unit((this.t - SWUNG * 0.85) / 0.3) * Math.PI) ** 2;
    const speed = Math.hypot(vx, vy);
    return {
      x: x + 5 * gather,
      y: y + 4 * gather,
      size: mix(this.start.size, this.home.size, u ** 0.92) * (1 - 0.045 * gather),
      stretch: 1 + 0.27 * unit(speed / 2300),
      angle: speed > 1 ? Math.atan2(vy, vx) : -2.6,
      amp: 1 - smooth(0, SWUNG, this.t),
      opacity: 1 - smooth(1.14, 1.36, this.t),
    };
  }
}

/** The panel over the bottom bar, which that comes out of. */
function holding(columns: readonly Place[], foot: Place): string | undefined {
  const middle = (foot.box[0] + foot.box[2]) / 2;
  return columns.find(({ box }) => box[0] <= middle && box[2] >= middle)?.id;
}
