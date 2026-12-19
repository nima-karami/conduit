import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { watchTerminalOnScreen } from '../../webview/terminal-on-screen';

let report: (isIntersecting: boolean) => void;
let frames: Map<number, () => void>;
const disconnect = vi.fn();
const screen = {} as Element;
const term = { element: { querySelector: () => screen } as unknown as HTMLElement };
const nextFrame = () => {
  const due = [...frames.values()];
  frames.clear();
  for (const run of due) run();
};

beforeEach(() => {
  frames = new Map();
  let id = 0;
  disconnect.mockClear();
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      observe = vi.fn();
      disconnect = disconnect;
      constructor(callback: (entries: { isIntersecting: boolean }[]) => void) {
        report = (isIntersecting) => callback([{ isIntersecting }]);
      }
    },
  );
  vi.stubGlobal('requestAnimationFrame', (run: () => void) => {
    frames.set(++id, run);
    return id;
  });
  vi.stubGlobal('cancelAnimationFrame', (handle: number) => frames.delete(handle));
});
afterEach(() => vi.unstubAllGlobals());

it('a new terminal counts as on screen, so its first fit never waits', () => {
  const onReturn = vi.fn();
  const watch = watchTerminalOnScreen(term, onReturn);
  expect(watch.current).toBe(true);
  report(true);
  nextFrame();
  expect(onReturn).not.toHaveBeenCalled();
});

it('returns a frame after the report, when xterm has heard it too', () => {
  const onReturn = vi.fn();
  const watch = watchTerminalOnScreen(term, onReturn);
  report(false);
  expect(watch.current).toBe(false);
  report(true);
  expect(watch.current).toBe(false);
  expect(onReturn).not.toHaveBeenCalled();
  nextFrame();
  expect(watch.current).toBe(true);
  expect(onReturn).toHaveBeenCalledTimes(1);
});

it('a terminal hidden again, or closed, before that frame does not return', () => {
  const onReturn = vi.fn();
  const watch = watchTerminalOnScreen(term, onReturn);
  report(false);
  report(true);
  report(false);
  nextFrame();
  expect(watch.current).toBe(false);
  report(true);
  watch.dispose();
  nextFrame();
  expect(onReturn).not.toHaveBeenCalled();
  expect(disconnect).toHaveBeenCalled();
});
