import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { watchWindowFocus } from './window-focus';

beforeEach(() => vi.useFakeTimers({ now: 10_000 }));
afterEach(() => vi.useRealTimers());

function page() {
  let focused = false;
  const listeners = new Map<string, () => void>();
  return {
    document: { hasFocus: () => focused },
    addEventListener: (type: string, run: () => void) => void listeners.set(type, run),
    removeEventListener: (type: string) => void listeners.delete(type),
    set(next: boolean) {
      focused = next;
      listeners.get(next ? 'focus' : 'blur')?.();
    },
    listeners,
  };
}

it('says it is a window at once, then each change at most once a second', () => {
  const p = page();
  const send = vi.fn();
  const stop = watchWindowFocus(send, p);
  expect(send.mock.calls).toEqual([[false]]);
  for (const next of [true, false, true]) p.set(next);
  expect(send).toHaveBeenCalledTimes(1);
  vi.advanceTimersByTime(1000);
  expect(send.mock.calls).toEqual([[false], [true]]);
  vi.advanceTimersByTime(1000);
  p.set(false);
  expect(send.mock.calls).toEqual([[false], [true], [false]]);
  p.set(true);
  stop();
  vi.advanceTimersByTime(5000);
  expect(send).toHaveBeenCalledTimes(3);
  expect(p.listeners.size).toBe(0);
});

it('says nothing again when a change was undone before it was said', () => {
  const p = page();
  const send = vi.fn();
  watchWindowFocus(send, p);
  p.set(true);
  p.set(false);
  vi.advanceTimersByTime(1000);
  expect(send).toHaveBeenCalledTimes(1);
});
