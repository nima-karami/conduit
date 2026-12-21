import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
// @ts-expect-error plain .mjs harness module, no declarations
import * as hiddenFrames from '../e2e/hidden-window-frames.mjs';

const { assertDraws, drawHiddenWindows, framesProbe, stopDrawingHidden } = hiddenFrames;

function windowFixture() {
  const contents = Object.assign(new EventEmitter(), {
    beginFrameSubscription: vi.fn((_dirtyOnly: boolean, _listener: () => void) => {}),
    endFrameSubscription: vi.fn(),
    executeJavaScript: vi.fn<() => Promise<number | null | undefined>>(),
    capturePage: vi.fn(),
    isDestroyed: () => false,
  });
  return { webContents: contents };
}

function appFixture(windows = [windowFixture()]) {
  const host = new EventEmitter();
  const electron = { app: host, BrowserWindow: { getAllWindows: () => windows } };
  return {
    electron,
    evaluate: async (fn: () => unknown) => fn(),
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
