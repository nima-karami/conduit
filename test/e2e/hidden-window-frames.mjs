/**
 * Full-rate drawing for windows the suite never shows. Chromium drops a window that has never been
 * shown to about one frame a second once a CSS animation runs in it, whatever
 * `backgroundThrottling` says, and the app always has one running. Playwright waits for frames
 * before each action, so every click then costs about 2 s. A user's window has been shown, which
 * ends the throttling for good, but a test must not flash one. A frame subscription makes it draw.
 * A DevTools screencast does too, but on a still page every second clipped screenshot then waited
 * for a frame that never came.
 *
 * It runs from the main process: there it outlives a reload and a renderer crash, where a Playwright
 * CDP session ends with its page.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { patchMain } from './main-process-patch.mjs';

/** Draw every window `app` has or opens. Web tabs draw at the rate of the window holding them. */
export function drawHiddenWindows(app) {
  return patchMain(app, ({ app: host, BrowserWindow }) => {
    const drawing = new Set();
    const draw = (win) => {
      const { webContents } = win;
      // Only the changed area is copied to this process, and nothing while the page is still.
      webContents.beginFrameSubscription(true, () => {});
      drawing.add(webContents);
      webContents.once('destroyed', () => drawing.delete(webContents));
    };
    // A subscription taken before the first navigation has no frames to subscribe to.
    const onCreated = (_event, win) =>
      win.webContents.once('did-start-navigation', () => draw(win));
    for (const win of BrowserWindow.getAllWindows()) draw(win);
    host.on('browser-window-created', onCreated);
    globalThis.__stopDrawingHidden = () => {
      host.off('browser-window-created', onCreated);
      for (const webContents of drawing) webContents.endFrameSubscription();
      drawing.clear();
    };
  });
}

/** End the frame subscriptions. Safe on an app that has gone, never started them, or was stopped before. */
export async function stopDrawingHidden(app) {
  await app
    .evaluate(() => {
      globalThis.__stopDrawingHidden?.();
      globalThis.__stopDrawingHidden = undefined;
    })
    .catch(() => {
      /* the app has already gone, and its subscriptions with it */
    });
}

const FRAMES = 10;
/** A throttled window takes about 7 s over FRAMES; a drawing one, well under a second. */
const FRAMES_WITHIN_MS = 5000;

/**
 * In the page: how long FRAMES animation frames took, or null when they outlasted the limit. It
 * runs an animation of its own throughout, since only a running one throttles a hidden window and a
 * page with its background off may have none.
 */
export const framesProbe = `new Promise((resolve) => {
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
  const timer = setTimeout(() => done(null), ${FRAMES_WITHIN_MS});
  let left = ${FRAMES};
  const frame = () => {
    if (left-- > 0) return requestAnimationFrame(frame);
    clearTimeout(timer);
    done(Math.round(performance.now() - start));
  };
  requestAnimationFrame(frame);
})`;

/** @returns {number} how long the frames took, in ms */
export function assertDraws(tookMs, what) {
  if (tookMs === null) {
    throw new Error(
      `${what} drew fewer than ${FRAMES} frames in ${FRAMES_WITHIN_MS} ms: hidden windows are throttled again (test/e2e/hidden-window-frames.mjs)`,
    );
  }
  return tookMs;
}

/**
 * Whether the decorative background should be turned off in this profile. Drawn at full rate in
 * software, as on the runners, the default aurora takes most of a core in the GPU process and page
 * loads stall for 20 s and more; with no background they take their usual 3-4 s (measured on
 * Windows runners, run 50671924822). A scenario keeps the default by passing
 * `defaultBackground: true`, or any background by writing it into its profile's settings.json.
 * Screenshots taken for the screens ledger (CONDUIT_E2E_SHOTS) keep the default, as users see it.
 * @param {string} userDataDir
 */
export function backgroundToStill(userDataDir) {
  if (process.env.CONDUIT_E2E_SHOTS) return false;
  const file = join(userDataDir, 'settings.json');
  if (!existsSync(file)) return true;
  try {
    return !('background' in (JSON.parse(readFileSync(file, 'utf8'))?.settings ?? {}));
  } catch {
    return true;
  }
}

/**
 * Turn the background off through the app's own settings message once it has started. Written into
 * settings.json before the launch instead, a fresh profile would look like an upgraded install and
 * get the release-notes toast.
 */
export async function stillBackground(page) {
  await page.waitForFunction(() => !!window.agentDeck);
  await page.evaluate(() =>
    window.agentDeck.post({
      type: 'updateSettings',
      settings: { ...window.agentDeck.initialSettings, background: 'none' },
    }),
  );
  await page.waitForFunction(() => document.documentElement.dataset.background === 'none');
}
