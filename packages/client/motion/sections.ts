import { Body, EDGES, type Edge } from './body';
import { inSteps } from './frames';
import { type Box, type Outline, Spring } from './piece';
import { facingEdge, planSections, type Section, samePlace, shareOut } from './section-plan';

// How sections become other sections. Two that merge lean to each other, touch in the middle of the
// gap, and the seam closes to both ends; one that splits is notched from both ends until its neck
// parts. The numbers are those of the "Seam" the owner chose (canvas "Conduit UI and Themes", ML02).

export interface Place extends Section {
  readonly radius: number;
}

/** Two that take part in one merge or split reach this far for each other. */
const REACH = 38;
const NONE = 0;
const GAP = 10.6;
/** Past this many, planning would take longer than a frame. */
const MOST = 14;
/** What lies between two that are pressed together is rounded by as much as they overlap. */
const SOFTEST = 80;
const OUTWARD = [-1, -1, 1, 1] as const;

const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
/** 1 in the middle of an edge, and 0 beyond `width` of it. */
const hump = (s: number, width: number) => Math.exp(-(((s - 0.5) / width) ** 2));
const fromMiddle = (s: number) => Math.abs(s - 0.5) * 2;
/** The end of a flat bar keeps its form; from this length on an edge bends all the way. */
const BENDS_PX = 260;
const bend = (box: Box, edge: Edge) => {
  const across = edge % 2 ? 0 : 1;
  return clamp((box[across + 2] - box[across]) / BENDS_PX, 0, 1);
};
/** The ends of an edge follow a moment after its middle. */
const trail = (s: number, bends: number) => 0.03 * bends * fromMiddle(s) ** 2;

/** How deep two boxes lie in each other. */
const depth = (a: Box, b: Box) => Math.min(a[2] - b[0], b[2] - a[0], a[3] - b[1], b[3] - a[1]);

export class Member implements Outline {
  id = '';
  /** Where the page has it, once everything is over. */
  target: Box;
  readonly kin = new Set<Member>();
  readonly reach = new Spring(NONE, 150, 24);
  /** How far it keeps from what it has nothing to do with. */
  readonly gap = new Spring(GAP, 260, 32);
  /** While others go into it: where its own part ends, and where it stood. */
  join: { part: Box; from: Box } | null = null;
  /** What it goes into, and where it stood. */
  host: { member: Member; from: Box } | null = null;
  /** Seconds until it reaches for nobody any more. */
  cools = 0;
  /** Edges along which it parts from another. */
  cut = new Set<Edge>();
  age = 0;

  constructor(
    public body: Body,
    target: Box,
  ) {
    this.target = target;
  }

  get box(): Box {
    return this.body.box;
  }
  get radius() {
    return this.body.radius;
  }
  /** Where it stands in the layout that is being left, however far it has got. */
  get cell(): Box {
    return this.join?.from ?? this.host?.from ?? this.target;
  }
  /** Where what stands on it is seen. Once the seam is closing, also on what has come in. */
  get window(): Box {
    const clear = this.short(this.body.clear);
    if (!this.join) return clear;
    const { part } = this.join;
    const t = clamp((this.age - CLOSES_S) / UNCOVERS_S, 0, 1);
    const edge = (e: Edge) =>
      Math.abs(part[e] - this.target[e]) > 0.5
        ? mix(clear[e], this.target[e], t * t * (3 - 2 * t))
        : clear[e];
    return [edge(0), edge(1), edge(2), edge(3)];
  }
  /** An edge that is not yet in its place has round corners, which what stands on it has not. */
  private short(clear: Box): Box {
    const at = (edge: Edge) => {
      const inside = (this.target[edge] - clear[edge]) * OUTWARD[edge];
      return clear[edge] - (OUTWARD[edge] * clamp(inside, 0, this.radius)) / 2;
    };
    return [at(0), at(1), at(2), at(3)];
  }
  get still() {
    // What is left of its reach then is less than the width of a line.
    const reaches = this.reach.target > 0 || this.reach.value > 0.5;
    return this.body.still && !reaches && this.gap.unrest < 0.5;
  }
  reachFor(distance: number, stiffness: number, damping: number) {
    this.reach.stiffness = stiffness;
    this.reach.damping = damping;
    this.reach.target = distance;
  }
}

