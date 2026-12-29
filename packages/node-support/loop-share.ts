/** So long may work that never waits hold the event loop before the rest of the process has its turn. */
export const SHARE_MS = 8;

/**
 * A share of each turn of the event loop, for work in many small pieces. Counted by the clock, as pieces differ, and
 * once for everybody who asks: with a share for each connection, many of them would add up.
 *
 * Whoever waits goes in the order they came. One goes only when the one before has done all it can without waiting, so
 * what follows from a piece counts too, and nobody goes twice while another waits.
 */
export function createLoopShare(shareMs = SHARE_MS) {
  const waiting: (() => void)[] = [];
  let began: number | null = null;
  let serving = false;

  function left() {
    if (began === null) {
      began = performance.now();
      setImmediate(() => {
        began = null;
        serve();
      });
    }
    return performance.now() - began < shareMs;
  }
  function serve() {
    serving = waiting.length > 0 && left();
    if (!serving) return;
    waiting.shift()?.();
    // A tick that a microtask asks for comes when no microtask is left.
    queueMicrotask(() => process.nextTick(serve));
  }
  /** Ask before each piece. Nothing to await while there is time left and nobody waits. */
  return (): undefined | Promise<void> => {
    if (!serving && !waiting.length && left()) return;
    return new Promise((go) => {
      waiting.push(go);
    });
  };
}

/** The one of this process. */
export const loopShare = createLoopShare();
