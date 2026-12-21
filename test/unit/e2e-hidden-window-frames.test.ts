import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
// @ts-expect-error plain .mjs harness module, no declarations
import * as hiddenFrames from '../e2e/hidden-window-frames.mjs';

const { assertDraws, crashRenderer, drawHiddenWindows, framesProbe, stopDrawingHidden } =
  hiddenFrames;

function windowFixture() {
  const contents = Object.assign(new EventEmitter(), {
    beginFrameSubscription: vi.fn((_dirtyOnly: boolean, _listener: () => void) => {}),
    endFrameSubscription: vi.fn(),
    executeJavaScript: vi.fn<() => Promise<number | null | undefined>>(),
    capturePage: vi.fn(),
    isDestroyed: () => false,
    getOSProcessId: () => 42,
    forcefullyCrashRenderer: vi.fn(),
  });
  return { id: 1, webContents: contents };
}

function appFixture(windows = [windowFixture()]) {
  const host = new EventEmitter();
  const electron = { app: host, BrowserWindow: { getAllWindows: () => windows } };
  return {
    electron,
    evaluate: async (fn: (host: typeof electron, arg: unknown) => unknown, arg?: unknown) =>
      fn(electron, arg),
    evaluateHandle: async (
      fn: (host: typeof electron, arg: unknown) => Promise<unknown>,
      arg: unknown,
    ) => {
      await fn(electron, arg);
      return { dispose: async () => {} };
    },
  };
}

type Probe = (host: unknown, animated: unknown, probe: unknown) => Promise<unknown>;

describe('hidden window frame subscriptions', () => {
  it('removes a newly created window’s pending subscription when drawing stops', async () => {
    const app = appFixture([]);
    await drawHiddenWindows(app);
    const window = windowFixture();
    app.electron.app.emit('browser-window-created', {}, window);
    expect(window.webContents.listenerCount('did-start-navigation')).toBe(1);
    await stopDrawingHidden(app);
    window.webContents.emit('did-start-navigation');
    expect(window.webContents.beginFrameSubscription).not.toHaveBeenCalled();
  });

  it('has no subscription while a renderer crashes, and draws the page that replaces it', async () => {
    const window = windowFixture();
    const { beginFrameSubscription, endFrameSubscription, forcefullyCrashRenderer } =
      window.webContents;
    const app = appFixture([window]);
    await drawHiddenWindows(app);
    expect(await crashRenderer(app)).toBe(42);
    expect(endFrameSubscription.mock.invocationCallOrder[0]).toBeLessThan(
      forcefullyCrashRenderer.mock.invocationCallOrder[0] as number,
    );
    window.webContents.emit('did-start-navigation');
    expect(beginFrameSubscription).toHaveBeenCalledTimes(1);
    window.webContents.emit('did-navigate');
    expect(beginFrameSubscription).toHaveBeenCalledTimes(2);
    await stopDrawingHidden(app);
    expect(endFrameSubscription).toHaveBeenCalledTimes(2);
  });

  it('requires fast renderer frames and a changed pixel in the compositor output', async () => {
    const window = windowFixture();
    const app = appFixture([window]);
    await drawHiddenWindows(app);
    try {
      const probe = Reflect.get(globalThis, '__probeHiddenFrames') as Probe;
      const contents = window.webContents;
      const sample = (green: number) => ({ toBitmap: () => Buffer.from([0, green, 0, 255]) });
      const draw = async (time: number | null, firstGreen: number, finalGreen: number) => {
        contents.executeJavaScript
          .mockReset()
          .mockResolvedValueOnce(undefined)
          .mockResolvedValueOnce(time);
        contents.capturePage
          .mockReset()
          .mockResolvedValueOnce(sample(firstGreen))
          .mockResolvedValueOnce(sample(finalGreen));
        const result = await probe(contents, contents, { ...framesProbe, captureWithinMs: 0 });
        return () => assertDraws(result, 'the fixture');
      };
      expect(await draw(null, 40, 255)).toThrow(/did not animate 10 frames/);
      expect(await draw(160, 40, 40)).toThrow(/did not paint a contrasting probe pixel/);
      expect((await draw(160, 40, 255))()).toBe(160);
      expect((await draw(160, 255, 0))()).toBe(160);
    } finally {
      await stopDrawingHidden(app);
    }
  });
});
