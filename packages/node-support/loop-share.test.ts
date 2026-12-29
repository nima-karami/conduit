import { expect, it } from 'vitest';
import { createLoopShare } from './loop-share';

const work = (ms: number) => {
  const from = performance.now();
  while (performance.now() - from < ms);
};
/** Counts the turns of the event loop until `done`, and the longest of them. */
async function watch(done: Promise<unknown>) {
  let on = true;
  let turns = 0;
  let longest = 0;
  let last = performance.now();
  const turn = () => {
    const now = performance.now();
    longest = Math.max(longest, now - last);
    last = now;
    turns++;
    if (on) setImmediate(turn);
  };
  setImmediate(turn);
  await done;
  on = false;
  return { turns, longest };
}

it('lets others have a turn by the clock, once for everybody who works', async () => {
  const share = createLoopShare(8);
  const order: string[] = [];
  const worker = async (name: string) => {
    for (let piece = 0; piece < 20; piece++) {
      await share();
      order.push(name);
      work(1);
      await null;
      // What follows from a piece counts too.
      work(1);
    }
  };
  const { turns, longest } = await watch(Promise.all(['a', 'b', 'c', 'd', 'e'].map(worker)));
  // 200 ms of work. Five shares side by side would make it five turns.
  expect(turns).toBeGreaterThan(15);
  expect(longest).toBeLessThan(60);
  // After the first share they take turns, so none is more than a round behind.
  const late = order.slice(10, 60);
  for (const name of 'abcde') expect(late.filter((one) => one === name).length).toBeGreaterThan(5);
});

it('has a newcomer go before the next piece of one that came earlier', async () => {
  const share = createLoopShare(4);
  const order: string[] = [];
  const long = (async () => {
    for (let piece = 0; piece < 60; piece++) {
      await share();
      order.push('long');
      work(1);
    }
  })();
  await new Promise<void>((resolve) => setImmediate(resolve));
  const before = order.length;
  await share();
  order.push('new');
  expect(order.slice(before).indexOf('new')).toBeLessThan(6);
  await long;
  expect(order).toHaveLength(61);
});

it('makes nobody wait who asks for little', async () => {
  const share = createLoopShare();
  expect(share()).toBeUndefined();
  expect(share()).toBeUndefined();
});
