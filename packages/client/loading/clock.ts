/** One frame loop for every place that moves, so that many panes move as one. */
export interface Mover {
  /** `seconds` since the last frame. False: it is done moving. */
  step(seconds: number): boolean;
  /** The window is hidden: what has an end goes to it now. */
  finish?(): void;
}

/** A frame that came late must not make a jump. */
const LONGEST_STEP = 0.05;

const movers = new Set<Mover>();
let frame = 0;
let last = 0;
let watching = false;

function tick(now: number): void {
  frame = 0;
  const seconds = Math.min(LONGEST_STEP, Math.max(0, now - last) / 1000);
  last = now;
  for (const mover of [...movers]) {
    // One may halt another.
    if (movers.has(mover) && !mover.step(seconds)) movers.delete(mover);
  }
  run();
}

function run(): void {
  if (frame || !movers.size || document.hidden) return;
  frame = requestAnimationFrame(tick);
}

function start(): void {
  if (!frame) last = performance.now();
  run();
}

function onVisibility(): void {
  if (!document.hidden) {
    start();
    return;
  }
  cancelAnimationFrame(frame);
  frame = 0;
  for (const mover of [...movers]) mover.finish?.();
}

export function move(mover: Mover): void {
  if (!watching) {
    watching = true;
    document.addEventListener('visibilitychange', onVisibility);
  }
  movers.add(mover);
  if (document.hidden) mover.finish?.();
  else start();
}

export function halt(mover: Mover): void {
  movers.delete(mover);
  if (movers.size || !frame) return;
  cancelAnimationFrame(frame);
  frame = 0;
}