/** When two that merge have touched, and how long what they hold together takes to show. */
export const CLOSES_S = 0.14;
const UNCOVERS_S = 0.26;

const link = (members: readonly Member[]) => {
  for (const one of members) for (const other of members) if (one !== other) one.kin.add(other);
};

export class Sections {
  private live = new Map<string, Member>();
  /** Those that go into another. */
  private guests: Member[] = [];
  private jobs: { wait: number; run: () => void }[] = [];

  get(id: string): Member | undefined {
    return this.live.get(id);
  }
  get members(): readonly Member[] {
    return [...this.live.values(), ...this.guests];
  }
  get moving(): boolean {
    return (
      this.guests.length > 0 ||
      this.jobs.length > 0 ||
      this.members.some((one) => !one.still || one.cools > 0)
    );
  }

  /** Nothing on its way is over this place. */
  isClear(box: Box): boolean {
    return !this.moving || this.members.every((one) => depth(one.box, box) <= 0);
  }

  /** Everything is there at once. */
  rest(next: readonly Place[]) {
    this.jobs = [];
    this.guests = [];
    this.live = new Map(
      next.map((place) => {
        const member = new Member(new Body(place.box, place.radius), place.box);
        member.id = place.id;
        return [place.id, member];
      }),
    );
    this.spread();
  }

  /** Ends the movement where it was going. */
  settle() {
    this.jobs = [];
    this.guests = [];
    for (const member of this.live.values()) {
      member.body.settle();
      this.finish(member);
      member.kin.clear();
      member.reach.set(NONE);
      member.gap.set(member.gap.target);
    }
  }

  /** True if there is anything to move. */
  turn(next: readonly Place[]): boolean {
    const old = this.members;
    const isSame =
      next.length === this.live.size &&
      next.every(({ id, box }) => {
        const known = this.live.get(id);
        return known && samePlace(known.target, box);
      });
    if (isSame) return false;
    if (!old.length || !next.length || old.length > MOST || next.length > MOST) {
      this.rest(next);
      return false;
    }
    this.jobs = [];
    // In the middle of a change the plan starts from the pieces there are, not from the page that was
    // meant: two that had not yet become one are still two.
    const cells = old.map((one) => one.cell);
    const before = old.map((one, i) => ({
      id: one.host ? '' : one.id,
      box: cells[i],
      now: one.box,
    }));
    const held = old.flatMap((one, i) =>
      old.slice(i + 1).flatMap((other) => (one.kin.has(other) ? [[one, other] as const] : [])),
    );
    for (const one of old) {
      one.kin.clear();
      one.cut.clear();
      one.join = one.host = null;
      one.cools = one.age = 0;
    }

    const steps = planSections(before, next);
    const chosen = new Map<number, Member>();
    for (const step of steps)
      if (step.kind !== 'merges' && step.kind !== 'splits') chosen.set(step.to, old[step.from]);
    for (const [i, mother] of old.entries()) {
      const children = steps.flatMap((s) => (s.kind === 'splits' && s.from === i ? [s.to] : []));
      if (children.length) this.split(mother, children, next, chosen);
    }
    const live = next.map((place, i) => {
      const member = chosen.get(i) ?? new Member(new Body(place.box, place.radius), place.box);
      member.id = place.id;
      member.target = place.box;
      return member;
    });
    this.guests = [];
    for (const [i, host] of live.entries()) {
      const coming = steps.flatMap((s) => (s.kind === 'merges' && s.to === i ? [s.from] : []));
      if (!coming.length) continue;
      const own = steps.find((s) => s.to === i && s.kind !== 'merges' && s.kind !== 'splits');
      const from = own ? cells[own.from] : host.target;
      const [part, ...parts] = shareOut(host.target, [from, ...coming.map((k) => cells[k])]);
      host.join = { part, from };
      for (const [k, index] of coming.entries()) {
        const guest = old[index];
        guest.host = { member: host, from: cells[index] };
        guest.target = parts[k];
        this.guests.push(guest);
      }
      // What the host itself gives away parts from all of it, also from what comes in meanwhile.
      const given = [...host.kin];
      link([host, ...given, ...coming.map((k) => old[k])]);
    }
    this.live = new Map(live.map((member) => [member.id, member]));
    this.spread();
    this.partOrPress(held, new Map(old.map((one, i) => [one, cells[i]])));
    for (const [i, member] of live.entries()) {
      const step = steps.find((s) => s.to === i && s.kind !== 'merges');
      this.send(member, next[i].radius, step?.kind === 'grows' && !member.join ? 0.05 : 0);
    }
    for (const guest of this.guests) this.sendIn(guest);
    return true;
  }

