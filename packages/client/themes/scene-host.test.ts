// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setMotionSettings } from '../motion/allowed';
import type { ToScene } from './scene';
import { mountScene } from './scene-host';

const { warn } = vi.hoisted(() => ({ warn: vi.fn() }));
vi.mock('../log', () => ({ log: { warn, error: vi.fn() } }));

class FakeWorker {
  static all: FakeWorker[] = [];
  sent: ToScene[] = [];
  terminated = false;
  onmessage: ((e: { data: unknown }) => void) | null = null;
  onerror: ((e: { preventDefault(): void }) => void) | null = null;
  constructor(readonly url: string) {
    FakeWorker.all.push(this);
  }
  postMessage(message: ToScene) {
    this.sent.push(message);
  }
  terminate() {
    this.terminated = true;
  }
  say(data: unknown) {
    this.onmessage?.({ data });
  }
  last<T extends ToScene['type']>(type: T) {
    return this.sent.filter((m): m is Extract<ToScene, { type: T }> => m.type === type).at(-1);
  }
}

let visible = true;
let focused = true;
let reduced = false;
let mediaListener: (() => void) | null = null;
let resized: (() => void) | null = null;
let parent: HTMLDivElement;
const disconnect = vi.fn();

beforeEach(() => {
  vi.useFakeTimers();
  visible = focused = true;
  reduced = false;
  FakeWorker.all = [];
  warn.mockClear();
  disconnect.mockClear();
  vi.stubGlobal('Worker', FakeWorker);
  vi.stubGlobal('OffscreenCanvas', class {});
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(listener: () => void) {
        resized = listener;
      }
      observe() {}
      disconnect = disconnect;
    },
  );
  vi.stubGlobal('matchMedia', () => ({
    get matches() {
      return reduced;
    },
    addEventListener: (_: string, listener: () => void) => {
      mediaListener = listener;
    },
    removeEventListener: () => {
      mediaListener = null;
    },
  }));
  Object.defineProperty(HTMLCanvasElement.prototype, 'transferControlToOffscreen', {
    configurable: true,
    value: () => ({}),
  });
  vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() =>
    visible ? 'visible' : 'hidden',
  );
  vi.spyOn(document, 'hasFocus').mockImplementation(() => focused);
  parent = document.body.appendChild(document.createElement('div'));
  Object.defineProperty(parent, 'clientWidth', { configurable: true, value: 1440 });
  Object.defineProperty(parent, 'clientHeight', { configurable: true, value: 900 });
});
afterEach(() => {
  parent.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const asks = (reduceMotion: boolean) =>
  setMotionSettings({ animations: reduceMotion ? false : null });
const mount = (reduceMotion = false) => {
  asks(reduceMotion);
  return mountScene(parent, 'liquid-night', { options: { colour: 'violet' } });
};
const worker = () => FakeWorker.all.at(-1) as FakeWorker;
const visibility = (to: boolean) => {
  visible = to;
  document.dispatchEvent(new Event('visibilitychange'));
  vi.advanceTimersByTime(0);
};
const focus = (to: boolean) => {
  focused = to;
  window.dispatchEvent(new Event(to ? 'focus' : 'blur'));
  vi.advanceTimersByTime(0);
};

describe('starting', () => {
  it('hands a half-size canvas to its own worker', () => {
    mount();
    expect(worker().url).toBe('/scene.worker.js');
    expect(worker().last('start')).toMatchObject({
      themeId: 'liquid-night',
      state: { options: { colour: 'violet' }, still: false },
      width: 720,
      height: 450,
      running: true,
    });
    expect(parent.querySelectorAll('canvas')).toHaveLength(1);
    expect(parent.dataset.scene).toBe('starting');
    worker().say({ type: 'drawn' });
    expect(parent.dataset.scene).toBe('drawn');
  });

  it.each([
    ['the setting', true, false],
    ['the system', false, true],
  ])('is still when %s asks for less motion', (_, setting, system) => {
    reduced = system;
    mount(setting);
    expect(worker().last('start')?.state.still).toBe(true);
  });

  it('follows the system and the settings afterwards', () => {
    const handle = mount();
    reduced = true;
    mediaListener?.();
    expect(worker().last('state')?.state.still).toBe(true);
    reduced = false;
    mediaListener?.();
    expect(worker().last('state')?.state.still).toBe(false);
    handle.update({ options: { colour: 'ember' } });
    asks(true);
    expect(worker().last('state')?.state).toEqual({ options: { colour: 'ember' }, still: true });
    const count = worker().sent.length;
    handle.update({ options: { colour: 'ember' } });
    expect(worker().sent.length).toBe(count);
  });

  it('passes on a new size', () => {
    mount();
    Object.defineProperty(parent, 'clientWidth', { configurable: true, value: 901 });
    resized?.();
    expect(worker().last('resize')).toEqual({ type: 'resize', width: 451, height: 450 });
  });
});

describe('pausing', () => {
  it('runs only while the page is shown and the window focused', () => {
    mount();
    visibility(false);
    expect(worker().last('run')?.running).toBe(false);
    visibility(true);
    expect(worker().last('run')?.running).toBe(true);
    focus(false);
    expect(worker().last('run')?.running).toBe(false);
    focus(true);
    expect(worker().last('run')?.running).toBe(true);
  });

  it('tells an unfocused window from a hidden page', () => {
    focused = false;
    mount();
    expect(worker().last('start')).toMatchObject({ running: false, visible: true });
    visibility(false);
    expect(worker().last('run')).toEqual({ type: 'run', running: false, visible: false });
    visibility(true);
    expect(worker().last('run')).toEqual({ type: 'run', running: false, visible: true });
  });

  it('notices the app losing focus while a frame inside it has it', () => {
    mount();
    const frame = document.body.appendChild(document.createElement('iframe'));
    frame.focus();
    window.dispatchEvent(new Event('blur'));
    vi.advanceTimersByTime(0);
    expect(worker().last('run')).toBeUndefined();
    // The top window hears nothing more when the focus leaves from inside a frame.
    focused = false;
    vi.advanceTimersByTime(1000);
    expect(worker().last('run')?.running).toBe(false);
    frame.remove();
  });
});

describe('fallback', () => {
  const off = (lost = false) => ({ type: 'off', reason: 'no WebGL2', lost });

  it.each(['OffscreenCanvas', 'Worker'])(
    'draws nothing without %s, and says so once',
    (missing) => {
      vi.stubGlobal(missing, undefined);
      const handle = mount();
      expect(parent.children).toHaveLength(0);
      expect(parent.dataset.scene).toBe('off');
      expect(warn).toHaveBeenCalledTimes(1);
      handle.update({ options: {} });
      handle.dispose();
    },
  );

  it('removes canvas and worker when the worker gives up', () => {
    mount();
    worker().say(off());
    expect(parent.children).toHaveLength(0);
    expect(worker().terminated).toBe(true);
    expect(parent.dataset.scene).toBe('off');
    visibility(false);
    visibility(true);
    expect(FakeWorker.all).toHaveLength(1);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('does the same when the worker does not load', () => {
    mount();
    const preventDefault = vi.fn();
    worker().onerror?.({ preventDefault });
    expect(preventDefault).toHaveBeenCalled();
    expect(worker().terminated).toBe(true);
    expect(parent.children).toHaveLength(0);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('tries a lost context once more when the page is shown again', () => {
    mount();
    worker().say(off(true));
    expect(FakeWorker.all).toHaveLength(1);
    visibility(false);
    visibility(true);
    expect(FakeWorker.all).toHaveLength(2);
    expect(parent.querySelectorAll('canvas')).toHaveLength(1);
    worker().say(off(true));
    visibility(false);
    visibility(true);
    expect(FakeWorker.all).toHaveLength(2);
    expect(warn).toHaveBeenCalledTimes(1);
  });
});

it('leaves nothing behind after ten mounts', () => {
  const remove = vi.spyOn(document, 'removeEventListener');
  for (let i = 0; i < 10; i++) mount().dispose();
  expect(parent.children).toHaveLength(0);
  expect(disconnect).toHaveBeenCalledTimes(10);
  expect(remove).toHaveBeenCalledTimes(10);
  expect(FakeWorker.all.every((w) => w.last('dispose'))).toBe(true);
  // A worker closes itself; one too stuck to hear is stopped from here.
  vi.advanceTimersByTime(1000);
  expect(FakeWorker.all.every((w) => w.terminated)).toBe(true);
  expect(vi.getTimerCount()).toBe(0);
  visibility(false);
  expect(worker().last('run')).toBeUndefined();
});
