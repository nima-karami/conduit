// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Mover } from './clock';

let clock: typeof import('./clock');
let frames = new Map<number, FrameRequestCallback>();
let ids = 0;
let now = 1000;
let hidden = false;

beforeEach(async () => {
  vi.resetModules();
  frames = new Map();
  now = 1000;
  hidden = false;
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
    frames.set(++ids, callback);
    return ids;
  });
  vi.stubGlobal('cancelAnimationFrame', (id: number) => void frames.delete(id));
  vi.spyOn(performance, 'now').mockImplementation(() => now);
  vi.spyOn(document, 'hidden', 'get').mockImplementation(() => hidden);
  clock = await import('./clock');
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function frame(after = 16): void {
  now += after;
  const due = frames;
  frames = new Map();
  for (const callback of due.values()) callback(now);
}
function hide(to: boolean): void {
  hidden = to;
  document.dispatchEvent(new Event('visibilitychange'));
}
function mover(steps = Number.POSITIVE_INFINITY) {
  const seen: number[] = [];
  const made = {
    seen,
    step: (seconds: number) => seen.push(seconds) < steps,
    finish: vi.fn((): void => clock.halt(made)),
  } satisfies Mover & { seen: number[] };
  return made;
}

it('moves many places on one frame, and asks for none once all stand still', () => {
  const [short, long] = [mover(1), mover(3)];
  clock.move(short);
  clock.move(long);
  expect(frames.size).toBe(1);
  frame();
  expect(frames.size).toBe(1);
  expect(long.seen).toEqual(short.seen);
  frame();
  frame();
  expect(short.seen).toHaveLength(1);
  expect(long.seen).toHaveLength(3);
  expect(frames.size).toBe(0);
});

it('stops asking for frames once the last place is taken away', () => {
  const only = mover();
  clock.move(only);
  clock.halt(only);
  expect(frames.size).toBe(0);
});

it('makes no jump after a frame that came late, or after it has rested', () => {
  const first = mover();
  clock.move(first);
  frame(2000);
  expect(first.seen[0]).toBeLessThanOrEqual(0.05);
  clock.halt(first);
  now += 5000;
  const next = mover();
  clock.move(next);
  frame(10);
  expect(next.seen[0]).toBeCloseTo(0.01);
});

it('runs nothing while the window is hidden, and ends at once what has an end', () => {
  const arriving = mover();
  const waiting: Mover = { step: vi.fn(() => true) };
  clock.move(arriving);
  clock.move(waiting);
  hide(true);
  expect(arriving.finish).toHaveBeenCalledOnce();
  expect(frames.size).toBe(0);
  const later = mover();
  clock.move(later);
  expect(later.finish).toHaveBeenCalledOnce();
  expect(frames.size).toBe(0);
  hide(false);
  frame();
  expect(waiting.step).toHaveBeenCalledOnce();
  expect(arriving.seen).toHaveLength(0);
});