  /** The mother and her children together are, at first, exactly the mother. */
  private split(
    mother: Member,
    children: readonly number[],
    next: readonly Place[],
    chosen: Map<number, Member>,
  ) {
    const heir = [...chosen].find(([, member]) => member === mother)?.[0];
    const all = heir === undefined ? children : [heir, ...children];
    const whole = mother.body;
    const parts = shareOut(
      whole.box,
      all.map((i) => next[i].box),
    );
    const family = all.map((index, i) => {
      const body = Body.partOf(whole, parts[i]);
      const member = index === heir ? mother : new Member(body, next[index].box);
      member.body = body;
      for (const edge of EDGES)
        if (Math.abs(parts[i][edge] - whole.box[edge]) > 0.5) member.cut.add(edge);
      chosen.set(index, member);
      return member;
    });
    link(family);
    // From the start: two that only touch would show a line where they are still one.
    for (const member of family) member.reach.set(REACH);
  }

  /** What the last change had joined and this one does not, and the other way round. */
  private partOrPress(held: readonly (readonly [Member, Member])[], cells: Map<Member, Box>) {
    const now = this.members;
    for (const [one, other] of held) {
      if (one.kin.has(other) || !now.includes(one) || !now.includes(other)) continue;
      if (depth(one.box, other.box) < -GAP * 2) continue;
      // Half a merge undone is a split: the two part along the seam they had begun to close.
      const [a, b] = [cells.get(one) ?? one.box, cells.get(other) ?? other.box];
      one.cut.add(facingEdge(a, b));
      other.cut.add(facingEdge(b, a));
      link([one, other]);
    }
    const wasHeld = (a: Member, b: Member) =>
      held.some((pair) => pair.includes(a) && pair.includes(b));
    for (const one of now)
      for (const other of one.kin) {
        if (!cells.has(one) || !cells.has(other) || wasHeld(one, other)) continue;
        if (depth(one.box, other.box) < 2) continue;
        // They were pressed against each other: the crack between them closes before they melt.
        one.kin.delete(other);
        other.kin.delete(one);
        one.gap.target = other.gap.target = -3;
        this.later(0.13, () => {
          link([one, other]);
          this.spread();
        });
      }
  }

  private send(member: Member, radius: number, late: number) {
    const { body, target, join, cut } = member;
    if (join) {
      const held = EDGES.filter((edge) => Math.abs(join.part[edge] - target[edge]) > 0.5);
      this.close(member, join.part, held, radius);
    } else if (cut.size) this.open(member, [...cut], radius, late);
    else if (body.still && samePlace(body.box, target)) return;
    else
      body.to(target, radius, {
        out: [215, 23],
        in: [185, 22],
        wait: (edge, s) => late + trail(s, bend(target, edge)),
      });
    if (member.kin.size) {
      member.reachFor(REACH, 260, 30);
      member.cools = join ? 0.5 : 0.3;
    } else member.reachFor(NONE, 150, 24);
  }

  private sendIn(guest: Member) {
    const whole = guest.host?.member.target ?? guest.target;
    const held = EDGES.filter((edge) => Math.abs(guest.target[edge] - whole[edge]) > 0.5);
    this.close(guest, guest.target, held, guest.radius);
    guest.reachFor(REACH, 260, 30);
    guest.cools = 0.5;
  }

