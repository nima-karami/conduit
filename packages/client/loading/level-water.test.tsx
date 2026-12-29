// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { setMotionSettings } from '../motion/allowed';
import { type FakeWindow, fakeWindow } from '../motion/motion.fake';
import { LevelWater } from './level-water';

let win: FakeWindow;
let root: Root;
let host: HTMLElement;
/** How far to the right the last drawing of the water reached. */
let reach = 0;
let drawings = 0;

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});
beforeEach(() => {
  win = fakeWindow();
  reach = 0;
  drawings = 0;
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(
    () =>
      ({
        setTransform: () => {},
        clearRect: () => {
          reach = 0;
          drawings++;
        },
        beginPath: () => {},
        moveTo: () => {},
        lineTo: (x: number) => {
          reach = Math.max(reach, x);
        },
        fill: () => {},
        fillRect: () => {},
        createRadialGradient: () => ({ addColorStop: () => {} }),
      }) as never,
  );
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(400);
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(30);
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  setMotionSettings({ animationsEnabled: true, reduceMotion: false });
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const run = (ms: number) =>
  act(async () => {
    win.run(ms);
  });
async function water(share: number | null | undefined) {
  await act(async () => {
    root.render(<LevelWater share={share} />);
  });
  await act(async () => {
    await vi.dynamicImportSettled();
  });
}
const canvas = () => host.querySelector('canvas');

it('draws nothing for a load that is over at once', async () => {
  await water(null);
  await run(100);
  expect(drawings).toBe(0);
  await water(undefined);
  expect(canvas()).toBeNull();
  expect(win.waiting).toBe(0);
});

it('fills as far as the share, and is gone and still once the load is over', async () => {
  await water(0.25);
  await run(3000);
  expect(reach).toBeGreaterThan(80);
  expect(reach).toBeLessThan(125);
  await water(undefined);
  await run(1000);
  expect(canvas()).toBeNull();
  expect(win.waiting).toBe(0);
});

it('stands at its share without a frame where motion is reduced', async () => {
  setMotionSettings({ animationsEnabled: true, reduceMotion: true });
  await water(0.5);
  await run(1000);
  expect(reach).toBe(200);
  expect(win.waiting).toBe(0);
  await water(undefined);
  expect(canvas()).toBeNull();
});
