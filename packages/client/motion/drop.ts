import { Body, type Pull, type Skin } from './body';
import { type Box, type Outline, Spring } from './piece';

// One shape that goes from place to place as a drop. The numbers are those of the approved mock
// (.autoloop/round/liquid-components.md).

const WATER: Skin = { tension: 900, drag: 44 };
export const water = (box: Box, radius: number) => new Body(box, radius, WATER);
const PLAIN: Pull = [205, 22];
/** Of its width and height, once this much is out there is something to stand on. */
const ENOUGH = 0.6;

/** As far as a drop flies in the mock. */
const STRETCHES = 200;

export type { Pull };
export const clamp = (value: number, low: number, high: number) =>
  Math.min(Math.max(low, high), Math.max(low, value));
export const orb = (x: number, y: number, r: number): Box => [x - r, y - r, x + r, y + r];
export const middle = ([left, top, right, bottom]: Box): [x: number, y: number] => [
  (left + right) / 2,
  (top + bottom) / 2,
];

export interface Flow {
  radius: number;
  corner: Pull;
  /** The edge that goes first, and where along it, from 0 to 1. */
  lead: 0 | 1 | 2 | 3;
  at?: number;
  pace?: number;
}

/** Into a new shape: one edge leads from where it was touched and the others follow. */
export function flow(body: Body, box: Box, { radius, corner, lead, at = 0.5, pace = 1 }: Flow) {
  const from = body.box;
  // Drawn back, its ends let go first and the place that was touched last, so it stays round.
  const isBack = lead > 1 ? box[lead] < from[lead] : box[lead] > from[lead];
  const far = Math.max(at, 1 - at) ** 2;
  body.to(box, radius, {
    corner,
    out: [205 * pace, 22 * Math.sqrt(pace)],
    in: [170 * pace, 21 * Math.sqrt(pace)],
    wait: (edge, s) => {
      const off = (s - at) ** 2;
      if (edge === lead) return 0.02 + 0.18 * (isBack ? (far - off) * 0.6 : off);
      if (edge % 2 === lead % 2) return 0;
      const late = isBack ? 0.07 : Math.abs(box[edge] - from[edge]) > 60 ? 0.055 : 0;
      return late + 0.03 * (lead > 1 ? s : 1 - s);
    },
  });
}

/** On its way the side in front is quicker, so it is long while it is fast. */
export function fly(body: Body, box: Box, radius: number, corner: Pull, pace = 1) {
  const root = Math.sqrt(pace);
  const [[x, y], [toX, toY]] = [middle(body.box), middle(box)];
  // Across a whole window it would grow into a panel, so there its two sides are more alike.
  const lag = Math.min(1, STRETCHES / Math.max(1, Math.hypot(toX - x, toY - y)));
  body.to(box, radius, {
    corner,
    out: [250 * pace, 25 * root],
    in: [(250 - 120 * lag) * pace, (25 - 6 * lag) * root],
  });
}

export abstract class Drop implements Outline {
  readonly body: Body;
  /** How far it is off the page, from 0 to 1. */
  readonly shade = new Spring(0, 160, 25);
  target: Box;
  protected age = 0;
  private plan: { at: number; go(): void }[] = [];

  constructor(
    box: Box,
    round: number,
    /** The place it is made for, and how round that is. */
    panel: Box,
    protected rest: number,
  ) {
    this.body = water(box, round);
    this.target = panel;
  }

  /** Forgets what it was about to do, and starts to count anew. */
  protected begin(...plan: { at: number; go(): void }[]) {
    this.age = 0;
    this.plan = plan;
  }
  /** It has gone back, and nothing is left to see. */
  abstract get isOver(): boolean;

  /** Its place has changed while it is there. */
  to(box: Box, radius: number, _pace?: number) {
    this.target = box;
    this.rest = radius;
    // What it is still about to do ends there as well.
    if (!this.plan.length) this.body.to(box, radius, { out: PLAIN, in: PLAIN });
  }

  step(seconds: number) {
    this.age += seconds;
    while (this.plan.length && this.plan[0].at <= this.age) this.plan.shift()?.go();
    this.body.step(seconds);
    this.shade.step(seconds);
  }
  settle() {
    for (const { go } of this.plan.splice(0)) go();
    this.body.settle();
    this.shade.set(this.shade.target);
  }

  get isWide(): boolean {
    if (this.plan.length) return false;
    const [left, top, right, bottom] = this.body.box;
    const [a, b, c, d] = this.target;
    return right - left > ENOUGH * (c - a) && bottom - top > ENOUGH * (d - b);
  }
  get unrest(): number {
    const isMoving = this.plan.length > 0 || !this.body.calm;
    return isMoving || Math.abs(this.shade.target - this.shade.value) > 0.01 ? 9 : 0;
  }
  get radius() {
    return Math.max(0, this.body.radius);
  }
  get strings() {
    return this.body.at;
  }
  get box(): Box {
    return this.body.box;
  }
  get window(): Box {
    return this.body.within(this.rest);
  }
}
