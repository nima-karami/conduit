import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FromScene, SceneFactory, SceneState, ToScene } from './scene';
import { createSceneRunner } from './scene-runner';

const state: SceneState = { options: {}, still: false };
const focused: ToScene = { type: 'run', running: true, visible: true };
const unfocused: ToScene = { type: 'run', running: false, visible: true };
const hidden: ToScene = { type: 'run', running: false, visible: false };

function setup({ renderer = 'ANGLE (NVIDIA GeForce)', webgl = true, factoryError = '' } = {}) {
  const drawn: number[] = [];
  const sizes: [number, number][] = [];
  const scene = {
    resize: vi.fn((w: number, h: number) => void sizes.push([w, h])),
    draw: vi.fn((seconds: number) => void drawn.push(seconds)),
    update: vi.fn(),
    settled: vi.fn(() => true),
    dispose: vi.fn(),
  };
  const factory = vi.fn<SceneFactory>(() => {
    if (factoryError) throw new Error(factoryError);
    return scene;
  });
  const loseContext = vi.fn();
  const gl = {
    RENDERER: 1,
    getExtension: (name: string) =>
      name === 'WEBGL_debug_renderer_info' ? { UNMASKED_RENDERER_WEBGL: 2 } : { loseContext },
    getParameter: (key: number) => (key === 2 ? renderer : 'WebKit WebGL'),
  };
  const canvas = Object.assign(new EventTarget(), {
    width: 300,
    height: 150,
    getContext: vi.fn(() => (webgl ? gl : null)),
  });
  const posted: FromScene[] = [];
  const port = { post: (m: FromScene) => void posted.push(m), close: vi.fn() };
  const send = createSceneRunner({ 'liquid-night': factory }, port);
  const start = (over: Partial<Extract<ToScene, { type: 'start' }>> = {}) =>
    send({
      type: 'start',
      canvas: canvas as unknown as OffscreenCanvas,
      themeId: 'liquid-night',
      state,
      width: 720,
      height: 450,
      running: true,
      visible: true,
      ...over,
    });
  return { send, start, scene, canvas, factory, posted, port, drawn, sizes, loseContext };
}

beforeEach(() => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] }));
afterEach(() => vi.useRealTimers());
const run = (ms: number) => vi.advanceTimersByTime(ms);

