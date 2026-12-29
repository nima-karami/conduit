import { FIND_LIMITS } from '@conduit/workspace/contracts/find';
import { expect, it } from 'vitest';
import { bestNames } from './find-files';

const files = (names: string[]) => names.map((rel) => ({ rel, abs: `/p/${rel}` }));
const all = async () => true;
const never = () => false;

/** The longest the loop was held while `run` went on. */
async function held(run: () => Promise<unknown>) {
  let last = performance.now();
  let longest = 0;
  let going = true;
  const tick = () => {
    const now = performance.now();
    longest = Math.max(longest, now - last);
    last = now;
    if (going) setImmediate(tick);
  };
  setImmediate(tick);
  await run();
  going = false;
  return longest;
}

it('gives the loop turns by the clock while it scores long names', async () => {
  const names = files(Array.from({ length: 3000 }, (_, i) => `${'ab'.repeat(2000)}${i}`));
  const term = 'ab'.repeat(500);
  expect(await held(() => bestNames(names, term, all, never))).toBeLessThan(100);
}, 30_000);

it('matches names against the start of a very long term', async () => {
  const name = 'n'.repeat(FIND_LIMITS.name);
  const { found } = await bestNames(files([name]), `${name}more`, all, never);
  expect(found.map((file) => file.rel)).toEqual([name]);
});
