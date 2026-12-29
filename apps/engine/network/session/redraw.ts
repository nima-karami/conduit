/** Programs redraw in one go, with a few milliseconds between its parts. */
const QUIET_MS = 20;
/** One that never redraws, or never stops, must not hold up its picture for longer. */
const LIMIT_MS = 150;

/** Settles once the output that follows `resize` has paused, at the limit, or when `signal` aborts. */
export function redrawn(
  onOutput: (listener: () => void) => () => void,
  resize: () => void,
  signal: AbortSignal,
): Promise<void> {
  return new Promise((resolve) => {
    let quiet: ReturnType<typeof setTimeout> | undefined;
    const limit = setTimeout(done, LIMIT_MS);
    const stop = onOutput(() => {
      clearTimeout(quiet);
      quiet = setTimeout(done, QUIET_MS);
    });
    function done() {
      clearTimeout(quiet);
      clearTimeout(limit);
      stop();
      signal.removeEventListener('abort', done);
      resolve();
    }
    signal.addEventListener('abort', done, { once: true });
    resize();
  });
}