  /** The edges lean to each other, touch in the middle, and the touch runs to both ends. */
  private close({ body }: Member, end: Box, facing: readonly Edge[], radius: number) {
    const start = body.box;
    const lean = (edge: Edge, s: number) =>
      facing.includes(edge)
        ? start[edge] + OUTWARD[edge] * mix(-15 * bend(start, edge), 17, hump(s, 0.17))
        : end[edge];
    body.to(lean, radius, {
      out: [250, 24],
      in: [210, 24],
      wait: (edge, s) => (facing.includes(edge) ? 0 : 0.06 + trail(s, bend(end, edge))),
    });
    this.later(0.15, () =>
      body.to(end, radius, {
        only: facing,
        out: [330, 29],
        in: [210, 24],
        wait: (edge, s) => 0.13 * bend(end, edge) * fromMiddle(s) ** 1.2,
      }),
    );
  }

  /** Notches from both ends leave a neck; it gets thin, parts and springs back. */
  private open({ body, target }: Member, cut: readonly Edge[], radius: number, late: number) {
    const neck = (width: number, hold: number) => (edge: Edge, s: number) =>
      cut.includes(edge)
        ? target[edge] + OUTWARD[edge] * bend(target, edge) * mix(-17, hold, hump(s, width))
        : target[edge];
    body.to(neck(0.2, 16), radius, {
      out: [170, 20],
      in: [330, 30],
      wait: (edge, s) => (cut.includes(edge) ? 0 : late + trail(s, bend(target, edge))),
    });
    this.later(0.13, () =>
      body.to(neck(0.055, 9), radius, { only: cut, out: [260, 27], in: [260, 27] }),
    );
    this.later(0.27, () => body.to(target, radius, { only: cut, out: [150, 15], in: [240, 17] }));
  }

  private later(wait: number, run: () => void) {
    this.jobs.push({ wait, run });
  }

  step(seconds: number) {
    for (const job of this.jobs) job.wait -= seconds;
    const due = this.jobs.filter(({ wait }) => wait <= 0);
    this.jobs = this.jobs.filter(({ wait }) => wait > 0);
    for (const { run } of due) run();
    const { members } = this;
    inSteps(seconds, (part) => {
      for (const { body, reach, gap } of members) {
        body.step(part);
        reach.step(part);
        gap.step(part);
      }
    });
    for (const member of members) {
      member.age += seconds;
      if (member.cools <= 0) continue;
      member.cools -= seconds;
      if (member.cools <= 0) member.reachFor(NONE, 120, 22);
    }
    this.endMerges();
    for (const one of this.live.values())
      for (const other of one.kin)
        if (!one.join && !other.host && one.cools <= 0 && depth(one.box, other.box) < -1) {
          one.kin.delete(other);
          other.kin.delete(one);
        }
  }

  /** When nobody in a merge moves any more, two are one, and nothing on the screen changes. */
  private endMerges() {
    for (const host of this.live.values()) {
      if (!host.join) continue;
      const guests = this.guests.filter((guest) => guest.host?.member === host);
      if (![host, ...guests].every(({ body }) => body.calm)) continue;
      this.finish(host);
      for (const guest of guests) for (const other of guest.kin) other.kin.delete(guest);
      this.guests = this.guests.filter((guest) => !guests.includes(guest));
    }
  }

  private finish(host: Member) {
    if (!host.join) return;
    const { part } = host.join;
    for (const edge of EDGES)
      if (Math.abs(part[edge] - host.target[edge]) > 0.5) host.body.put(edge, host.target[edge]);
    host.join = null;
  }

  /** Each keeps the distance it has from its nearest neighbour at rest: the halves of a split none. */
  private spread() {
    const live = [...this.live.values()];
    for (const one of live) {
      const near = live.flatMap((other) =>
        other === one ? [] : [Math.max(0, -depth(one.target, other.target))],
      );
      one.gap.target = Math.min(GAP, ...near);
    }
    for (const guest of this.guests) guest.gap.target = GAP;
  }

  /** How round the line is along which a member is pressed against others. */
  softness(member: Member): number {
    const pressed = this.members.flatMap((other) =>
      other === member || member.kin.has(other) ? [] : [depth(member.box, other.box)],
    );
    return clamp(Math.max(0, ...pressed) * 2, 0, SOFTEST);
  }
}
