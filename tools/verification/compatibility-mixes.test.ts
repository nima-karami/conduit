import { expect, it, vi } from 'vitest';
import { checkMixes, MIXES } from './compatibility-mixes.mjs';

it('has all eight mixes of the last Stable and this build', () => {
  expect(MIXES).toHaveLength(8);
  expect(new Set(MIXES.map((mix) => mix.label)).size).toBe(8);
  expect(MIXES[0]).toEqual({ web: 0, cloud: 0, engine: 0, label: 'web0-cloud0-engine0' });
});

it('goes on after a mix that failed, and tells of every result', async () => {
  const check = vi.fn(async (mix: { label: string }) => (mix.label === MIXES[0].label ? 1 : 0));
  const done = vi.fn();
  const results = await checkMixes(MIXES, check, done);
  expect(check.mock.calls.map(([mix]) => mix)).toEqual(MIXES);
  expect(results.map((result) => result.passed)).toEqual([false, ...Array(7).fill(true)]);
  expect(done).toHaveBeenCalledTimes(8);
});

it('counts a mix that a signal ended as failed', async () => {
  expect(await checkMixes([MIXES[0]], async () => null, vi.fn())).toMatchObject([
    { passed: false },
  ]);
});
