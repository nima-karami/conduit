import { expect, it } from 'vitest';
import { nextWait } from './use-made-anew';

it('makes the first one at once, and those that break right again ever more rarely', () => {
  const waits: number[] = [];
  let last: Parameters<typeof nextWait>[0] = null;
  let now = 0;
  for (let i = 0; i < 9; i++) {
    const wait = nextWait(last, now);
    waits.push(wait);
    now += wait;
    last = { at: now, wait };
  }
  expect(waits).toEqual([0, 1000, 2000, 4000, 8000, 16000, 32000, 60000, 60000]);
  expect(nextWait(last, now + 60_000)).toBe(0);
});