describe('frames', () => {
  it('draws at once, then at most 30 times a second', () => {
    const t = setup();
    t.start();
    run(0);
    expect(t.drawn).toEqual([0]);
    expect(t.canvas).toMatchObject({ width: 720, height: 450 });
    expect(t.posted).toEqual([{ type: 'drawn' }]);
    run(1000);
    expect(t.drawn.length - 1).toBeGreaterThanOrEqual(28);
    expect(t.drawn.length - 1).toBeLessThanOrEqual(30);
    expect(t.drawn.at(-1)).toBeCloseTo(1, 1);
  });

  it('draws nothing while paused, and resumes where it was', () => {
    const t = setup();
    t.start();
    run(500);
    t.send(hidden);
    const count = t.drawn.length;
    const last = t.drawn.at(-1) as number;
    run(60_000);
    expect(t.drawn.length).toBe(count);
    expect(vi.getTimerCount()).toBe(0);
    t.send(focused);
    run(0);
    expect(t.drawn.at(-1)).toBe(last);
    run(100);
    expect((t.drawn.at(-1) as number) - last).toBeLessThan(0.15);
  });

  it('does not jump ahead after a stalled timer', () => {
    const t = setup();
    t.start();
    run(0);
    vi.setSystemTime(Date.now() + 1);
    const spy = vi.spyOn(performance, 'now').mockReturnValue(performance.now() + 3_600_000);
    vi.advanceTimersToNextTimer();
    spy.mockRestore();
    expect(t.drawn.at(-1)).toBeLessThanOrEqual(0.1);
  });

  it('draws nothing at all while hidden, and one frame once it is seen', () => {
    const t = setup();
    t.start({ running: false, visible: false });
    t.send({ type: 'resize', width: 100, height: 50 });
    t.send({ type: 'state', state: { options: { colour: 'ember' }, still: false } });
    run(10_000);
    expect(t.drawn).toEqual([]);
    t.send(unfocused);
    run(10_000);
    expect(t.drawn).toEqual([0]);
  });

  it('draws one still frame, and one more for each change', () => {
    const t = setup();
    t.start({ state: { options: {}, still: true } });
    run(10_000);
    expect(t.drawn).toEqual([0]);
    t.send({ type: 'state', state: { options: { colour: 'ember' }, still: true } });
    run(10_000);
    expect(t.scene.update).toHaveBeenLastCalledWith({ options: { colour: 'ember' }, still: true });
    expect(t.drawn).toEqual([0, 0]);
    t.send({ type: 'resize', width: 100, height: 50 });
    run(10_000);
    expect(t.drawn).toEqual([0, 0, 0]);
    t.send(hidden);
    t.send(focused);
    run(10_000);
    expect(t.drawn.length).toBe(3);
  });

  it("shows the scene's chosen moment while still, and goes on from where it was", () => {
    const t = setup();
    t.start();
    run(1000);
    t.send({ type: 'state', state: { options: {}, still: true } });
    run(5000);
    expect(t.drawn.at(-1)).toBe(0);
    const held = t.drawn.at(-2) as number;
    expect(held).toBeGreaterThan(0.9);
    t.send({ type: 'state', state });
    run(0);
    run(30);
    expect((t.drawn.at(-1) as number) - held).toBeLessThan(0.1);
  });

  it('leaves the canvas alone until it draws again', () => {
    const t = setup();
    t.start();
    run(100);
    t.send(hidden);
    t.send({ type: 'resize', width: 10, height: 20 });
    // Setting a canvas size clears it, and nothing would repaint it before the resume.
    expect(t.canvas).toMatchObject({ width: 720, height: 450 });
    t.send(focused);
    run(50);
    expect(t.canvas).toMatchObject({ width: 10, height: 20 });
    expect(t.sizes.at(-1)).toEqual([10, 20]);
  });
});

