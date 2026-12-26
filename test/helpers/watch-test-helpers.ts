// Polling helpers for the directory-watch tests.

/** Resolve once `predicate()` is true (polling), or reject after `timeoutMs`. */
export function waitFor(predicate: () => boolean, timeoutMs = 2000): Promise<void> {
  return new Promise((resolve, reject) => {
    const start = Date.now();
    const tick = () => {
      if (predicate()) return resolve();
      if (Date.now() - start > timeoutMs) return reject(new Error('waitFor timed out'));
      setTimeout(tick, 10);
    };
    tick();
  });
}

/** A simple millisecond delay. */
export const delay = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
