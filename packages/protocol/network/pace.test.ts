import { expect, it } from 'vitest';
import { createPace } from './pace';

/** A line that carries `speed` bytes a millisecond, one frame after another, with `trip` ms to the relay and back. */
function line(speed: number, trip: number) {
  let time = 0;
  let free = 0;
  const pace = createPace(() => time);
  const way: { at: number; bytes: number; taken: () => void }[] = [];
  // Connecting has sent something small already.
  const greeted = pace.sent(300);
  time += trip;
  greeted();
  return {
    set speed(next: number) {
      speed = next;
    },
    /** Sends for so long, as the pace and six places allow. A key would have waited for what is before it. */
    run(frame: number, ms: number) {
      const start = time;
      const end = time + ms;
      let arrived = 0;
      const waits: number[] = [];
      for (;;) {
        while (way.length < 6 && pace.wait() === 0) {
          free = Math.max(free, time) + frame / speed;
          way.push({ at: free + trip, bytes: frame, taken: pace.sent(frame) });
          waits.push(free - time);
        }
        const acked = way[0]?.at ?? Infinity;
        const paced = way.length < 6 ? time + pace.wait() : Infinity;
        const next = Math.min(acked, paced);
        if (next > end) break;
        time = next;
        if (next === acked) {
          const [one] = way.splice(0, 1);
          one.taken();
          arrived += one.bytes;
        }
      }
      time = end;
      waits.sort((a, b) => a - b);
      return {
        used: arrived / (speed * (end - start)),
        key: waits[Math.floor(waits.length * 0.9)],
        most: waits.at(-1) ?? 0,
        frames: waits.length,
      };
    },
  };
}

it.each([
  [1000, 100, 20_000],
  [1000, 100, 80_000],
  [1000, 100, 250_000],
  [1000, 20, 80_000],
  [300, 200, 80_000],
  [5000, 100, 250_000],
])(
  'keeps %d bytes a ms busy with a trip of %d ms, and a key waits for hardly more than one frame',
  (speed, trip, frame) => {
    const slow = line(speed, trip);
    slow.run(frame, 3000);
    const { used, key } = slow.run(frame, 25_000);
    // Six places of so little can't fill a long trip.
    if (trip * speed < 5 * frame) expect(used).toBeGreaterThan(0.85);
    expect(key).toBeLessThanOrEqual((2 * frame) / speed + 30);
  },
);

it('does not slow a fast line', () => {
  const fast = line(100_000, 100);
  fast.run(250_000, 500);
  // Six places, each used once in a trip.
  expect(fast.run(250_000, 5000).frames).toBeGreaterThanOrEqual(6 * 48);
});

it('finds the speed again after a line became slower, and after it became faster', () => {
  const changing = line(100_000, 100);
  changing.run(80_000, 2000);
  changing.speed = 1000;
  changing.run(80_000, 25_000);
  expect(changing.run(80_000, 5000).key).toBeLessThanOrEqual(190);
  changing.speed = 100_000;
  changing.run(80_000, 3000);
  expect(changing.run(80_000, 5000).frames).toBeGreaterThanOrEqual(6 * 45);
});

it('never holds back small messages', () => {
  const quiet = line(1000, 100);
  expect(quiet.run(300, 1000).frames).toBeGreaterThanOrEqual(6 * 9);
});

it('does not take a computer that is busy for a moment for a slow line', () => {
  let time = 0;
  const pace = createPace(() => time);
  const greeted = pace.sent(300);
  time = 100;
  greeted();
  for (let round = 0; round < 50; round++) {
    const taken = Array.from({ length: 6 }, () => {
      expect(pace.wait()).toBe(0);
      return pace.sent(250_000);
    });
    // One after another, each with some work of its own.
    time += 100;
    for (const one of taken) {
      time += 4;
      one();
    }
  }
});
