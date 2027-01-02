// @vitest-environment jsdom
import { coerceSettings } from '@conduit/workspace/settings';
import { beforeEach, expect, it, vi } from 'vitest';

let reduced = false;
let changed: (() => void)[] = [];
let level: typeof import('./allowed');

beforeEach(async () => {
  reduced = false;
  changed = [];
  delete document.documentElement.dataset.motion;
  vi.stubGlobal('matchMedia', (media: string) => ({
    get matches() {
      return media.includes('reduced-motion') && reduced;
    },
    addEventListener: (_: string, listener: () => void) => changed.push(listener),
    removeEventListener: () => {},
  }));
  vi.resetModules();
  level = await import('./allowed');
});

const system = (to: boolean) => {
  reduced = to;
  for (const listener of changed) listener();
};

it.each([
  [null, false, 'full'],
  [null, true, 'off'],
  [true, false, 'full'],
  [true, true, 'full'],
  [false, false, 'off'],
  [false, true, 'off'],
] as const)('animations %s, system %s is %s', (animations, asks, want) => {
  system(asks);
  level.setMotionSettings({ animations });
  expect(level.motionLevel()).toBe(want);
  expect(document.documentElement.dataset.motion).toBe(want);
  expect(level.motionAllowed()).toBe(want === 'full');
  expect(level.scrollBehavior()).toBe(want === 'full' ? 'smooth' : 'auto');
});

it('is written as soon as it is loaded', () => {
  expect(document.documentElement.dataset.motion).toBe('full');
});

it('follows the system while running', () => {
  const listener = vi.fn();
  level.onMotionLevelChange(listener);
  system(true);
  expect(document.documentElement.dataset.motion).toBe('off');
  expect(listener).toHaveBeenCalled();
  system(false);
  expect(document.documentElement.dataset.motion).toBe('full');
});

it('tells who asked when a setting changes, until they leave', () => {
  const listener = vi.fn();
  const leave = level.onMotionLevelChange(listener);
  level.setMotionSettings({ animations: false });
  expect(listener).toHaveBeenCalledOnce();
  leave();
  level.setMotionSettings({ animations: true });
  expect(listener).toHaveBeenCalledOnce();
});

it('follows the system by default', () => {
  expect(coerceSettings({}).animations).toBe(null);
});