describe('visible but unfocused', () => {
  const start = () => {
    const t = setup();
    t.start({ running: false });
    run(10_000);
    return t;
  };

  it('draws exactly one frame at the start', () => {
    const t = start();
    // The size observer reports once on its own, with the size the start already had.
    t.send({ type: 'resize', width: 720, height: 450 });
    run(10_000);
    expect(t.drawn).toEqual([0]);
    expect(t.posted).toEqual([{ type: 'drawn' }]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('draws one frame at the new size', () => {
    const t = start();
    t.send({ type: 'resize', width: 900, height: 500 });
    run(10_000);
    expect(t.drawn).toEqual([0, 0]);
    expect(t.canvas).toMatchObject({ width: 900, height: 500 });
  });

  it('draws one frame in a new colour, without easing', () => {
    const t = start();
    t.send({ type: 'state', state: { options: { colour: 'ember' }, still: false } });
    run(10_000);
    expect(t.drawn).toEqual([0, 0]);
    expect(t.scene.update).toHaveBeenLastCalledWith({ options: { colour: 'ember' }, still: true });
  });

  it('restores animated state when focus returns after a background switch', () => {
    const t = start();
    const next = { options: { background: 'mist', colour: 'dusk' }, still: false };
    t.send({ type: 'state', state: next });
    run(100);
    expect(t.drawn).toEqual([0, 0]);
    expect(t.scene.update).toHaveBeenLastCalledWith({ ...next, still: true });

    t.send(focused);
    run(100);
    expect(t.scene.update).toHaveBeenLastCalledWith(next);
    expect(t.drawn.at(-1)).toBeGreaterThan(0);
  });

  it('draws a hidden background change whole before resuming animation', () => {
    const t = setup();
    t.start();
    run(100);
    const before = t.scene.draw.mock.calls.length;
    t.send(hidden);
    const next = { options: { background: 'mist', colour: 'dusk' }, still: false };
    t.send({ type: 'state', state: next });
    run(100);
    expect(t.scene.draw).toHaveBeenCalledTimes(before);
    t.send(focused);
    run(0);
    const calls = t.scene.update.mock.invocationCallOrder;
    const firstVisible = t.scene.draw.mock.invocationCallOrder[before];
    expect(t.scene.update.mock.calls.slice(-2)).toEqual([[{ ...next, still: true }], [next]]);
    expect(calls.at(-2)).toBeLessThan(firstVisible);
    expect(calls.at(-1)).toBeGreaterThan(firstVisible);
  });

  it('finishes a change that had no frame yet when the focus left', () => {
    const t = setup();
    t.start();
    run(100);
    t.send({ type: 'state', state: { options: { colour: 'ember' }, still: false } });
    t.send(unfocused);
    const count = t.drawn.length;
    run(10_000);
    expect(t.drawn.length).toBe(count + 1);
    expect(t.scene.update).toHaveBeenLastCalledWith({ options: { colour: 'ember' }, still: true });
  });

  it('finishes what a scene was in the middle of', () => {
    const t = setup();
    t.start();
    run(100);
    const count = t.drawn.length;
    t.scene.settled.mockReturnValue(false);
    t.send(unfocused);
    t.scene.settled.mockReturnValue(true);
    run(10_000);
    expect(t.drawn.length).toBe(count + 1);
    expect(t.scene.update).toHaveBeenLastCalledWith({ options: {}, still: true });
  });

  it('keeps its picture when nothing is new', () => {
    const t = setup();
    t.start();
    run(100);
    const count = t.drawn.length;
    t.send(unfocused);
    run(10_000);
    t.send(hidden);
    t.send(unfocused);
    run(10_000);
    expect(t.drawn.length).toBe(count);
  });
});

describe('fallback', () => {
  it.each([
    ['there is no WebGL2', { webgl: false }, /WebGL2/],
    ['the renderer is software', { renderer: 'Google SwiftShader' }, /software/],
    ['the renderer is llvmpipe', { renderer: 'llvmpipe (LLVM 19)' }, /software/],
    [
      'the renderer is Windows’ own',
      {
        renderer:
          'ANGLE (Microsoft, Microsoft Basic Render Driver (0x0000008C) Direct3D11 vs_5_0 ps_5_0, D3D11)',
      },
      /software/,
    ],
    ['the scene fails to compile', { factoryError: 'bad shader' }, /bad shader/],
  ])('turns itself off when %s', (_, options, reason) => {
    const t = setup(options);
    t.start();
    run(1000);
    expect(t.drawn).toEqual([]);
    expect(t.posted).toEqual([{ type: 'off', reason: expect.stringMatching(reason), lost: false }]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('asks the browser to refuse a slow context', () => {
    const t = setup();
    t.start();
    expect(t.canvas.getContext).toHaveBeenCalledWith(
      'webgl2',
      expect.objectContaining({ failIfMajorPerformanceCaveat: true }),
    );
  });

  it('reports a lost context once and stops', () => {
    const t = setup();
    t.start();
    run(100);
    t.canvas.dispatchEvent(new Event('webglcontextlost'));
    const count = t.drawn.length;
    run(1000);
    t.send(focused);
    run(1000);
    expect(t.drawn.length).toBe(count);
    expect(t.posted.at(-1)).toEqual({ type: 'off', reason: 'context lost', lost: true });
  });

  it('turns itself off when a frame throws', () => {
    const t = setup();
    t.scene.draw.mockImplementation(() => {
      throw new Error('broken frame');
    });
    t.start();
    run(1000);
    expect(t.scene.draw).toHaveBeenCalledTimes(1);
    expect(t.posted).toEqual([{ type: 'off', reason: 'broken frame', lost: false }]);
  });
});

it('disposes the scene, gives up the context and closes', () => {
  const t = setup();
  t.start();
  run(100);
  t.send({ type: 'dispose' });
  expect(t.scene.dispose).toHaveBeenCalledOnce();
  expect(t.loseContext).toHaveBeenCalledOnce();
  expect(t.port.close).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
  t.canvas.dispatchEvent(new Event('webglcontextlost'));
  expect(t.posted).toEqual([{ type: 'drawn' }]);
});
