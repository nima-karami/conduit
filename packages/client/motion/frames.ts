const MAX_STEP_S = 0.05;
const STEPS_PER_S = 240;

/** Springs are stepped finely, whatever the screen's rate. */
export function inSteps(seconds: number, step: (seconds: number) => void) {
  const count = Math.max(1, Math.ceil(seconds * STEPS_PER_S));
  for (let i = 0; i < count; i++) step(seconds / count);
}

/**
 * Runs `step` every frame until it returns false, then `end`, once. A hidden window ends it at once
 * and asks for no more frames. Returns the way to end it early.
 */
export function play(step: (seconds: number) => boolean, end: () => void): () => void {
  let last = performance.now();
  let frame = requestAnimationFrame(tick);
  let over = false;
  function stop() {
    if (over) return;
    over = true;
    cancelAnimationFrame(frame);
    document.removeEventListener('visibilitychange', onVisibility);
    end();
  }
  function onVisibility() {
    if (document.hidden) stop();
  }
  function tick(now: number) {
    const seconds = Math.min(MAX_STEP_S, Math.max(0, (now - last) / 1000));
    last = now;
    if (!step(seconds)) return stop();
    // The step itself may have ended it.
    if (!over) frame = requestAnimationFrame(tick);
  }
  document.addEventListener('visibilitychange', onVisibility);
  return stop;
}
