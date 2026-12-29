import { expect, it } from 'vitest';
import { createPace } from './pace';

/** A line that carries `speed` bytes a millisecond, one frame after another, with `trip` ms to the relay and back. */
function line(speed: number, trip: number) {
  let time = 0;
  let free = 0;
  const pace = createPace(() => time);
  const way: { at: number; bytes: number; taken: () => void }[] = [];
  // Connecting has sent something small already.
  const greeted = pace.sent(300, false);
  time += trip;
  greeted();
  return {
    set speed(next: number) {
      speed = next;
    },
    set trip(next: number) {
      trip = next;
    },
    /** Something small, once all else has arrived. */
    greet(late = 0) {
      for (const one of way.splice(0)) {
        time = Math.max(time, one.at);
        one.taken();
      }
      const small = pace.sent(300, false);
      time += trip + late;
      small();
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
          way.push({ at: free + trip, bytes: frame, taken: pace.sent(frame, true) });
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
  // Full frames on the connection of a phone.
  [100, 100, 100_000],
  [100, 100, 350_000],
  [200, 100, 350_000],
  [350, 100, 350_000],
])(
  'keeps %d bytes a ms busy with a trip of %d ms, and a key waits for hardly more than one frame',
  (speed, trip, frame) => {
    const slow = line(speed, trip);
    slow.run(frame, Math.max(3000, (10 * frame) / speed));
    const { used, key } = slow.run(frame, Math.max(25_000, (40 * frame) / speed));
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
  changing.run(80_000, 3000);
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
  const greeted = pace.sent(300, false);
  time = 100;
  greeted();
  for (let round = 0; round < 50; round++) {
    const taken = Array.from({ length: 6 }, () => {
      expect(pace.wait()).toBe(0);
      return pace.sent(250_000, true);
    });
    // One after another, each with some work of its own.
    time += 100;
    for (const one of taken) {
      time += 4;
      one();
    }
  }
});

it('holds nothing back on a connection that was idle, whatever small frames came with the large ones', () => {
  let time = 0;
  const pace = createPace(() => time);
  const greeted = pace.sent(300, false);
  time = 100;
  greeted();
  for (let round = 0; round < 3; round++) {
    time += 10_000;
    const small = pace.sent(300, false);
    time += 1;
    const large = pace.sent(20_000, true);
    time += 100;
    small();
    time += 20;
    large();
    expect(pace.wait()).toBe(0);
  }
  for (let i = 0; i < 200; i++) {
    const taken = pace.sent(2000, false);
    time += 102;
    taken();
  }
  expect(pace.wait()).toBe(0);
});

it('lets a large frame go when only small ones are on their way, however slow the line is', () => {
  let time = 0;
  const pace = createPace(() => time);
  const greeted = pace.sent(300, false);
  time = 20;
  greeted();
  const first = pace.sent(100_000, true);
  time = 10_000;
  first();
  const small = Array.from({ length: 8 }, () => pace.sent(1000, false));
  expect(pace.wait()).toBe(0);
  // Also one that is too short to tell the speed.
  const large = pace.sent(8000, true);
  expect(pace.wait()).toBeGreaterThan(500);
  time = 21_000;
  for (const taken of [...small, large]) taken();
  expect(pace.wait()).toBe(0);
});

it('knows the speed also when small frames are always on their way', () => {
  let time = 0;
  const pace = createPace(() => time);
  const way: { at: number; taken: () => void }[] = [];
  let free = 0;
  const send = (bytes: number) => {
    free = Math.max(free, time) + bytes / 1000;
    way.push({ at: free + 100, taken: pace.sent(bytes, true) });
  };
  for (; time < 20_000; time++) {
    while (way[0]?.at <= time) way.shift()?.taken();
    if (time % 40 === 0) send(300);
    if (time % 1000 === 500) send(100_000);
    // It is sent in 100 ms, and some may queue.
    if (time > 2000 && time % 1000 > 620) expect(pace.wait()).toBe(0);
  }
});

it('is free once everything has arrived, whatever came before', () => {
  for (let seed = 1; seed <= 500; seed++) {
    let a = seed;
    const pick = (below: number) => {
      a = (a * 48_271) % 2_147_483_647;
      return a % below;
    };
    const name = `seed ${seed}`;
    let time = 0;
    const pace = createPace(() => time);
    const way: (() => void)[] = [];
    for (let step = 0; step < 200; step++) {
      const large = pick(3) === 0;
      if (way.length < 8 && pick(2) && (!large || pace.wait() === 0))
        way.push(pace.sent(large ? 16_384 + pick(340_000) : 1 + pick(4000), large));
      time += pick(20) ? pick(150) : pick(60_000);
      if (pick(2)) way.shift()?.();
      if (!way.length) expect(pace.wait(), name).toBe(0);
    }
    for (const taken of way) taken();
    expect(pace.wait(), name).toBe(0);
  }
});

it('does not take a way that became longer for a slow line', () => {
  const moved = line(100_000, 2);
  moved.run(250_000, 1000);
  moved.trip = 200;
  moved.greet();
  moved.greet();
  expect(moved.run(250_000, 5000).frames).toBeGreaterThanOrEqual(6 * 23);
});

it('does not take what queues for a longer way', () => {
  const slow = line(100, 100);
  slow.run(100_000, 20_000);
  slow.greet();
  slow.greet();
  expect(slow.run(100_000, 40_000).key).toBeLessThanOrEqual(2030);
});

it.each([1000, 3000])(
  'does not take one confirmation that came %d ms late for a longer way',
  (late) => {
    const waits = [0, late].map((ms) => {
      const slow = line(100, 100);
      slow.run(350_000, 20_000);
      slow.greet(ms);
      return slow.run(350_000, 60_000).key;
    });
    expect(waits[1]).toBe(waits[0]);
  },
);
