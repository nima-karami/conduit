/**
 * A terminal resized while it was hidden comes back at its latest output, with a scrollbar that fits.
 * So does a terminal that was restored hidden and is shown for the first time.
 *
 * xterm pauses off screen and then postpones its canvas resize, but not its scrollbar's: a resize
 * that lands before xterm learns it is back leaves the scrollbar on the old height until the next
 * line of output. Real windows hit that order about half the time, so the visibility report is held
 * back here to make it happen every time, and so is the idle time in which xterm would otherwise do
 * the postponed resize early.
 */
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  assert,
  closeApp,
  evaluateMain,
  finishScenario,
  fixtureMkdtemp,
  launchApp,
  makeLog,
  openSession,
  typeLine,
  waitForOutput,
  waitForShellPrompt,
} from '../../harness.mjs';

const log = makeLog('terminal-scrollbar');
const WIDTH = 1320;
const TALL = 820;
const SHORT = 560;

const root = fixtureMkdtemp('conduit-scrollbar-');
const folder = join(root, 'Storefront');
mkdirSync(folder, { recursive: true });
writeFileSync(join(folder, 'README.md'), '# Storefront\n');

let launched;
let code = 1;
try {
  launched = await launchApp({ openFolder: false });
  const { app, page } = launched;
  const resizeWindow = (height) =>
    evaluateMain(
      app,
      ({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0].setContentSize(...size),
      [WIDTH, height],
    );
  await resizeWindow(TALL);
  await page.addInitScript(() => {
    window.__terms = {};
    const Native = window.IntersectionObserver;
    window.IntersectionObserver = class extends Native {
      constructor(callback, options) {
        super((entries, observer) => {
          const report = () => callback(entries, observer);
          if (!entries.some((entry) => entry.target.classList.contains('xterm-screen'))) report();
          else requestAnimationFrame(() => requestAnimationFrame(report));
        }, options);
      }
    };
    const idle = window.requestIdleCallback.bind(window);
    const waiting = new Set();
    let lastId = 0;
    window.requestIdleCallback = (callback, options) => {
      const id = ++lastId;
      waiting.add(id);
      const after = (frames) => {
        if (frames > 0) requestAnimationFrame(() => after(frames - 1));
        else idle((deadline) => waiting.delete(id) && callback(deadline), options);
      };
      after(4);
      return id;
    };
    window.cancelIdleCallback = (id) => waiting.delete(id);
  });
  await page.reload();
  await page.waitForFunction(() => !!window.agentDeck);

  const sid = await openSession(page, { path: folder });
  await waitForShellPrompt(page, sid);

  const measure = (session = sid) =>
    page.evaluate((id) => {
      const term = window.__terms[id];
      const bar = term.element.querySelector('.scrollbar.vertical');
      const { baseY, viewportY } = term.buffer.active;
      return {
        rows: term.rows,
        pane: term.element.clientHeight,
        screen: term.element.querySelector('.xterm-screen').clientHeight,
        bar: bar.offsetHeight,
        slider: bar.querySelector('.slider').offsetHeight,
        baseY,
        viewportY,
      };
    }, session);

  /** Past the held-back report and xterm's own frame, so what is left is what stays. */
  const settle = () =>
    page.evaluate(async () => {
      for (let i = 0; i < 8; i++) await new Promise((r) => requestAnimationFrame(r));
    });

  /** Open a file over the terminal, resize the window, and come back to the terminal. */
  const resizeWhileHidden = async (height) => {
    const before = await measure();
    await page.getByText('README.md').first().dblclick();
    await page.waitForFunction((id) => !window.__terms[id].element.offsetParent, sid);
    await resizeWindow(height);
    await page.waitForFunction((h) => innerHeight === h, height);
    await page.locator('button.tab').first().click();
    await page.waitForFunction(
      ([id, rows]) => window.__terms[id].rows !== rows,
      [sid, before.rows],
      { timeout: 15000 },
    );
    await settle();
    return measure();
  };

  await resizeWhileHidden(SHORT);
  const grown = await resizeWhileHidden(TALL);
  log(`empty, grown: ${JSON.stringify(grown)}`);
  const failures = [];
  if (grown.baseY !== 0) failures.push('the fixture should have no history yet');
  if (grown.bar !== grown.screen || grown.slider !== grown.screen)
    failures.push(`an empty terminal shows a scrollbar: ${JSON.stringify(grown)}`);

  await typeLine(
    page,
    sid,
    process.platform === 'win32'
      ? 'for /L %i in (1,1,200) do @echo scrollbar-line %i'
      : 'for i in $(seq 1 200); do echo scrollbar-line $i; done',
  );
  await waitForOutput(page, sid, 'scrollbar-line 200', 1);
  const shrunk = await resizeWhileHidden(SHORT);
  log(`with history, shrunk: ${JSON.stringify(shrunk)}`);
  if (shrunk.bar !== shrunk.screen)
    failures.push(`the scrollbar kept the old height: ${JSON.stringify(shrunk)}`);

  if (shrunk.viewportY !== shrunk.baseY)
    failures.push(`it came back ${shrunk.baseY - shrunk.viewportY} lines above the latest output`);

  const other = await openSession(page, { path: folder });
  await waitForShellPrompt(page, other);
  await page.reload();
  await page.waitForFunction(
    (ids) => ids.every((id) => window.__terms?.[id]?.element),
    [sid, other],
  );
  await page.waitForFunction(
    (ids) => ids.some((id) => window.__terms[id].element.offsetWidth),
    [sid, other],
  );
  const hidden = await page.evaluate(
    (ids) => ids.find((id) => !window.__terms[id].element.offsetWidth),
    [sid, other],
  );
  await page.click(`.session[data-sessionid="${hidden}"] .session__name`);
  await page.waitForFunction(
    (id) => {
      // It may have its size already from the host, so a change of rows need not come.
      const { element, rows } = window.__terms[id];
      const screen = element.querySelector('.xterm-screen').clientHeight;
      return screen > 0 && Math.abs(element.clientHeight - screen) < (2 * screen) / rows;
    },
    hidden,
    { timeout: 15000 },
  );
  await settle();
  const restored = await measure(hidden);
  log(`restored hidden, first shown: ${JSON.stringify(restored)}`);
  if (restored.bar !== restored.screen)
    failures.push(`a restored terminal has a stray scrollbar: ${JSON.stringify(restored)}`);

  assert(failures.length === 0, failures.join('\n'));
  code = 0;
} catch (error) {
  log(`FAIL ${error?.stack ?? error}`);
} finally {
  if (launched) {
    await closeApp(launched.app, launched.page);
    await launched.cleanup();
  }
  rmSync(root, { recursive: true, force: true });
}
await finishScenario(code);
