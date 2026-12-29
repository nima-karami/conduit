/**
 * Full-rate drawing for windows the suite never shows. Chromium drops a window that has never been
 * shown to about one frame a second once a CSS animation runs in it, whatever
 * `backgroundThrottling` says, and the app always has one running. Playwright waits for frames
 * before each action, so every click then costs about 2 s. A user's window has been shown, which
 * ends the throttling for good, but a test must not flash one. A frame subscription makes it draw.
 * A DevTools screencast does too, but on a still page every second clipped screenshot then waited
 * for a frame that never came.
 *
 * It runs from the main process: there it outlives a reload, where a Playwright CDP session ends
 * with its page. It must not be live when a renderer dies, so a scenario crashes one only through
 * `crashRenderer`.
 */
import { evaluateMain, patchMain } from './main-process-patch.mjs';

/** Draw every window `app` has or opens. Web tabs draw at the rate of the window holding them. */
export function drawHiddenWindows(app) {
  return patchMain(app, ({ app: host, BrowserWindow }) => {
    const drawing = new Set();
    const pending = new Map();
    const draw = (webContents) => {
      // Only the changed area is copied to this process, and nothing while the page is still.
      webContents.beginFrameSubscription(true, () => {});
      drawing.add(webContents);
    };
    const drawOnce = (webContents, event) => {
      const onEvent = () => {
        pending.delete(webContents);
        draw(webContents);
      };
      pending.set(webContents, () => webContents.off(event, onEvent));
      webContents.once(event, onEvent);
    };
    const forgetWhenDestroyed = (webContents) =>
      webContents.once('destroyed', () => {
        drawing.delete(webContents);
        pending.delete(webContents);
      });
    // A subscription taken before the first navigation has no frames to subscribe to.
    const onCreated = (_event, { webContents }) => {
      forgetWhenDestroyed(webContents);
      drawOnce(webContents, 'did-start-navigation');
    };
    for (const { webContents } of BrowserWindow.getAllWindows()) {
      forgetWhenDestroyed(webContents);
      draw(webContents);
    }
    host.on('browser-window-created', onCreated);
    globalThis.__pauseDrawingForCrash = (webContents) => {
      if (!drawing.delete(webContents)) return;
      webContents.endFrameSubscription();
      // Not did-start-navigation: the dead renderer is still the window's current one then.
      drawOnce(webContents, 'did-navigate');
    };
    globalThis.__probeHiddenFrames = async (hostContents, animatedContents, probe) => {
      if (!drawing.has(hostContents)) throw new Error('No frame subscription for probe window');
      const greenChannel = async (painted) => {
        const rect = { x: 4, y: 4, width: 1, height: 1 };
        const deadline = performance.now() + probe.captureWithinMs;
        let green;
        do {
          // A copy can still be the previous frame, especially after a renderer replacement.
          const image = await hostContents.capturePage(rect, { stayHidden: true });
          green = image.toBitmap().at(1);
          if (green !== undefined && painted(green)) return green;
        } while (performance.now() < deadline);
        return green;
      };
      const before = await greenChannel(() => true);
      // Pick a contrasting target for app chrome and light guest pages without relying on their
      // first captured frame to have painted the newly inserted fixture.
      const light = before < 128;
      await animatedContents.executeJavaScript(probe.install);
      try {
        const tookMs = await animatedContents.executeJavaScript(`(${probe.measure})(${light})`);
        const after = await greenChannel((value) =>
          light ? value >= probe.greenGreenMin : value <= probe.redGreenMax,
        );
        return { tookMs, before, after };
      } finally {
        if (!animatedContents.isDestroyed()) {
          await animatedContents.executeJavaScript(
            'document.getElementById("__frame_probe")?.remove()',
          );
        }
      }
    };
    globalThis.__stopDrawingHidden = () => {
      host.off('browser-window-created', onCreated);
      for (const cancel of pending.values()) cancel();
      pending.clear();
      for (const contents of drawing) contents.endFrameSubscription();
      drawing.clear();
    };
  });
}

/**
 * Crash a window's renderer. A frame subscription that is live when its renderer dies can take
 * Electron's main process down with an access violation (7 of 40 on Windows runners, run
 * 50717338893; none of 40 without one, run 50720619634), so drawing stops first and resumes on the
 * page that replaces it.
 * @returns {Promise<number>} the OS process id of the renderer that was crashed
 */
export function crashRenderer(app, index = 0) {
  return evaluateMain(
    app,
    ({ BrowserWindow }, index) => {
      const windows = BrowserWindow.getAllWindows().sort((a, b) => a.id - b.id);
      const { webContents } = windows[index];
      const pid = webContents.getOSProcessId();
      globalThis.__pauseDrawingForCrash?.(webContents);
      webContents.forcefullyCrashRenderer();
      return pid;
    },
    index,
  );
}

/** End the frame subscriptions. Safe on an app that has gone, never started them, or was stopped before. */
export async function stopDrawingHidden(app) {
  await evaluateMain(app, () => {
    globalThis.__stopDrawingHidden?.();
    globalThis.__stopDrawingHidden = undefined;
  }).catch(() => {
    /* the app has already gone, and its subscriptions with it */
  });
}

/**
 * Wait until the graphics card is through with the first picture that has the app in it. Before that
 * no frame says anything about throttling: a Mac that has never run this Electron first compiles the
 * shaders of the whole page, and draws nothing meanwhile (up to 5 s on a runner, run 52597111722).
 * Reading a pixel of a canvas waits for all that the page sent before. `capturePage` would too, but
 * it counts as showing the window, and that ends the throttling the check looks for (run 52607852821).
 */
