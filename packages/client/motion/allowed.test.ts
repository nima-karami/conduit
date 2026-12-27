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
  [true, false, false, 'full'],
  [true, false, true, 'reduced'],
  [true, true, false, 'reduced'],
  [true, true, true, 'reduced'],
  [false, false, false, 'off'],
  [false, false, true, 'off'],
  [false, true, false, 'off'],
  [false, true, true, 'off'],
])('animations %s, reduce %s, system %s is %s', (animationsEnabled, reduceMotion, asks, want) => {
  system(asks);
  level.setMotionSettings({ animationsEnabled, reduceMotion });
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
  expect(document.documentElement.dataset.motion).toBe('reduced');
  expect(listener).toHaveBeenCalled();
  system(false);
  expect(document.documentElement.dataset.motion).toBe('full');
});

it('tells who asked when a setting changes, until they leave', () => {
  const listener = vi.fn();
  const leave = level.onMotionLevelChange(listener);
  level.setMotionSettings({ animationsEnabled: false, reduceMotion: false });
  expect(listener).toHaveBeenCalledOnce();
  leave();
  level.setMotionSettings({ animationsEnabled: true, reduceMotion: false });
  expect(listener).toHaveBeenCalledOnce();
});

it('leaves animations on for settings saved before there was a choice', () => {
  expect(coerceSettings({ reduceMotion: true }).animationsEnabled).toBe(true);
  expect(coerceSettings({ animationsEnabled: false }).animationsEnabled).toBe(false);
});
