import { Body, OUTWARD, type Pull, type Skin } from './body';
import { clamp, Drop, flow, fly, middle, orb } from './drop';
import { type Box, Spring } from './piece';

// A dialog in motion: a drop that leaves the control that was pressed, opens, and goes back into it.

const FIELD: Skin = { tension: 900, drag: 44 };
const SWING: Pull = [230, 15];
const REACH = 34;
const OPENS_S = 0.2;
const TURNS_S = 0.17;
const RIPPLED_S = 0.5;
/** The control's own swing is over, and it can look as it does at rest. */
const NECK_S = 0.7;
/** A control as wide as this is pushed as far as in the mock; a small one has less room for it. */
const WIDE = 130;

export interface Start {
  box: Box;
  radius: number;
  /** The two are one surface, and part only once the drop is out. */
  joined: boolean;
}

const opposite = (edge: number) => ((edge + 2) % 4) as 0 | 1 | 2 | 3;

/** The side of `panel` that a drop from `start` comes to, and where along that side. */
function approach(panel: Box, start: Box): { near: 0 | 1 | 2 | 3; at: number; gap: Box } | null {
  const [x, y] = middle(start);
  const away = [panel[0] - x, panel[1] - y, x - panel[2], y - panel[3]];
  const near = away.indexOf(Math.max(...away)) as 0 | 1 | 2 | 3;
  if (away[near] <= 0) return null;
  const a = near % 2 ? 0 : 1;
  const at = clamp(((a ? y : x) - panel[a]) / (panel[a + 2] - panel[a]), 0.06, 0.94);
  const along = panel[a] + at * (panel[a + 2] - panel[a]);
  const out = panel[near] + OUTWARD[near] * Math.min(12, away[near]);
  return { near, at, gap: a ? [out, along, out, along] : [along, out, along, out] };
}

export class Pop extends Drop {
  readonly reach = new Spring(0, 150, 24);
  /** The control's own shape, while the two are one surface. */
  neck: Body | null = null;
  private isOpen = false;
  private landed: number | null = null;
  private facing: 0 | 1 | 2 | 3 = 1;
  private push = 1;

  constructor(
    panel: Box,
    radius: number,
    private start: Start | null,
  ) {
    super(start ? Pop.mouth(start.box) : orb(...middle(panel), 20), 13, panel, radius);
  }

  static standing(panel: Box, radius: number): Pop {
    const pop = new Pop(panel, radius, null);
    pop.open(panel, radius);
    pop.settle();
    return pop;
  }

  /** Still inside the control. */
  private static mouth(box: Box): Box {
    const [x, y] = middle(box);
    const w = Math.max(2, Math.min(20, (box[2] - box[0]) / 2 - 4));
    const h = Math.max(2, Math.min(13, (box[3] - box[1]) / 2 - 3));
    return [x - w, y - h, x + w, y + h];
  }

  open(panel: Box, radius: number) {
    if (this.isOpen) return this.to(panel, radius);
    this.isOpen = true;
    this.landed = null;
    this.to(panel, radius);
    this.shade.target = 1;
    const { start, body } = this;
    const way = start && approach(panel, start.box);
    const opens = (lead: 0 | 1 | 2 | 3, at: number) =>
      flow(body, this.target, { radius: this.rest, corner: [90, 17], lead, at, pace: 0.95 });
    if (!way) {
      this.begin();
      return opens(3, 0.5);
    }
    this.grip(opposite(way.near), 260);
    const [x, y] = middle(way.gap);
    fly(body, orb(x, y, 24), 24, [200, 26], 1.1);
    this.begin({
      at: OPENS_S,
      go: () => {
        this.neck?.kick(this.facing, 0.5, -230 * this.push, 0.2);
        this.reach.target = 0;
        opens(opposite(way.near), way.at);
      },
    });
  }

  /** The control is one surface with the drop, and swells towards where that goes. */
  private grip(facing: 0 | 1 | 2 | 3, push: number) {
    const { start } = this;
    this.facing = facing;
    if (!start?.joined) {
      this.neck = null;
      return;
    }
    const a = facing % 2 ? 0 : 1;
    this.push = Math.min(1, (start.box[a + 2] - start.box[a]) / WIDE);
    this.neck ??= new Body(start.box, start.radius, FIELD);
    this.neck.loosen(SWING);
    if (push) this.neck.kick(facing, 0.5, push * this.push, 0.2);
    this.reach.target = REACH;
  }

  /** Into `back`, or into its own middle where there is nothing to go back into. */
  close(back: Start | null) {
    this.isOpen = false;
    this.landed = null;
    this.shade.target = 0;
    this.start = back;
    this.neck = null;
    const { body, box } = this;
    const [x, y] = middle(box);
    if (!back) {
      this.begin();
      return fly(body, orb(x, y, 5), 5, [260, 30], 1.9);
    }
    const way = approach(this.target, back.box);
    const [toX, toY] = way ? middle(way.gap) : middle(back.box);
    this.grip(way ? opposite(way.near) : 1, 0);
    fly(body, orb(toX, toY, 20), 20, [260, 30], 1.7);
    this.begin({ at: TURNS_S, go: () => this.goIn(back) });
  }

  private goIn({ box, joined }: Start) {
    const [x, y] = middle(box);
    const into = joined ? Pop.mouth(box) : orb(x, y, 3);
    fly(this.body, into, joined ? 11 : 3, [260, 30], 1.5);
  }

  override step(seconds: number) {
    super.step(seconds);
    this.reach.step(seconds);
    this.neck?.step(seconds);
    if (this.landed !== null) this.landed += seconds;
    else if (!this.isOpen && this.isBack) this.land();
    if (this.isOpen && this.age > NECK_S) this.neck = null;
  }

  private get isBack(): boolean {
    const [left, top, right, bottom] = this.box;
    const { start, facing } = this;
    if (!start?.joined) return Math.max(right - left, bottom - top) < 13;
    return (this.box[facing] - start.box[facing]) * OUTWARD[facing] < -1 && this.age > TURNS_S;
  }

  /** The control takes it with a ripple. */
  private land() {
    this.landed = 0;
    this.reach.target = 0;
    this.neck?.kick(this.facing, 0.5, 210 * this.push, 0.22);
  }

  get isOver(): boolean {
    if (this.landed === null) return false;
    return !this.neck || (this.landed > 0.05 && this.neck.calm) || this.landed > RIPPLED_S;
  }
  /** Where the control is that shows through the picture. */
  get control(): Box | null {
    return this.neck && this.start ? this.start.box : null;
  }
  /** All that is left to see is its control. */
  get isIn(): boolean {
    return this.landed !== null;
  }
  override get unrest(): number {
    if (super.unrest || this.neck || (!this.isOpen && !this.isOver)) return 9;
    return 0;
  }
  override settle() {
    super.settle();
    this.neck = null;
    this.reach.set(0);
  }
}
