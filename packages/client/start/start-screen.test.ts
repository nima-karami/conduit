// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

class FakeWorker extends EventTarget {
  static last: FakeWorker;
  posted: unknown[] = [];
  terminate = vi.fn();
  constructor() {
    super();
    FakeWorker.last = this;
  }
  postMessage(message: unknown) {
    this.posted.push(message);
  }
}

beforeEach(() => {
  vi.resetModules();
  sessionStorage.clear();
  vi.stubGlobal('Worker', FakeWorker);
  vi.stubGlobal('OffscreenCanvas', class {});
  vi.stubGlobal('createImageBitmap', async () => ({}));
  vi.stubGlobal('matchMedia', () => ({ matches: false }));
  vi.spyOn(performance, 'getEntriesByType').mockReturnValue([
    { type: 'navigate' } as unknown as PerformanceEntry,
  ]);
  Object.assign(HTMLImageElement.prototype, { decode: async () => {} });
  Object.assign(HTMLCanvasElement.prototype, { transferControlToOffscreen: () => ({}) });
  document.body.innerHTML = '<div id="start"><img><p>Hi there</p></div>';
  Object.defineProperty(document, 'currentScript', {
    configurable: true,
    value: { src: 'http://localhost/start.js' },
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(document, 'currentScript');
});

const picture = () => document.querySelector('#start img') as HTMLImageElement;
async function load() {
  await import('./start-screen');
  await vi.waitFor(() => expect(FakeWorker.last.posted).toHaveLength(1));
}

it('keeps the picture until the worker has drawn the logo over it', async () => {
  await load();
  expect(document.querySelector('canvas[data-waiting]')).not.toBeNull();
  expect(picture().dataset.drawn).toBeUndefined();
  const since = performance.timeOrigin + performance.now() + 100;
  FakeWorker.last.dispatchEvent(new MessageEvent('message', { data: since }));
  expect(picture().dataset.drawn).toBe('');
  expect(document.getElementById('start')?.dataset.since).toBe(String(since));
});

it('leaves the picture alone when the worker answers after the start is over', async () => {
  await load();
  document.getElementById('start')?.dispatchEvent(new Event('end'));
  expect(FakeWorker.last.terminate).toHaveBeenCalled();
  FakeWorker.last.dispatchEvent(new MessageEvent('message', { data: 1 }));
  expect(picture().dataset.drawn).toBeUndefined();
});

it('is a real start once in a tab', async () => {
  await load();
  expect(document.documentElement.dataset.start).toBe('first');
  vi.resetModules();
  await import('./start-screen');
  expect(document.documentElement.dataset.start).toBe('again');
});
