// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Surface, SurfaceSpec, SurfaceWatcher } from '../motion/surfaces';
import { playEntrance } from './entrance-stage';

const page = vi.hoisted(() => ({
  surfaces: [] as Surface[],
  watcher: null as SurfaceWatcher | null,
}));
vi.mock('../motion/surfaces', () => ({
  standing: () => page.surfaces,
  watchSurfaces: (watcher: SurfaceWatcher) => {
    page.watcher = watcher;
    for (const surface of page.surfaces) watcher.added(surface);
    return () => {
      page.watcher = null;
    };
  },
}));
const renderer = vi.hoisted(() => ({
  draw: vi.fn(),
  measure: vi.fn(),
  rest: vi.fn(),
  handOn: vi.fn(),
  dispose: vi.fn(),
}));
vi.mock('../motion/shapes', () => ({ createRenderer: () => renderer }));
vi.mock('../loading/logo', () => ({
  loadLogo: async () => ({}),
  drawLogo: (canvas: HTMLCanvasElement) => {
    canvas.style.width = '216px';
  },
}));

let now = 0;
let frames: FrameRequestCallback[] = [];
beforeEach(() => {
  vi.clearAllMocks();
  now = 0;
  frames = [];
  page.surfaces = [];
  vi.spyOn(performance, 'now').mockImplementation(() => now);
  vi.stubGlobal('requestAnimationFrame', (frame: FrameRequestCallback) => frames.push(frame));
  vi.stubGlobal('cancelAnimationFrame', () => {
    frames = [];
  });
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(
    {} as CanvasRenderingContext2D,
  );
  document.body.innerHTML = '<div id="start"><img><p></p></div>';
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function surface(spec: SurfaceSpec, box: [number, number, number, number], html = ''): Surface {
  const element = document.createElement('div');
  element.innerHTML = html;
  const [left, top, right, bottom] = box;
  element.getBoundingClientRect = () =>
    DOMRect.fromRect({ x: left, y: top, width: right - left, height: bottom - top });
  document.body.append(element);
  return { element, spec };
}
const editor = () => [
  surface({ id: 'app', layer: 'bar' }, [12, 12, 1012, 69], '<img class="topbar__logo">'),
  surface({ id: 'left', layer: 'page', home: 'main' }, [12, 80, 276, 700]),
  surface({ id: 'main', layer: 'page' }, [287, 80, 1012, 700]),
];
const screen = () => document.getElementById('start') as HTMLElement;
const run = (seconds: number) => {
  for (let i = 0; i < seconds * 60; i++) {
    now += 1000 / 60;
    for (const frame of frames.splice(0)) frame(now);
  }
};
const traces = () =>
  page.surfaces.flatMap(({ element }) => [
    ...Object.keys(element.dataset),
    ...(element.getAttribute('style') ? [element.getAttribute('style')] : []),
  ]);

it('covers the panels, draws them, and leaves nothing behind after 1.7 s', async () => {
  page.surfaces = editor();
  const end = vi.fn();
  expect(await playEntrance(screen(), end)).toBe(true);
  expect(document.querySelector('canvas[data-entrance]')).not.toBeNull();
  for (const { element, spec } of page.surfaces) expect(element.dataset.surface).toBe(spec.id);
  run(1.5);
  expect(renderer.draw).toHaveBeenCalled();
  expect(end).not.toHaveBeenCalled();
  run(0.2);
  expect(end).toHaveBeenCalledTimes(1);
  expect(traces()).toEqual([]);
  expect(document.querySelector('canvas[data-entrance]')).toBeNull();
  expect(renderer.handOn).toHaveBeenCalled();
});

it('hides a panel that comes into the page while it plays, and lets go of one that leaves', async () => {
  page.surfaces = editor();
  await playEntrance(screen(), () => {});
  const late = surface({ id: 'right', layer: 'page', home: 'main' }, [1023, 80, 1200, 700]);
  page.surfaces.push(late);
  page.watcher?.added(late);
  expect(late.element.style.opacity).toBe('0');
  const [, left] = page.surfaces;
  page.watcher?.removed(left);
  expect(left.element.getAttribute('style')).toBe('');
  expect(left.element.dataset.moving).toBeUndefined();
});

it('ends at once when the window is resized', async () => {
  page.surfaces = editor();
  const end = vi.fn();
  await playEntrance(screen(), end);
  run(0.6);
  window.dispatchEvent(new Event('resize'));
  expect(end).toHaveBeenCalledTimes(1);
  expect(traces()).toEqual([]);
});

it('changes nothing on a page without an app bar', async () => {
  page.surfaces = editor().slice(1);
  const before = document.body.innerHTML;
  expect(await playEntrance(screen(), () => {})).toBe(false);
  expect(document.body.innerHTML).toBe(before);
});
