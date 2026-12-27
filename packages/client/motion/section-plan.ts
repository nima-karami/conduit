import type { Box } from './piece';

// What becomes of each section when the page changes, from rectangles alone. The rules and their
// numbers are those the owner chose on the "Conduit UI and Themes" canvas (ML02, Seam).

export interface Section {
  /** The same id before and after is the same thing. */
  readonly id: string;
  readonly box: Box;
  /** Where it is just now, if it has not got to its `box` yet. */
  readonly now?: Box;
}

/** `from` and `to` are places in the two lists the plan was made of. */
export type Step =
  | { kind: 'stays' | 'grows' | 'shrinks'; from: number; to: number }
  /** An old section goes into the new one at `to`. */
  | { kind: 'merges'; from: number; to: number }
  /** A new section comes out of the old one at `from`. */
  | { kind: 'splits'; from: number; to: number };

/** Nothing beats not moving. */
const UNMOVED = -1;
/** Being the same thing is worth this much overlap. */
const KIN = 0.35;
/** What a section costs that finds no partner; a pair may cost more, but not MOST. */
const ALONE = 0.82;
const MOST = 1.4;
/** Less common ground than this, and they are strangers. */
const LEAST_OVERLAP = 0.04;
/** For each pixel of a shared edge, when it is chosen who takes a leftover in. */
const BESIDE = 0.25 / 1000;
/** Against a section that itself only comes or goes. */
const UNPAIRED = -0.5;
/** Two sections this far apart are still neighbours. */
const GUTTER = 22;

const area = ([left, top, right, bottom]: Box) =>
  Math.max(0, right - left) * Math.max(0, bottom - top);
const overlap = (a: Box, b: Box) =>
  area([Math.max(a[0], b[0]), Math.max(a[1], b[1]), Math.min(a[2], b[2]), Math.min(a[3], b[3])]);
export const samePlace = (a: Box, b: Box) => a.every((edge, i) => Math.abs(edge - b[i]) <= 0.5);

/** How long the edge is that two neighbours share. */
function sharedEdge(a: Box, b: Box): number {
  const x = Math.min(a[2], b[2]) - Math.max(a[0], b[0]);
  const y = Math.min(a[3], b[3]) - Math.max(a[1], b[1]);
  if (x > 0 && y > -GUTTER && y <= 0) return x;
  return y > 0 && x > -GUTTER && x <= 0 ? y : 0;
}

function cost(before: Section, after: Section): number {
  if (samePlace(before.box, after.box)) return UNMOVED;
  const common = overlap(before.box, after.box);
  const share = common / (area(before.box) + area(after.box) - common);
  const kin = before.id === after.id;
  if (share < LEAST_OVERLAP && !kin) return Number.POSITIVE_INFINITY;
  return 1 - share - (kin ? KIN : 0);
}

type Pair = readonly [from: number, to: number];

/**
 * Of all ways to pair old with new, the one that moves the least. A way is known by which new
 * sections are taken, one bit for each: trying all of them one by one would take seconds.
 */
function pairUp(from: readonly Section[], to: readonly Section[]): readonly Pair[] {
  const ways = 1 << to.length;
  let sums = new Float64Array(ways).fill(Number.POSITIVE_INFINITY);
  sums[0] = 0;
  /** For each old one, and each way, the new one it takes there, or -1. */
  const takes = from.map((before) => {
    const costs = to.map((after) => cost(before, after));
    const next = sums.map((sum) => sum + ALONE);
    const taken = new Int8Array(ways).fill(-1);
    for (const [j, price] of costs.entries()) {
      if (price >= MOST) continue;
      for (let way = 0; way < ways; way++) {
        if (way & (1 << j)) continue;
        const sum = sums[way] + price;
        if (sum >= next[way | (1 << j)]) continue;
        next[way | (1 << j)] = sum;
        taken[way | (1 << j)] = j;
      }
    }
    sums = next;
    return taken;
  });
  let best = 0;
  let least = Number.POSITIVE_INFINITY;
  for (const [way, sum] of sums.entries()) {
    let alone = to.length;
    for (let rest = way; rest; rest &= rest - 1) alone--;
    if (sum + alone * ALONE >= least) continue;
    least = sum + alone * ALONE;
    best = way;
  }
  const pairs: Pair[] = [];
  for (let i = from.length - 1; i >= 0; i--) {
    const j = takes[i][best];
    if (j < 0) continue;
    pairs.unshift([i, j]);
    best &= ~(1 << j);
  }
  return pairs;
}

