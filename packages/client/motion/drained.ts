import { clamp, Drop, flow, fly, middle, orb, type Pull } from './drop';
import type { Box } from './piece';
import type { Paint } from './shapes';

// A row that was removed: it drains into a drop, which becomes the notice with its Undo or falls.

const ROUND: Pull = [260, 28];
const SQUARE: Pull = [150, 20];
const DRAINED_S = 0.2;
const FLOWN_S = 0.3;
/** Within the time it takes to press Undo and see the row come back. */
const HOMEWARD_MS = 1500;

export class Drained extends Drop {
  private state: 'draining' | 'notice' | 'falling' | 'returning' = 'draining';
  private isClaimed = false;
  private home: { box: Box; radius: number; at: number } | null = null;

  /** `x` is where it was pressed. */
  constructor(
    row: Box,
    radius: number,
    readonly paint: Paint,
    private readonly x: number,
  ) {
    super(row, radius, row, radius);
    const [left, top, right, bottom] = row;
    const r = clamp((bottom - top) / 2, 4, 15);
    const at = orb(clamp(x, left + r, right - r), (top + bottom) / 2, r);
    flow(this.body, at, {
      radius: 16,
      corner: ROUND,
      lead: x > (left + right) / 2 ? 0 : 2,
      pace: 1.7,
    });
    this.shade.target = 1;
    this.begin({ at: DRAINED_S, go: () => (this.isClaimed ? this.rise() : this.fall()) });
  }

  /** A notice has come that this is the shape of. */
  become(notice: Box, radius: number) {
    this.isClaimed = true;
    this.target = notice;
    this.rest = radius;
    if (this.state !== 'draining') this.rise();
  }
  private rise() {
    this.state = 'notice';
    this.shade.target = 1;
    const [x, y] = middle(this.target);
    fly(this.body, orb(x, y, 17), 16, ROUND, 0.75);
    this.begin({
      at: FLOWN_S,
      go: () =>
        flow(this.body, this.target, { radius: this.rest, corner: SQUARE, lead: 1, pace: 1.1 }),
    });
  }

  /** The notice has gone. */
  leave() {
    if (this.home && performance.now() - this.home.at < HOMEWARD_MS) this.goHome(this.home);
    else this.fall();
  }
  private fall() {
    this.state = 'falling';
    this.begin();
    const x = this.isClaimed ? middle(this.box)[0] : this.x;
    // Far below, so that it is still getting quicker as it leaves the window.
    fly(this.body, orb(x, window.innerHeight + 160, 8), 8, ROUND, 1.4);
  }

  /** The row is in the list again. */
  restore(box: Box, radius: number, isNoticeGone: boolean) {
    this.home = { box, radius, at: performance.now() };
    if (isNoticeGone) this.goHome(this.home);
  }
  private goHome({ box, radius }: { box: Box; radius: number }) {
    if (this.state === 'returning') return;
    this.state = 'returning';
    const [x, y] = middle(this.box);
    this.target = box;
    this.rest = radius;
    const { body } = this;
    fly(body, orb(x, y, 17), 16, ROUND, 1.6);
    const r = clamp((box[3] - box[1]) / 2, 4, 17);
    this.begin(
      { at: 0.15, go: () => fly(body, orb(...middle(box), r), 16, ROUND, 0.9) },
      { at: 0.38, go: () => flow(body, box, { radius, corner: SQUARE, lead: 2, pace: 1.1 }) },
      { at: 0.4, go: () => (this.shade.target = 0) },
    );
  }

  get isOver(): boolean {
    if (this.state === 'falling') return this.box[1] > window.innerHeight;
    return this.state === 'returning' && this.age > 0.4 && this.isWide && this.isNear;
  }
  /** Its last few points are the row's to show. */
  private get isNear(): boolean {
    return this.box.every((edge, i) => Math.abs(edge - this.target[i]) < 4);
  }
  override get unrest(): number {
    return this.state === 'notice' ? super.unrest : 9;
  }
  override settle() {
    if (this.state === 'draining') this.begin();
    super.settle();
  }
}
