export class Spring {
  velocity = 0;
  target: number;
  constructor(
    public value: number,
    public stiffness: number,
    public damping: number,
  ) {
    this.target = value;
  }
  step(seconds: number) {
    this.velocity +=
      (this.stiffness * (this.target - this.value) - this.damping * this.velocity) * seconds;
    this.value += this.velocity * seconds;
  }
  set(value: number) {
    this.value = this.target = value;
    this.velocity = 0;
  }
  /** How much it still moves; near 0 at rest. */
  get unrest() {
    return Math.abs(this.velocity) + Math.abs(this.target - this.value) * 3;
  }
}

/** Left, top, right, bottom, in CSS pixels of the window. */
export type Box = readonly [left: number, top: number, right: number, bottom: number];

/** The shape of a panel in motion, for what stands on it. */
export interface Outline {
  readonly box: Box;
  /** Where the panel ends up. */
  readonly target: Box;
  /** What of the panel is there to stand on. */
  readonly window: Box;
}

/**
 * A panel in motion: four edges, each on a spring of its own. The edge that leads is quick and the
 * one that trails is slow, so the panel stretches and gathers.
 */
export class Piece implements Outline {
  private readonly edges: readonly [Spring, Spring, Spring, Spring];
  private readonly corner: Spring;

  constructor(box: Box, radius: number) {
    const edge = (value: number) => new Spring(value, 170, 21);
    this.edges = [edge(box[0]), edge(box[1]), edge(box[2]), edge(box[3])];
    this.corner = new Spring(radius, 140, 20);
  }
  /** `pace` above 1 is quicker. The movement so far is kept. */
  to(box: Box, radius: number, pace: number) {
    this.edges.forEach((edge, i) => {
      if (Math.abs(edge.target - box[i]) > 0.5) {
        const outward = i < 2 ? box[i] < edge.target : box[i] > edge.target;
        edge.stiffness = (outward ? 230 : 105) * pace;
        edge.damping = (outward ? 23 : 16.5) * Math.sqrt(pace);
      }
      edge.target = box[i];
    });
    this.corner.target = radius;
  }
  step(seconds: number) {
    for (const edge of this.edges) edge.step(seconds);
    this.corner.step(seconds);
  }
  /** Counts its place from another point; nothing moves. */
  shift(x: number) {
    for (const edge of [this.edges[0], this.edges[2]]) {
      edge.value += x;
      edge.target += x;
    }
  }
  settle() {
    for (const edge of this.edges) edge.set(edge.target);
    this.corner.set(this.corner.target);
  }
  get box(): Box {
    const [left, top, right, bottom] = this.edges;
    return [left.value, top.value, right.value, bottom.value];
  }
  get window(): Box {
    return this.box;
  }
  get target(): Box {
    const [left, top, right, bottom] = this.edges;
    return [left.target, top.target, right.target, bottom.target];
  }
  get radius() {
    return this.corner.value;
  }
  get unrest() {
    return this.edges.reduce((sum, edge) => sum + edge.unrest, this.corner.unrest);
  }
}

const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));

/** Where a panel waits unseen: at its own place, but inside `home`, whose outline swallows it. */
export function tuckedInto(home: Box, box: Box): Box {
  const x = Math.min(60, (home[2] - home[0]) / 2 - 9);
  const y = Math.min(46, (home[3] - home[1]) / 2 - 9);
  const right = home[2] - x;
  const bottom = home[3] - y;
  const left = clamp(box[0], home[0] + x, right - 10);
  const top = clamp(box[1], home[1] + y, bottom - 8);
  return [left, top, clamp(box[2], left + 10, right), clamp(box[3], top + 8, bottom)];
}

const REACH = 40;
/** A joined panel runs on into the one it is attached to, so its near corners never show. */
export function joinedTo(host: Box, box: Box): Box {
  const [left, top, right, bottom] = box;
  const reach = Math.min(REACH, host[3] - host[1] - 8);
  return (top + bottom) / 2 < (host[1] + host[3]) / 2
    ? [left, top, right, host[1] + reach]
    : [left, host[3] - reach, right, bottom];
}
