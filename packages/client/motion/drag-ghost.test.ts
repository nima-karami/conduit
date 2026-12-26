// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { liftGhost } from './drag-ghost';
import { type FakeWindow, fakeWindow } from './motion.fake';

let win: FakeWindow;
let row: HTMLElement;
const setDragImage = vi.fn();
beforeEach(() => {
  win = fakeWindow();
  row = document.body.appendChild(document.createElement('div'));
  row.textContent = 'Docs site';
  win.put(row, [100, 200, 400, 250]);
});
afterEach(() => {
  document.dispatchEvent(new Event('dragend'));
  win.run(400);
  row.remove();
  setDragImage.mockReset();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
const lift = () =>
  liftGhost(
    { dataTransfer: { setDragImage } as unknown as DataTransfer, clientX: 150, clientY: 220 },
    row,
  );
const ghosts = () => document.querySelectorAll<HTMLElement>('[data-farewell]');

it('what is dragged follows the pointer, out of reach, and is gone after the drop', () => {
  lift();
  expect(setDragImage).toHaveBeenCalledOnce();
  // The page stays as it is until the drag has begun.
  expect(ghosts()).toHaveLength(0);
  win.frame();
  expect(ghosts()).toHaveLength(1);
  expect(ghosts()[0].inert).toBe(true);
  document.dispatchEvent(new MouseEvent('dragover', { clientX: 350, clientY: 120 }));
  win.run(1500);
  expect(ghosts()[0].style.transform).toContain('translate(200.0px,-100.0px)');
  document.dispatchEvent(new Event('drop'));
  win.run(400);
  expect(ghosts()).toHaveLength(0);
  expect(win.waiting).toBe(0);
});

it('a pointer that moves again ends a drag whose row was taken away', () => {
  lift();
  win.frame();
  row.remove();
  document.dispatchEvent(new Event('pointermove'));
  win.run(400);
  expect(ghosts()).toHaveLength(0);
});

it('with reduced motion the browser keeps its own picture', () => {
  win.reduceMotion(true);
  lift();
  win.run(100);
  expect(setDragImage).not.toHaveBeenCalled();
  expect(ghosts()).toHaveLength(0);
});
