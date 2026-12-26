import { expect, it } from 'vitest';
import { localTestWorkers } from './test-workers';

it.each([
  [12, 32, 9],
  [10, 16, 8],
  [12, 5, 4],
  [1, 16, 1],
  [12, 0, 1],
])('limits local workers on %i CPUs with %i GiB available', (cpus, gib, expected) => {
  expect(localTestWorkers(cpus, gib * 1024 ** 3, ['run'])).toBe(expected);
});

it.each([[], ['watch'], ['run', '--watch'], ['--watch', 'run'], ['run', '-w']])(
  'keeps the lower CPU limit for watch invocation %#',
  (...args) => {
    expect(localTestWorkers(12, 32 * 1024 ** 3, args)).toBe(6);
    expect(localTestWorkers(12, 5 * 1024 ** 3, args)).toBe(4);
  },
);
