import { expect, it } from 'vitest';
import { createProcessorHistory } from './processor-history';

const MINUTE = 60_000;
function setup() {
  const history = createProcessorHistory();
  let at = 1_000_000;
  let [idle, total] = [5000, 10_000];
  return {
    history,
    /** `ms` later, with the processors busy for that share of the time. */
    after(ms: number, busy: number) {
      at += ms;
      total += ms;
      idle += ms * (1 - busy);
      history.add({ idle, total }, at);
    },
    add(reading: { idle: number; total: number }, later = 10_000) {
      at += later;
      history.add(reading, at);
    },
    now: () => at,
  };
}

it('says nothing until two readings can be compared', () => {
  const t = setup();
  expect(t.history.age(t.now())).toBeNull();
  t.after(0, 0);
  expect(t.history.busy()).toBeNull();
  t.after(1000, 0.4);
  expect(t.history.busy()).toEqual({ latest: 40, recent: 40 });
  expect(t.history.age(t.now() + 1500)).toBe(1500);
});

it('weighs uneven intervals by their length', () => {
  const t = setup();
  t.after(0, 0);
  t.after(MINUTE, 0);
  for (let i = 0; i < 6; i++) t.after(10_000, 1);
  // A mean of the seven shares would say 86.
  expect(t.history.busy()).toEqual({ latest: 100, recent: 50 });
});

it('forgets what is older than 5 minutes', () => {
  const t = setup();
  t.after(0, 0);
  for (let i = 0; i < 5; i++) t.after(MINUTE, 1);
  expect(t.history.busy()?.recent).toBe(100);
  for (let i = 0; i < 4; i++) t.after(MINUTE, 0);
  expect(t.history.busy()).toEqual({ latest: 0, recent: 20 });
  t.after(MINUTE, 0);
  expect(t.history.busy()?.recent).toBe(0);
});

it.each([
  ['the machine slept', 3 * MINUTE + 1],
  ['the clock was set back', -1000],
])('starts again after %s', (_, jump) => {
  const t = setup();
  t.after(0, 0);
  t.after(10_000, 1);
  t.after(jump, 1);
  expect(t.history.busy()).toBeNull();
  t.after(10_000, 0.2);
  expect(t.history.busy()).toEqual({ latest: 20, recent: 20 });
});

it('keeps its history over a gap of exactly 3 minutes', () => {
  const t = setup();
  t.after(0, 0);
  t.after(3 * MINUTE, 0.5);
  expect(t.history.busy()?.recent).toBe(50);
});

it('skips a reading that measured nothing', () => {
  const t = setup();
  t.add({ idle: 0, total: 100 });
  t.add({ idle: 50, total: 200 });
  t.add({ idle: 50, total: 200 });
  expect(t.history.busy()).toEqual({ latest: 50, recent: 50 });
});

it('starts again when a processor disappears', () => {
  const t = setup();
  t.add({ idle: 1000, total: 2000 });
  t.add({ idle: 1050, total: 2100 });
  t.add({ idle: 500, total: 1100 });
  expect(t.history.busy()).toBeNull();
  t.add({ idle: 575, total: 1200 });
  expect(t.history.busy()).toEqual({ latest: 25, recent: 25 });
});