/** The place in a list that scores the highest, or -1 in an empty one. */
const highest = (scores: readonly number[]) => scores.indexOf(Math.max(...scores));

export function planSections(from: readonly Section[], to: readonly Section[]): Step[] {
  const pairs = pairUp(from, to);
  const oldOf = new Map(pairs.map(([i, j]) => [j, i]));
  const newOf = new Map(pairs);
  const steps: Step[] = pairs.map(([i, j]) => {
    const before = from[i].box;
    const after = to[j].box;
    if (samePlace(before, after)) return { kind: 'stays', from: i, to: j };
    return { kind: area(after) > area(before) ? 'grows' : 'shrinks', from: i, to: j };
  });
  for (const [i, { box }] of from.entries()) {
    if (newOf.has(i) || !to.length) continue;
    const scores = to.map((after, j) => {
      const heir = oldOf.get(j);
      const beside = heir === undefined ? UNPAIRED : BESIDE * sharedEdge(box, from[heir].box);
      return overlap(box, after.box) / area(box) + beside;
    });
    steps.push({ kind: 'merges', from: i, to: highest(scores) });
  }
  for (const [j, { box }] of to.entries()) {
    if (oldOf.has(j) || !from.length) continue;
    const scores = from.map((before, i) => {
      // One that has only begun to make room still holds what comes in its place a moment later.
      const held = Math.max(overlap(before.box, box), overlap(before.now ?? before.box, box));
      const heir = newOf.get(i);
      const beside = heir === undefined ? UNPAIRED : BESIDE * sharedEdge(box, to[heir].box);
      return held / area(box) + beside;
    });
    steps.push({ kind: 'splits', from: highest(scores), to: j });
  }
  return steps;
}

/** How far parts reach past the seam between them, so that together they have no hole. */
const LAP = 30;
const LEAST_PART = 50;

/**
 * Cuts `whole` among `parts`, which will stand or have stood in it: outer edges lie on the whole's,
 * inner ones a little past the seam. Together they look exactly like the whole.
 */
export function shareOut(whole: Box, parts: readonly Box[]): Box[] {
  return parts.map((part, i) => {
    const edges = part.map((edge, e) => {
      const along = e % 2;
      const across = 1 - along;
      const isStart = e < 2;
      const hasNeighbour = parts.some((other, j) => {
        const beside =
          Math.min(other[across + 2], part[across + 2]) - Math.max(other[across], part[across]);
        if (j === i || beside <= 4) return false;
        return isStart
          ? other[along + 2] <= edge + LAP * 2 && other[along] < edge
          : other[along] >= edge - LAP * 2 && other[along + 2] > edge;
      });
      if (!hasNeighbour) return whole[e];
      const low = whole[along] + LEAST_PART;
      const high = whole[along + 2] - LEAST_PART;
      // Too narrow to be cut there: all parts meet in its middle.
      if (low > high) return (whole[along] + whole[along + 2]) / 2 + (isStart ? -1 : 1);
      return Math.min(high, Math.max(low, edge + (isStart ? -LAP : LAP)));
    });
    return [edges[0], edges[1], edges[2], edges[3]];
  });
}

/** The edge of `a` that looks at `b`: 0 to 3 as in a box. */
export function facingEdge(a: Box, b: Box): 0 | 1 | 2 | 3 {
  const x = Math.max(a[0] - b[2], b[0] - a[2]);
  const y = Math.max(a[1] - b[3], b[1] - a[3]);
  if (x > y) return a[0] + a[2] > b[0] + b[2] ? 0 : 2;
  return a[1] + a[3] > b[1] + b[3] ? 1 : 3;
}
