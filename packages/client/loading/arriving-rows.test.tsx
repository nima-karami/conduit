// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { setMotionSettings } from '../motion/allowed';
import { useArrivingRows } from './arriving-rows';

let root: Root;
let host: HTMLElement;

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});
beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  setMotionSettings({ animationsEnabled: true, reduceMotion: false });
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function Lists({ waiting }: { waiting: readonly string[] }) {
  const arrival = useArrivingRows(waiting);
  return (
    <>
      {['a', 'b'].flatMap((list) =>
        waiting.includes(list)
          ? []
          : [0, 1, 40].map((index) => {
              const { className, style } = arrival(list, index);
              return (
                <div key={`${list}${index}`} data-row={list} className={className} style={style} />
              );
            }),
      )}
    </>
  );
}
const show = (...waiting: string[]) =>
  act(async () => {
    root.render(<Lists waiting={waiting} />);
  });
const pass = (ms: number) =>
  act(async () => {
    vi.advanceTimersByTime(ms);
  });
const rows = (list: string) => [...host.querySelectorAll<HTMLElement>(`[data-row="${list}"]`)];
const pouring = (list: string) => rows(list).filter((row) => row.className !== '').length;

it('pours the rows of a list that was waited for, one after another, and then lets them be', async () => {
  await show('a');
  expect(pouring('b')).toBe(0);
  await pass(600);
  await show();
  expect(pouring('a')).toBe(3);
  // A list that was there all along moves nothing.
  expect(pouring('b')).toBe(0);
  const delays = rows('a').map((row) => row.style.getPropertyValue('--arrive-delay'));
  expect(delays).toEqual(['0ms', '30ms', '300ms']);
  await pass(1000);
  expect(pouring('a')).toBe(0);
  expect(rows('a')[1].getAttribute('style') || null).toBeNull();
  expect(vi.getTimerCount()).toBe(0);
});

it('lets the rows stand after a load nobody saw, or where motion is reduced', async () => {
  await show('a');
  await pass(100);
  await show();
  expect(pouring('a')).toBe(0);
  setMotionSettings({ animationsEnabled: true, reduceMotion: true });
  await show('a');
  await pass(600);
  await show();
  expect(pouring('a')).toBe(0);
});
