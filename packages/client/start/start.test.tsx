// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { setMotionSettings } from '../motion/allowed';
import { isStarting, onStarted, Start } from './start';

const playEntrance = vi.hoisted(() => vi.fn());
vi.mock('./entrance-stage', () => ({ playEntrance }));
const gpu = vi.hoisted(() => ({ ready: Promise.resolve() }));
vi.mock('../motion/gpu-ready', () => ({ gpuReady: () => gpu.ready }));

let root: Root;
let reduced = false;
beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});
beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  reduced = false;
  gpu.ready = Promise.resolve();
  vi.stubGlobal('matchMedia', (media: string) => ({
    matches: reduced && media.includes('reduced-motion'),
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  playEntrance.mockResolvedValue(true);
  document.body.innerHTML = '<div id="start"></div><div id="root"></div>';
  document.documentElement.dataset.start = 'first';
  root = createRoot(document.getElementById('root') as HTMLElement);
});
afterEach(() => {
  act(() => root.unmount());
  setMotionSettings({ animationsEnabled: true, reduceMotion: false });
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const screen = () => document.getElementById('start');
/** Renders it and lets the entrance's code arrive. */
async function render(ready: boolean) {
  await act(async () => root.render(<Start ready={ready} />));
  await act(() => vi.dynamicImportSettled());
}
const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

it('waits 300 ms for the sessions, then plays the entrance once', async () => {
  await render(false);
  await pass(299);
  expect(playEntrance).not.toHaveBeenCalled();
  await pass(1);
  await render(true);
  expect(playEntrance).toHaveBeenCalledTimes(1);
  expect(playEntrance.mock.calls[0][0]).toBe(screen());
});

it('fades when the graphics card is still busy after 300 ms, and leaves the card alone', async () => {
  gpu.ready = new Promise(() => {});
  await render(true);
  await pass(299);
  expect(screen()?.dataset.fading).toBeUndefined();
  await pass(1);
  expect(screen()?.dataset.fading).toBe('');
  expect(playEntrance).not.toHaveBeenCalled();
});

it('plays the entrance as soon as the graphics card is free', async () => {
  let free = () => {};
  gpu.ready = new Promise((resolve) => {
    free = resolve;
  });
  await render(true);
  await pass(100);
  expect(playEntrance).not.toHaveBeenCalled();
  free();
  await pass(0);
  expect(playEntrance).toHaveBeenCalledTimes(1);
});

it('takes the screen away when the entrance says it is over, and says so', async () => {
  const started = vi.fn();
  const off = onStarted(started);
  await render(false);
  const ended = vi.fn();
  screen()?.addEventListener('end', ended);
  await pass(300);
  expect(isStarting()).toBe(true);
  act(() => playEntrance.mock.calls[0][1]());
  expect(isStarting()).toBe(false);
  expect(ended).toHaveBeenCalled();
  expect(started).toHaveBeenCalledTimes(1);
  off();
});

it.each([
  ['a reload', () => (document.documentElement.dataset.start = 'again')],
  ['a page that has no entrance', () => playEntrance.mockResolvedValue(false)],
  ['an entrance that fails', () => playEntrance.mockRejectedValue(new Error('no'))],
  ['reduced motion', () => (reduced = true)],
])('fades out in 200 ms after %s', async (_, arrange) => {
  arrange();
  await render(false);
  await pass(300);
  expect(screen()?.dataset.fading).toBe('');
  await pass(199);
  expect(screen()).not.toBeNull();
  await pass(1);
  expect(screen()).toBeNull();
});

it('is gone at once with motion off', async () => {
  setMotionSettings({ animationsEnabled: false, reduceMotion: false });
  await render(true);
  expect(screen()).toBeNull();
  expect(playEntrance).not.toHaveBeenCalled();
});

it('tells the waiting logo to hold still where motion is not allowed', async () => {
  const still = vi.fn();
  screen()?.addEventListener('still', still);
  reduced = true;
  await render(false);
  expect(still).toHaveBeenCalled();
});

it('does nothing on a page without a start screen', async () => {
  screen()?.remove();
  await render(true);
  expect(playEntrance).not.toHaveBeenCalled();
  expect(isStarting()).toBe(false);
});
