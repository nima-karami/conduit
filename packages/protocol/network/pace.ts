/** Smaller ones say little about the speed: what they take is mostly the way there and back. */
const TELLS_SPEED_BYTES = 16 * 1024;
/** Such a small one takes no time of its own, so sent alone it tells how long the way is now. */
const TELLS_TRIP_BYTES = 4 * 1024;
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
  /** When the connection has carried all that is on its way, if the speed is right. */
  let free = 0;
  /** Bytes in a millisecond. */
  let speed = 0;
  let speedBefore = 0;
  let since = now();
  /** The way there and back. Only one sent alone makes it longer: with others before it, it would grow with what queues. */
  let trip = Infinity;
  /** What the last one sent alone took, if that was longer. Only the next one tells whether the way is, or one was late. */
  let longer = Infinity;
  /** The last frame that tells it met others on its way. */
  let queued = false;
  let onItsWay = 0;
  let largeOnTheirWay = 0;
  let arrived = 0;
  /** The last time something arrived, or was sent while nothing was on its way. */
  let busySince = 0;

  const best = () => Math.max(speed, speedBefore);
  // A little faster than seen while nothing queues, or a connection that became faster would never show it.
  const carries = (bytes: number) => bytes / (best() * (queued ? 1 : 1.25));
  return {
    /** Milliseconds until the next `large` one may go. Small ones alone don't hold it: they can come without end. */
    wait: () => (largeOnTheirWay ? Math.max(0, free - now() - MAY_QUEUE_MS) : 0),
    /** `large`: one that waited for this. Returns what to call when the relay has it. */
    sent(bytes: number, large: boolean): () => void {
      const at = now();
      const tellsTrip = !onItsWay && bytes <= TELLS_TRIP_BYTES;
      if (!onItsWay) {
        busySince = at;
        free = at;
      }
      const had = arrived;
      const from = busySince;
      onItsWay += bytes;
      if (large) largeOnTheirWay += 1;
      if (best()) free = Math.max(free, at) + carries(bytes);
      return () => {
        const time = now();
        const took = Math.max(1, time - at);
        onItsWay -= bytes;
        if (large) largeOnTheirWay -= 1;
        arrived += bytes;
        busySince = time;
        if (took <= trip) {
          trip = took;
          longer = Infinity;
        } else if (tellsTrip) {
          if (longer < Infinity) trip = Math.min(longer, took);
          longer = longer < Infinity ? Infinity : took;
        }
        if (bytes >= TELLS_SPEED_BYTES) {
          if (time - since >= REMEMBER_MS) {
            speedBefore = speed;
            speed = 0;
            since = time;
          }
          // It carried at least this frame while the frame was on its way, and at least all that arrived meanwhile.
          // Neither is more than it can carry, and the first is right also when it had nothing to do in between.
          const alone = bytes / Math.max(1, took - trip);
          speed = Math.max(speed, alone, (arrived - had) / Math.max(1, time - from));
          queued = took - trip > 1.25 * (bytes / best()) + MAY_QUEUE_MS;
        }
        // This one had left it by then, and only the others came after it.
        if (best()) free = time - trip + carries(onItsWay);
      };
    },
  };
}
