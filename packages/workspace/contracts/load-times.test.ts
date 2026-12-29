import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { aboutAnswer, createLoadSums, LONGEST_MS, parseLoadTimes, SLOW_MS } from './load-times';

const trace = 'a1'.repeat(16);

it('takes times another machine can have measured', () => {
  const times = { trace, accessMs: 0, readMs: 12.5 };
  expect(parseLoadTimes(times)).toEqual(times);
  expect(parseLoadTimes({ accessMs: 1, readMs: 2 })).toEqual({ accessMs: 1, readMs: 2 });
  const queued = { ...times, queueMs: 40, ahead: 3 };
  expect(parseLoadTimes(queued)).toEqual(queued);
});

it('keeps only the fields it knows', () => {
  expect(parseLoadTimes({ trace, accessMs: 1, readMs: 2, path: '/secret' })).toEqual({
    trace,
    accessMs: 1,
    readMs: 2,
  });
});

it.each([
  ['nothing', undefined],
  ['null', null],
  ['text', 'soon'],
  ['a list', [1, 2]],
  ['a missing time', { accessMs: 1 }],
  ['text for a time', { accessMs: '1', readMs: 2 }],
  ['less than nothing', { accessMs: -1, readMs: 2 }],
  ['no number', { accessMs: Number.NaN, readMs: 2 }],
  ['no end', { accessMs: 1, readMs: Number.POSITIVE_INFINITY }],
  ['too long', { accessMs: 1, readMs: LONGEST_MS + 1 }],
  ['a wait below nothing', { accessMs: 1, readMs: 2, queueMs: -1, ahead: 0 }],
  ['a wait without its count', { accessMs: 1, readMs: 2, queueMs: 5 }],
  ['a count without its wait', { accessMs: 1, readMs: 2, ahead: 5 }],
  ['half a message', { accessMs: 1, readMs: 2, queueMs: 5, ahead: 1.5 }],
  ['a count below nothing', { accessMs: 1, readMs: 2, queueMs: 5, ahead: -1 }],
  ['a count without end', { accessMs: 1, readMs: 2, queueMs: 5, ahead: 1e9 }],
  ['a long trace', { trace: 'a'.repeat(33), accessMs: 1, readMs: 2 }],
  ['a trace with a name in it', { trace: '/Users/someone/notes.md', accessMs: 1, readMs: 2 }],
  ['a trace that is no text', { trace: 7, accessMs: 1, readMs: 2 }],
])('drops %s', (_name, value) => {
  expect(parseLoadTimes(value)).toBeNull();
});

it('gives the size of text in bytes, not in characters', () => {
  const doc = { path: '/a', language: 'plaintext', truncated: false, binary: false };
  expect(aboutAnswer({ type: 'fileContent', doc: { ...doc, content: 'aé漢😀' } }).bytes).toBe(10);
  const diff = { path: '/a', head: 'é', work: '漢', binary: false };
  expect(aboutAnswer({ type: 'fileDiff', doc: diff }).bytes).toBe(5);
});

it('never calls something slow on another machine before it is slow here', () => {
  for (const { here, other } of Object.values(SLOW_MS)) expect(other).toBeGreaterThan(here);
});

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

it('sums up every ten minutes, and only when there was something', () => {
  const write = vi.fn();
  const sums = createLoadSums(write);
  vi.advanceTimersByTime(3_600_000);
  expect(write).not.toHaveBeenCalled();
  for (const ms of [30, 10, 20]) sums.add('folder', ms);
  sums.add('terminal', 5);
  vi.advanceTimersByTime(599_999);
  expect(write).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(write.mock.calls).toEqual([
    [{ kind: 'folder', count: 3, medianMs: 20, longestMs: 30 }],
    [{ kind: 'terminal', count: 1, medianMs: 5, longestMs: 5 }],
  ]);
  vi.advanceTimersByTime(3_600_000);
  expect(write).toHaveBeenCalledTimes(2);
});

it('writes what it holds when it is told to end', () => {
  const write = vi.fn();
  const sums = createLoadSums(write);
  sums.add('folder', 7);
  sums.flush();
  expect(write).toHaveBeenCalledOnce();
  vi.advanceTimersByTime(3_600_000);
  expect(write).toHaveBeenCalledOnce();
});