export async function firstPicture(page, timeout) {
  await page.locator('#root > *').first().waitFor({ state: 'attached', timeout });
  const drawn = page.evaluate(async () => {
    const frame = () => new Promise(requestAnimationFrame);
    // The second frame comes once the first is on its way to the card.
    await frame();
    await frame();
    const gl = document.createElement('canvas').getContext('webgl2');
    gl?.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
    gl?.getExtension('WEBGL_lose_context')?.loseContext();
  });
  // A window that never draws must reach the check after this, which says so.
  let late;
  await Promise.race([
    drawn,
    new Promise((resolve) => {
      late = setTimeout(resolve, timeout);
    }),
  ]).finally(() => clearTimeout(late));
  drawn.catch(() => {});
}

const LAUNCH_FRAMES = 10;
/** Keep the startup check independent of how many frames the GPU can copy while the app loads. */
const LAUNCH_FRAMES_WITHIN_MS = 5000;

/**
 * Playwright needs renderer frames to drive the app. This launch check still
 * runs an animation of its own, since only a running one throttles a hidden window and a
 * scenario may have disabled its backdrop.
 */
export const launchFramesProbe = `new Promise((resolve) => {
  const spark = document.createElement('div');
  spark.setAttribute('aria-hidden', 'true');
  spark.style.cssText = 'position:fixed;left:0;top:0;width:1px;height:1px;pointer-events:none';
  document.body.append(spark);
  spark.animate([{ opacity: 1 }, { opacity: 0.5 }], { duration: 1000, iterations: Infinity });
  const done = (took) => {
    spark.remove();
    resolve(took);
  };
  const start = performance.now();
  const timer = setTimeout(() => done(null), ${LAUNCH_FRAMES_WITHIN_MS});
  let left = ${LAUNCH_FRAMES};
  const frame = () => {
    if (left-- > 0) return requestAnimationFrame(frame);
    clearTimeout(timer);
    done(Math.round(performance.now() - start));
  };
  requestAnimationFrame(frame);
})`;

/** @returns {number} how long the frames took, in ms */
export function assertLaunchDraws(tookMs, what) {
  if (tookMs === null) {
    throw new Error(
      `${what} returned fewer than ${LAUNCH_FRAMES} renderer frames in ${LAUNCH_FRAMES_WITHIN_MS} ms: hidden windows are throttled again (test/e2e/hidden-window-frames.mjs)`,
    );
  }
  return tookMs;
}

const FRAMES = 10;
// Time the renderer independently of the runner's asynchronous compositor-copy delivery.
// A throttled window draws once a second and needs about ten; one stall of the runner is far less.
const FRAMES_WITHIN_MS = 3000;

export const framesProbe = {
  captureWithinMs: FRAMES_WITHIN_MS,
  redGreenMax: 32,
  greenGreenMin: 224,
  install: `(() => {
    const spark = document.createElement('div');
    spark.id = '__frame_probe';
    spark.setAttribute('aria-hidden', 'true');
    spark.style.cssText = 'position:fixed;left:0;top:0;width:16px;height:16px;z-index:2147483647;pointer-events:none;background:#f00000';
    document.body.append(spark);
    // Keep the window producing content while both pixel observations are taken.
    spark.animate([{ transform: 'translateX(0)' }, { transform: 'translateX(1px)' }], {
      duration: 1000, iterations: Infinity, direction: 'alternate',
    });
  })()`,
  measure: `(light) => new Promise((resolve) => {
    const spark = document.getElementById('__frame_probe');
    let start;
    let remaining = ${FRAMES};
    let done = false;
    const finish = (took) => {
      done = true;
      spark.style.backgroundColor = light ? '#00ff00' : '#f00000';
      resolve(took);
    };
    const timer = setTimeout(() => finish(null), ${FRAMES_WITHIN_MS});
    const frame = (now) => {
      if (done) return;
      if (start === undefined) start = now;
      else if (--remaining === 0) {
        clearTimeout(timer);
        finish(Math.round(now - start));
        return;
      }
      requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  })`,
};

export function probeWindowFrames(app, index = 0) {
  return evaluateMain(
    app,
    ({ BrowserWindow }, { index, probe }) => {
      const windows = BrowserWindow.getAllWindows().sort((a, b) => a.id - b.id);
      const { webContents } = windows[index];
      return globalThis.__probeHiddenFrames(webContents, webContents, probe);
    },
    { index, probe: framesProbe },
  );
}

/** @returns {number} the ten-frame span, after confirming the renderer reached the compositor */
export function assertDraws({ tookMs, before, after }, what) {
  if (tookMs === null) {
    throw new Error(`${what} did not animate ${FRAMES} frames within ${FRAMES_WITHIN_MS} ms`);
  }
  if (
    before === undefined ||
    after === undefined ||
    (before < 128 ? after < framesProbe.greenGreenMin : after > framesProbe.redGreenMax)
  ) {
    throw new Error(
      `${what} did not paint a contrasting probe pixel (green channel ${before} → ${after})`,
    );
  }
  return tookMs;
}

/**
 * Keep the overlay's composited backdrop while isolating it from decorative motion. In software
 * rendering, anything moving under a blurred backdrop takes every core in the GPU process, which
 * outranks the test and the app's main process: a message the page already had then reaches the test
 * seconds late (up to 13 s on Windows runners, run 50751034273). A working agent's mark or a spinner
 * is enough, and a shell shows one just after it starts.
 */
export async function pauseOverlaySpinners(page) {
  // The app's own still poses, so nothing that reads as working stops reading as working.
  await page.emulateMedia({ reducedMotion: 'reduce' });
}
