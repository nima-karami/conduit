/**
 * Every window the suite drives draws at a normal rate, though none is ever shown
 * (hidden-window-frames.mjs). The harness checks the first window at each launch; this covers what
 * comes later: a reload, a second window, a web tab inside one, and a renderer that crashed and came
 * back.
 *
 * Asked from the main process, because Playwright's page dies with the crashed renderer.
 */

import { assert, pollUntil, runScenario } from './harness.mjs';
import { assertDraws, framesProbe, probeWindowFrames } from './hidden-window-frames.mjs';
import { patchMain } from './main-process-patch.mjs';

const PAGE = 'data:text/html,<p>a page in a web tab</p>';

runScenario(
  'hidden-window-frames',
  async ({ app, page, log }) => {
    const draws = async (what, index) => {
      const took = await probeWindowFrames(app, index);
      log(`${what}: 10 frames in ${assertDraws(took, what)} ms`);
    };
    const shown = await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows().some((w) => w.isVisible()),
    );
    assert(!shown, 'no window is shown, so the rates below are those of hidden windows');
    await page.locator('#root > *').first().waitFor({ state: 'attached' });
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
    await draws('the first window', 0);
    const backdrop = await page.evaluate(() => ({
      background: document.documentElement.dataset.background,
      drift: document
        .getAnimations()
        .filter((animation) => animation.animationName?.startsWith('bgfx-drift'))
        .map((animation) => animation.playState),
    }));
    assert(backdrop.background === 'aurora', 'the default backdrop keeps its theme surfaces');
    assert(
      backdrop.drift.length === 2 && backdrop.drift.every((state) => state === 'paused'),
      `default backdrop animation kept running: ${JSON.stringify(backdrop.drift)}`,
    );

    await page.reload();
    await page.waitForFunction(() => !!window.agentDeck);
    await page.locator('#root > *').first().waitFor({ state: 'attached' });
    await draws('a reloaded window', 0);

    const opened = app.waitForEvent('window');
    await page.evaluate(() => window.agentDeck.post({ type: 'win:new' }));
    const second = await opened;
    await second.waitForFunction(() => !!window.agentDeck);
    await second.locator('#root > *').first().waitFor({ state: 'attached' });
    await draws('a second window', 1);

    await patchMain(
      app,
      ({ BrowserWindow }, { url, probe }) => {
        const host = new BrowserWindow({ show: false, webPreferences: { webviewTag: true } });
        globalThis.__webTabFrames = new Promise((resolve, reject) => {
          host.webContents.once('did-attach-webview', (_event, contents) => {
            contents
              .loadURL(url)
              .then(() => globalThis.__probeHiddenFrames(host.webContents, contents, probe))
              .then(resolve, reject)
              .finally(() => host.destroy());
          });
          // A guest draws into its host's compositor surface. Put its probe pixel at the
          // same content coordinates so the host capture proves the guest actually painted.
          host
            .loadURL(
              'data:text/html,<style>body{margin:0}webview{position:absolute;inset:0}</style><webview src="about:blank"></webview>',
            )
            .catch(reject);
        });
      },
      { url: PAGE, probe: framesProbe },
    );
    const tab = await app.evaluate(() => globalThis.__webTabFrames);
    log(`a web tab: 10 frames in ${assertDraws(tab, 'a web tab')} ms`);

    const pid = await app.evaluate(({ BrowserWindow }) => {
      const { webContents } = BrowserWindow.getAllWindows().sort((a, b) => a.id - b.id)[1];
      const before = webContents.getOSProcessId();
      webContents.forcefullyCrashRenderer();
      return before;
    });
    const back = await pollUntil(
      () =>
        app.evaluate(async ({ BrowserWindow }, before) => {
          const { webContents } = BrowserWindow.getAllWindows().sort((a, b) => a.id - b.id)[1];
          if (webContents.isCrashed() || webContents.isLoading()) return false;
          if (webContents.getOSProcessId() === before) return false;
          return webContents.executeJavaScript('!!document.querySelector("#root > *")');
        }, pid),
      30000,
    );
    assert(back, 'the crashed window came back');
    await draws('a recovered window', 1);
  },
  { openFolder: false },
);
