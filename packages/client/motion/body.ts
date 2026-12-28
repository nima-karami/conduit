import { type Box, Spring } from './piece';

/** An edge is a string of this many points. */
export const POINTS = 24;
export const OUTWARD = [-1, -1, 1, 1] as const;
/** How hard the points of a string pull their neighbours, and how much they slow them. */
export interface Skin {
  tension: number;
  drag: number;
}
const PANEL: Skin = { tension: 640, drag: 16 };
const STILL = 1.1;

export type Edge = 0 | 1 | 2 | 3;
export const EDGES: readonly Edge[] = [0, 1, 2, 3];

/** Stiffness and damping. */
export type Pull = readonly [number, number];
export interface Going {
  /** For points that go outward and inward. */
  out: Pull;
  in: Pull;
  /** Only these edges go. */
  only?: readonly Edge[];
  /** Seconds until a point sets off. `s` runs along the edge from 0 to 1. */
  wait?(edge: Edge, s: number): number;
  /** For the corners, where they go at another pace than usual. */
  corner?: Pull;
}

const strings = (box: Box) => EDGES.map((edge) => new Float64Array(POINTS).fill(box[edge]));
const mean = (string: Float64Array) => string.reduce((sum, x) => sum + x, 0) / POINTS;

/** Filled anew for each string. */
const force = new Float64Array(POINTS);

/** A section in motion: four strings of points for edges, so that an edge can lean, bow and part. */
export class Body {
  readonly at: Float64Array[];
  private readonly speed = strings([0, 0, 0, 0]);
  /** Where each point is pulled now, and where once its wait is over. */
  private readonly goal: Float64Array[];
  private readonly next: Float64Array[];
  private readonly wait = strings([0, 0, 0, 0]);
  private readonly stiffness = strings([0, 0, 0, 0]);
  private readonly damping = strings([0, 0, 0, 0]);
  private readonly corner: Spring;
  /** The mean of each string. */
  box: Box;
  still = true;

  constructor(
    box: Box,
    radius: number,
    private readonly skin = PANEL,
  ) {
    this.box = box;
    this.at = strings(box);
    this.goal = strings(box);
    this.next = strings(box);
    this.corner = new Spring(radius, 150, 21);
  }

  get radius() {
    return this.corner.value;
  }

  to(place: Box | ((edge: Edge, s: number) => number), radius: number, going: Going) {
    this.corner.target = radius;
    if (going.corner) [this.corner.stiffness, this.corner.damping] = going.corner;
    this.still = false;
    for (const edge of going.only ?? EDGES)
      for (let i = 0; i < POINTS; i++) {
        const s = i / (POINTS - 1);
        const goal = typeof place === 'function' ? place(edge, s) : place[edge];
        const wait = going.wait?.(edge, s) ?? 0;
        if (Math.abs(goal - this.next[edge][i]) > 0.01) {
          const isOut = (goal - this.at[edge][i]) * OUTWARD[edge] > 0;
          [this.stiffness[edge][i], this.damping[edge][i]] = isOut ? going.out : going.in;
        }
        this.next[edge][i] = goal;
        this.wait[edge][i] = wait;
        if (wait <= 0) this.goal[edge][i] = goal;
      }
  }

  /** From here on every point swings about its place like this. */
  loosen([stiffness, damping]: Pull) {
    for (const edge of EDGES) {
      this.stiffness[edge].fill(stiffness);
      this.damping[edge].fill(damping);
    }
  }

  /** A push on an edge around `at`, from 0 to 1 along it; above zero it goes outward. */
  kick(edge: Edge, at: number, push: number, width: number) {
    this.still = false;
    for (let i = 0; i < POINTS; i++) {
      const away = (i / (POINTS - 1) - at) / width;
      this.speed[edge][i] += OUTWARD[edge] * push * Math.exp(-away * away);
    }
  }

  /** Corners start as round as this and go to their radius from there. */
  round(radius: number) {
    this.corner.value = Math.max(this.corner.value, radius);
    this.still = false;
  }

  /** Puts one edge somewhere at once, where nobody can see it. */
  put(edge: Edge, place: number) {
    for (const string of [this.at, this.goal, this.next]) string[edge].fill(place);
    this.speed[edge].fill(0);
    this.wait[edge].fill(0);
    this.measure();
  }

