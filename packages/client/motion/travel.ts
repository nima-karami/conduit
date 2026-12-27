import { type Scrolls, standIn } from './content';
import { inSteps } from './frames';
import { type Box, Spring } from './piece';
import { isMark, markOf, takeOpened, travellers } from './travellers';

/** Until then the page may still be covering the place where the row arrives. */
const LEAST_S = 0.64;
const STILL = 1;
/** Each is a copy; a page shows about this many. */
const MOST = 40;
const MARK = '.live-mark';

type Point = readonly [x: number, y: number];
interface Trip {
  row: HTMLElement;
  copy: HTMLElement;
  remove(): void;
  /** Where it stood on the page that goes, out of sight meanwhile. */
  left: HTMLElement | undefined;
  /** Where it goes. */
  to: Point;
  /** How far it still is from there. */
  x: Spring;
  y: Spring;
  size: Spring;
  age: number;
}
interface Start {
  at: Point;
  row?: HTMLElement;
}

const inView = ({ width, height, top, bottom }: DOMRect) =>
  width > 0 && height > 0 && bottom > 0 && top < window.innerHeight;

/** Rows of two pages have other sizes and insets, so what is matched is the middle of their marks. */
function pointOf(row: Element, { left, top }: DOMRect): Point {
  const mark = row.matches(MARK) ? row : row.querySelector(MARK);
  if (!mark) return [left, top];
  const rect = mark.getBoundingClientRect();
  return [(rect.left + rect.right) / 2, (rect.top + rect.bottom) / 2];
}

/** Rows that are on both pages go from their place on the one to their place on the other. */
export class Travel {
  /** Where rows were on the page that has gone. */
  private readonly from = new Map<string, Start>();
  /** Its rows may be visible for a moment yet, but nothing arrives there. */
  private readonly gone = new Set<HTMLElement>();
  private readonly trips = new Map<string, Trip>();

  constructor(private readonly scrolls: Scrolls) {}

  get moving() {
    return this.trips.size > 0;
  }

  /** `panel` goes next, or is what is left of one that has: its rows can only be measured there. */
  leaving(panel: HTMLElement) {
    for (const row of panel.querySelectorAll<HTMLElement>('[data-traveller]')) {
      this.gone.add(row);
      const rect = row.getBoundingClientRect();
      if (!inView(rect)) continue;
      const key = row.dataset.traveller ?? '';
      const at = pointOf(row, rect);
      this.from.set(key, { at, row });
      if (row.querySelector(MARK)) this.from.set(markOf(key), { at });
    }
  }
  forget() {
    this.from.clear();
    this.gone.clear();
  }

  /** Another page stands. */
  turn() {
    const opened = takeOpened();
    const flying = opened && markOf(opened);
    const arrived = new Map<string, { row: HTMLElement; rect: DOMRect }>();
    const starts = new Map(this.from);
    for (const [row, key] of travellers) {
      const rect = row.getBoundingClientRect();
      if (!inView(rect) || arrived.has(key) || this.gone.has(row)) continue;
      if (getComputedStyle(row).visibility === 'visible') arrived.set(key, { row, rect });
    }
    for (const [key, { x, y, to }] of this.trips)
      starts.set(key, { ...starts.get(key), at: [to[0] + x.value, to[1] + y.value] });
    this.stop();
    for (const [key, { row, rect }] of arrived) {
      if (isMark(key) && key !== flying) continue;
      const start = starts.get(key);
      if (start && this.trips.size < MOST) this.send(key, row, rect, start, key === flying);
    }
  }

  private send(key: string, row: HTMLElement, rect: DOMRect, start: Start, alone: boolean) {
    const to = pointOf(row, rect);
    const x = start.at[0] - to[0];
    const y = start.at[1] - to[1];
    if (Math.hypot(x, y) < 1) return;
    const place: Box = [rect.left, rect.top, rect.right, rect.bottom];
    const stand = standIn(row, place, this.scrolls);
    if (!stand) return;
    // Unseen but there: the pointer finds it where it will be.
    row.style.opacity = '0';
    if (start.row) start.row.style.opacity = '0';
    const trip: Trip = {
      ...stand,
      row,
      left: start.row,
      to,
      // A mark by itself is lifted off its row and comes in along a curve.
      x: alone ? new Spring(x, 95, 17) : new Spring(x, 150, 20),
      y: alone ? new Spring(y, 150, 22) : new Spring(y, 150, 20),
      size: new Spring(alone ? 1.25 : 1, 230, 15),
      age: 0,
    };
    trip.x.target = trip.y.target = 0;
    trip.size.target = 1;
    this.trips.set(key, trip);
    this.paint(trip);
  }

  private paint({ copy, x, y, size }: Trip) {
    copy.style.transform = `translate(${x.value.toFixed(1)}px,${y.value.toFixed(1)}px) scale(${size.value.toFixed(3)})`;
  }

  step(seconds: number) {
    for (const [key, trip] of this.trips) {
      inSteps(seconds, (part) => {
        trip.x.step(part);
        trip.y.step(part);
        trip.size.step(part);
      });
      trip.age += seconds;
      if (trip.age >= LEAST_S && trip.x.unrest + trip.y.unrest < STILL) this.arrive(key, trip);
      else this.paint(trip);
    }
  }

  private arrive(key: string, { row, left, remove }: Trip) {
    row.style.removeProperty('opacity');
    left?.style.removeProperty('opacity');
    remove();
    this.trips.delete(key);
  }

  stop() {
    for (const [key, trip] of this.trips) this.arrive(key, trip);
  }
}
