// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { MotionStage } from './stage';

const { startMotion, stopMotion } = vi.hoisted(() => {
  const stopMotion = vi.fn();
  return { stopMotion, startMotion: vi.fn(() => stopMotion) };
});
vi.mock('./engine', () => ({ startMotion }));

let root: Root;
let whenIdle: () => void;
beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});
beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  vi.stubGlobal('requestIdleCallback', (callback: () => void) => {
    whenIdle = callback;
    return 1;
  });
  vi.stubGlobal('cancelIdleCallback', () => {});
  root = createRoot(document.createElement('div'));
});
afterEach(async () => {
  await act(async () => root.unmount());
  delete document.documentElement.dataset.reduceMotion;
  vi.unstubAllGlobals();
});
const mount = () => act(async () => root.render(<MotionStage />));

it('starts only when the page has nothing else to do', async () => {
  await mount();
  expect(startMotion).not.toHaveBeenCalled();
  await act(async () => whenIdle());
  await vi.waitFor(() => expect(startMotion).toHaveBeenCalledOnce());
});

it('stops when the person turns motion off, and starts again when they turn it on', async () => {
  await mount();
  await act(async () => whenIdle());
  await vi.waitFor(() => expect(startMotion).toHaveBeenCalledOnce());
  await act(async () => {
    document.documentElement.dataset.reduceMotion = 'true';
  });
  await vi.waitFor(() => expect(stopMotion).toHaveBeenCalledOnce());
  await act(async () => {
    delete document.documentElement.dataset.reduceMotion;
  });
  await vi.waitFor(() => expect(startMotion).toHaveBeenCalledTimes(2));
});
