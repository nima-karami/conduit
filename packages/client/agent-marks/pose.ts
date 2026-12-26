/**
 * What each mark looks like at a moment: the final design's poses for Claude Code and Codex, and a
 * simpler set of the same states for every other program's icon.
 */

export type MarkState = 'working' | 'needs_you' | 'idle' | 'done' | 'offline' | 'ended';
export type MarkFigure = 'claude' | 'codex' | 'plain';

export interface Pose {
  /** Lift in the mark's 24-unit box, negative is up; then squash, stretch and tilt about the feet. */
  y: number;
  sx: number;
  sy: number;
  r: number;
  op: number;
  grey: number;
  /** Claude: where the eyes look and how open they are, limb offsets, and how far it sits. */
  eye: number;
  open: number;
  legs: number[];
  armL: number;
  armR: number;
  sit: number;
  /** Codex: prompt nudge, cursor length, and how far the prompt has become a tick. */
  cx: number;
  ln: number;
  tick: number;
}

const clamp = (x: number, a: number, b: number) => Math.min(b, Math.max(a, x));
export const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const jerk = (t: number) => t * t * t * (10 - 15 * t + 6 * t * t);

/** How long the settle of a plain icon that just finished lasts, in seconds. */
export const SETTLE_S = 0.5;

// An idle mark is still but for a blink; one that needs the person hops, then waits.
const BLINK_EVERY_S = 12;
const BLINK_S = 0.16;
export const HOP_EVERY_S = 4.2;
export const HOP_AIR_S = 0.62;
const LANDED_S = 0.95;
const WIND_S = 0.2;

/** A step takes 4/7 s, and everything else a working Claude does fits into twelve of them. */
const STEP_S = 4 / 7;
const LOOK_S = 12 * STEP_S;
/** Codex nudges its prompt every 2/3 s and grows its cursor over 5/6 s. */
const CODEX_S = 10 / 3;

/** After how many seconds a state repeats itself, or null where it is held. */
export function loopOf(state: MarkState, figure: MarkFigure): number | null {
  if (state === 'needs_you') return HOP_EVERY_S;
  if (state !== 'working') return null;
  if (figure === 'codex') return CODEX_S;
  return figure === 'claude' ? LOOK_S : STEP_S;
}

const rest = (): Pose => ({
  y: 0,
  sx: 1,
  sy: 1,
  r: 0,
  op: 1,
  grey: 0,
  eye: 0,
  open: 3,
  legs: [0, 0, 0, 0],
  armL: 0,
  armR: 0,
  sit: 0,
  cx: 0,
  ln: 4,
  tick: 0,
});

export const moves = (state: MarkState): boolean =>
  state === 'working' || state === 'needs_you' || state === 'idle';

const gone = (figure: MarkFigure): Pose => ({
  ...rest(),
  op: 0.35,
  grey: 1,
  // No eyes and no cursor, so it never reads as merely asleep.
  open: 0.01,
  ln: 0.01,
  sit: figure === 'claude' ? 1 : 0,
});

/** One held pose per state, told apart by shape and opacity alone. */
export function stillPose(figure: MarkFigure, state: MarkState): Pose {
  const o = rest();
  if (state === 'offline' || state === 'ended') return gone(figure);
  if (state === 'idle') {
    o.op = figure === 'plain' ? 0.55 : 0.58;
    o.open = 0.8;
    o.sit = figure === 'claude' ? 1 : 0;
    return o;
  }
  if (state === 'done') {
    o.open = 1.2;
    o.armL = o.armR = -1.4;
    o.tick = figure === 'codex' ? 1 : 0;
    if (figure === 'plain') {
      o.sy = 0.86;
      o.sx = 1.1;
    }
    return o;
  }
  if (state === 'needs_you') {
    o.y = -4;
    o.sy = 1.06;
    o.armL = o.armR = -3.5;
    o.open = 4;
    o.r = figure === 'claude' ? 0 : 9;
    return o;
  }
  if (figure === 'claude') {
    o.legs = [-1.6, 0, 0, -1.6];
    o.y = -0.9;
    o.eye = 1;
    o.armL = 1.2;
    o.armR = -1.2;
  } else if (figure === 'codex') {
    o.cx = 1.7;
    o.ln = 2;
  } else {
    o.y = -1.5;
  }
  return o;
}

/**
 * The pose at time `t` (seconds). `since` is how long the mark has been in this state, for the
 * one-off settle.
 */
