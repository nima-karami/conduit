/** Smaller ones say little about the speed: what they take is mostly the way there and back. */
const TELLS_SPEED_BYTES = 16 * 1024;
/** So much may queue. Without it, a few ms in which a computer is busy look like a slow connection. */
const MAY_QUEUE_MS = 30;
/** How long the best speed counts at least. Longer, and a connection that became slower would queue for as long. */
const REMEMBER_MS = 1000;

/**
 * When the next large frame may go to the relay. Sent as soon as there is one, they would queue on a slow connection,
 * where a key can't pass them. So each goes when the connection has carried the one before: it stays busy, and a key
 * waits for little more than one frame.
 */
export function createPace(now: () => number = () => performance.now()) {
  /** When the connection has carried all that was sent, if the speed is right. */
  let free = 0;
  /** Bytes in a millisecond. */
  let speed = 0;
  let speedBefore = 0;
  let since = now();
  /** The shortest way there and back ever. What was only the shortest lately would grow with what queues. */
  let trip = Infinity;
  /** The last frame that tells it met others on its way. */
  let queued = false;
  let onItsWay = 0;
  let arrived = 0;
  let arrivedAt = 0;

  const best = () => Math.max(speed, speedBefore);
  // A little faster than seen while nothing queues, or a connection that became faster would never show it.
  const carries = (bytes: number) => bytes / (best() * (queued ? 1 : 1.25));
  return {
    /** Milliseconds until the next large one may go. */
    wait: () => Math.max(0, free - now() - MAY_QUEUE_MS),
    /** Returns what to call when the relay has it. */
    sent(bytes: number): () => void {
      const at = now();
      const alone = onItsWay === 0;
      const had = arrived;
      const from = alone ? at : Math.max(arrivedAt, 0);
      onItsWay += bytes;
      if (best()) free = Math.max(free, at) + carries(bytes);
      return () => {
        const time = now();
        const took = Math.max(1, time - at);
        onItsWay -= bytes;
        arrived += bytes;
        arrivedAt = time;
        trip = Math.min(trip, took);
        if (bytes < TELLS_SPEED_BYTES) return;
        if (time - since >= REMEMBER_MS) {
          speedBefore = speed;
          speed = 0;
          since = time;
        }
        speed = Math.max(
          speed,
          alone ? bytes / Math.max(1, took - trip) : (arrived - had) / Math.max(1, time - from),
        );
        queued = took - trip > 1.25 * (bytes / best()) + MAY_QUEUE_MS;
        // This one had left it by then, and only the others came after it.
        free = time - trip + carries(onItsWay);
      };
    },
  };
}