  /** All of it somewhere else, still in the same movement. */
  shift(x: number, y: number) {
    for (const edge of EDGES) {
      const by = edge % 2 ? y : x;
      for (const string of [this.at, this.goal, this.next])
        for (let i = 0; i < POINTS; i++) string[edge][i] += by;
    }
    this.measure();
  }

  /** The part of `mother` that lies in `box`: on her edges it has her shape and her movement. */
  static partOf(mother: Body, box: Box): Body {
    const part = new Body(box, mother.radius);
    part.still = false;
    for (const edge of EDGES) {
      if (Math.abs(box[edge] - mother.box[edge]) > 0.5) continue;
      const across = edge % 2 ? 0 : 1;
      const start = mother.box[across];
      const length = Math.max(1, mother.box[across + 2] - start);
      for (let i = 0; i < POINTS; i++) {
        const here = box[across] + ((box[across + 2] - box[across]) * i) / (POINTS - 1);
        const x = Math.min(1, Math.max(0, (here - start) / length)) * (POINTS - 1);
        const low = Math.min(POINTS - 2, Math.floor(x));
        const along = ({ [edge]: string }: Float64Array[]) =>
          string[low] + (string[low + 1] - string[low]) * (x - low);
        part.at[edge][i] = part.goal[edge][i] = part.next[edge][i] = along(mother.at);
        part.speed[edge][i] = along(mother.speed);
        // Where it is in its place already, `to` leaves the pull as it is: without one it drifts off.
        part.stiffness[edge][i] = along(mother.stiffness);
        part.damping[edge][i] = along(mother.damping);
      }
    }
    part.measure();
    return part;
  }

  step(seconds: number) {
    if (this.still) return;
    const { tension, drag } = this.skin;
    let most = 0;
    for (const edge of EDGES) {
      const at = this.at[edge];
      const speed = this.speed[edge];
      const goal = this.goal[edge];
      const next = this.next[edge];
      const wait = this.wait[edge];
      for (let i = 0; i < POINTS; i++) {
        if (wait[i] > 0) {
          wait[i] -= seconds;
          if (wait[i] <= 0) goal[i] = next[i];
        }
        const before = Math.max(0, i - 1);
        const after = Math.min(POINTS - 1, i + 1);
        force[i] =
          this.stiffness[edge][i] * (goal[i] - at[i]) -
          this.damping[edge][i] * speed[i] +
          tension * (at[before] + at[after] - 2 * at[i]) +
          drag * (speed[before] + speed[after] - 2 * speed[i]);
      }
      for (let i = 0; i < POINTS; i++) {
        speed[i] += force[i] * seconds;
        at[i] += speed[i] * seconds;
        most = Math.max(most, Math.abs(speed[i]) + 4 * Math.abs(next[i] - at[i]));
      }
    }
    this.measure();
    this.corner.step(seconds);
    if (Math.max(most, this.corner.unrest) < STILL) this.settle();
  }

  settle() {
    for (const edge of EDGES) {
      this.at[edge].set(this.next[edge]);
      this.goal[edge].set(this.next[edge]);
      this.speed[edge].fill(0);
      this.wait[edge].fill(0);
    }
    this.corner.set(this.corner.target);
    this.measure();
    this.still = true;
  }

  /** All but there: nobody would see it settle. */
  get calm(): boolean {
    return (
      this.still ||
      EDGES.every((edge) =>
        this.at[edge].every(
          (x, i) => Math.abs(x - this.next[edge][i]) <= 0.35 && Math.abs(this.speed[edge][i]) <= 6,
        ),
      )
    );
  }

  /** The largest box that no string cuts into: what stands on the section is seen in there. */
  get clear(): Box {
    const [left, top, right, bottom] = this.at;
    return [Math.max(...left), Math.max(...top), Math.min(...right), Math.min(...bottom)];
  }

  /** What stands on it is also cut by its corners while they are rounder than `radius`. */
  within(radius: number): Box {
    const [left, top, right, bottom] = this.clear;
    const round = Math.min(this.radius, (right - left) / 2, (bottom - top) / 2);
    const cut = 0.3 * Math.max(0, round - radius);
    return [left + cut, top + cut, right - cut, bottom - cut];
  }

  private measure() {
    const [left, top, right, bottom] = this.at;
    this.box = [mean(left), mean(top), mean(right), mean(bottom)];
  }
}
