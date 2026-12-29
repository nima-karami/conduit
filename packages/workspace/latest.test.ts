import { expect, it } from 'vitest';
import { createLatest } from './latest';

it('takes no answer that was asked for before the newest one, for each key alone', () => {
  const latest = createLatest();
  const first = latest.ask();
  const second = latest.ask();
  expect(latest.accept('a', second)).toBe(true);
  expect(latest.accept('a', first)).toBe(false);
  expect(latest.accept('b', first)).toBe(true);
});
it('takes no answer that was asked for before a write', () => {
  const latest = createLatest();
  const before = latest.ask();
  latest.wrote('a');
  expect(latest.accept('a', before)).toBe(false);
  expect(latest.accept('a', latest.ask())).toBe(true);
});

it('takes no answer to a turn at or below its start, however many it has given out', () => {
  const latest = createLatest(100);
  const turns = Array.from({ length: 10 }, latest.ask);
  expect(latest.accept('a', 8)).toBe(false);
  expect(latest.accept('a', 100)).toBe(false);
  expect(latest.accept('a', turns[0])).toBe(true);
});
it('takes no answer to a turn that it never gave out, as after a reload with the clock set back', () => {
  const latest = createLatest(100);
  expect(latest.accept('a', 140)).toBe(false);
  expect(latest.accept('a', latest.ask())).toBe(true);
});
it('knows whether an answer was dropped for something written here', () => {
  const latest = createLatest();
  const [first, second] = [latest.ask(), latest.ask()];
  latest.accept('a', second);
  expect(latest.accept('a', first)).toBe(false);
  expect(latest.isWritten('a')).toBe(false);
  latest.wrote('a');
  expect(latest.isWritten('a')).toBe(true);
  expect(latest.accept('a', latest.ask())).toBe(true);
  expect(latest.isWritten('a')).toBe(false);
});
