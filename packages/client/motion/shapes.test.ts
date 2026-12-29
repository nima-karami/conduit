// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from 'vitest';
import { createRenderer } from './shapes';

const made = vi.hoisted(() => ({ painters: 0, lose: [] as (() => void)[] }));
vi.mock('../themes/scene-context', () => ({
  openContext: (_canvas: unknown, _alpha: boolean, onLost: () => void) => {
    made.lose.push(onLost);
    return new Proxy({}, { get: () => () => null });
  },
  createPainter: () => {
    made.painters++;
    return { at: () => null, draw: () => {}, dispose: () => {} };
  },
}));
beforeEach(() => {
  made.painters = 0;
  made.lose = [];
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
});

it('gives a renderer that was handed on to the next owner, compiled once', () => {
  const first = createRenderer(() => {});
  first.handOn();
  const lost = vi.fn();
  expect(createRenderer(lost)).toBe(first);
  expect(made.painters).toBe(1);
  made.lose[0]();
  expect(lost).toHaveBeenCalledTimes(1);
  expect(createRenderer(() => {})).not.toBe(first);
});

it('makes a new one where the one handed on was lost meanwhile', () => {
  const before = vi.fn();
  const first = createRenderer(before);
  first.handOn();
  made.lose[0]();
  expect(before).not.toHaveBeenCalled();
  expect(createRenderer(() => {})).not.toBe(first);
});