export function pose(figure: MarkFigure, state: MarkState, t: number, since = Infinity): Pose {
  if (figure === 'plain') return plainPose(state, t, since);
  if (!moves(state)) return stillPose(figure, state);
  const o = rest();
  if (state === 'working') {
    const step = Math.floor(t * 7) % 4;
    o.legs = [0, 2, 1, 3].map((s) => (step === s ? -1.6 : 0));
    o.y = -Math.abs(Math.sin((t / (figure === 'codex' ? CODEX_S / 6 : STEP_S)) * Math.PI)) * 0.9;
    o.eye = t % LOOK_S < LOOK_S / 2 ? 1 : -1;
    o.open = t % (LOOK_S / 2) < 0.12 ? 0.5 : 3;
    o.armL = Math.sin((t / STEP_S) * 2 * Math.PI) * 1.2;
    o.armR = -o.armL;
    const c = (t * 1.5) % 1;
    o.cx = c < 0.25 ? jerk(c / 0.25) * 1.7 : 1.7 * (1 - jerk((c - 0.25) / 0.75));
    o.ln = 1 + Math.floor((t * 6) % 5);
  } else if (state === 'needs_you') {
    const c = t % HOP_EVERY_S;
    const winding = c > HOP_EVERY_S - WIND_S;
    const hopping = winding || c < LANDED_S;
    const u = clamp(c / HOP_AIR_S, 0, 1);
    const h = 4 * u * (1 - u);
    const land = c > HOP_AIR_S && c < LANDED_S ? Math.sin(((c - HOP_AIR_S) / 0.33) * Math.PI) : 0;
    const wind = winding ? (c - HOP_EVERY_S + WIND_S) / WIND_S : 0;
    o.y = -h * 5.2;
    o.sy = 1 + h * 0.08 - land * 0.24 - wind * 0.2;
    o.sx = 1 - h * 0.05 + land * 0.18 + wind * 0.14;
    o.armL = o.armR = -2.5 - (hopping ? Math.sin(c * 16) * 1.5 : 0);
    o.open = 4;
    o.r = Math.sin(c * 13) * 5 * h;
    o.ln = !hopping || Math.sin(c * 9) > 0 ? 4 : 0.01;
  } else {
    const idle = stillPose(figure, 'idle');
    if (t % BLINK_EVERY_S < BLINK_S) {
      idle.open = 0.15;
      idle.ln = 0.01;
    }
    return idle;
  }
  return o;
}

/** How many seconds the pose at `t` stays as it is: 0 while it moves. */
export function holds(figure: MarkFigure, state: MarkState, t: number): number {
  if (state === 'working') return 0;
  if (state === 'needs_you') {
    const c = t % HOP_EVERY_S;
    return c < LANDED_S ? 0 : Math.max(0, HOP_EVERY_S - WIND_S - c);
  }
  if (state !== 'idle' || figure === 'plain') return Number.POSITIVE_INFINITY;
  const c = t % BLINK_EVERY_S;
  return (c < BLINK_S ? BLINK_S : BLINK_EVERY_S) - c;
}

function plainPose(state: MarkState, t: number, since: number): Pose {
  if (state === 'offline' || state === 'ended') return gone('plain');
  const o = rest();
  if (state === 'working') o.y = -Math.abs(Math.sin((t / STEP_S) * Math.PI)) * 1.8;
  else if (state === 'needs_you') {
    const u = clamp((t % HOP_EVERY_S) / HOP_AIR_S, 0, 1);
    o.y = -4 * u * (1 - u) * 5.2;
  } else if (state === 'idle') o.op = 0.55;
  else if (since < SETTLE_S) {
    const squash = Math.sin((since / SETTLE_S) * Math.PI);
    o.sy = 1 - squash * 0.2;
    o.sx = 1 + squash * 0.14;
  }
  return o;
}

/** A pose that eases into the next one instead of jumping. */
export function easePose(was: Pose, to: Pose, k: number): Pose {
  const next = { ...to, legs: to.legs.map((v, i) => mix(was.legs[i], v, k)) };
  for (const key of Object.keys(next) as (keyof Pose)[]) {
    if (key !== 'legs') next[key] = mix(was[key], to[key], k);
  }
  return next;
}

export function samePose(a: Pose, b: Pose): boolean {
  return (Object.keys(a) as (keyof Pose)[]).every((key) => {
    const x = a[key];
    const y = b[key];
    return Array.isArray(x)
      ? x.every((v, i) => Math.abs(v - (y as number[])[i]) < 0.02)
      : Math.abs(x - (y as number)) < 0.02;
  });
}
