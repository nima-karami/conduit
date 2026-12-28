import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { systemMotion } from './helpers/still.mjs';

it('a scenario goes on only once the app follows the system setting', async () => {
  // As the browser does it: the call has ended before the page hears of the change.
  let level = 'full';
  let heard = () => {};
  const page = {
    emulateMedia: async ({ reducedMotion }: { reducedMotion: string }) => {
      setTimeout(() => {
        level = reducedMotion === 'reduce' ? 'reduced' : 'full';
        heard();
      }, 20);
    },
    locator: (selector: string) => ({
      waitFor: () =>
        new Promise<void>((resolve) => {
          heard = () => selector === `html[data-motion="${level}"]` && resolve();
          heard();
        }),
    }),
  };
  await systemMotion(page, 'reduce');
  expect(level).toBe('reduced');
  await systemMotion(page, 'no-preference');
  expect(level).toBe('full');
});

it('scenarios change the system setting for motion only that way', () => {
  const root = join('test', 'e2e', 'scenarios');
  const direct = readdirSync(root, { recursive: true, encoding: 'utf8' }).filter(
    (path) =>
      path.endsWith('.mjs') &&
      /emulateMedia\([^)]*reducedMotion/.test(readFileSync(join(root, path), 'utf8')),
  );
  expect(direct).toEqual([]);
});
