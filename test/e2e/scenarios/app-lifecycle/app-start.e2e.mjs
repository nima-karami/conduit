/**
 * How the app starts (plan 2026-12-26-water-loading-and-app-start, group B): a real start plays the
 * entrance, a reload and a further window fade, and a person's mouse and keyboard reach the app
 * while the start screen is still over it. A real start fades too without a graphics card, or while
 * the card is still busy with the first picture; the log says what it saw.
 */
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  assert,
  closeApp,
  finishScenario,
  launchApp,
  makeLog,
  openSession,
  pollUntil,
  waitForShellPrompt,
} from '../../harness.mjs';

const log = makeLog('app-start');
const MARK = `TYPED-${Date.now()}`;

/** Notes what the start screen of a window goes through. The first to run in a page is the one. */
const WATCH = `(() => {
  if (window.__start) return;
  window.__terms = window.__terms || {};
  const seen = (window.__start = { screen: false, entrance: false, fade: false });
  const look = () => {
    if (document.getElementById('start')) seen.screen = true;
    if (document.querySelector('canvas[data-entrance]')) seen.entrance = true;
    if (document.querySelector('#start[data-fading]')) seen.fade = true;
  };
  new MutationObserver(look).observe(document, { subtree: true, childList: true, attributes: true });
  look();
})()`;

const dir = mkdtempSync(join(tmpdir(), 'conduit-start-'));
// Named without its extension: the app opens every argument that is a file, this one too.
const preload = join(dir, 'watch-start');
writeFileSync(
  `${preload}.js`,
  `require('electron').app.on('web-contents-created', (_event, contents) => {
    // The contents' own executeJavaScript waits until the page has loaded; its frame's doesn't.
    contents.on('did-navigate', () => {
      if (contents.getType() === 'window')
        contents.mainFrame.executeJavaScript(${JSON.stringify(WATCH)});
    });
  });\n`,
);

const over = (page) =>
  page.waitForFunction(() => !document.getElementById('start'), null, { timeout: 30000 });
const seen = (page) =>
  page.evaluate(() => ({
    ...window.__start,
    start: document.documentElement.dataset.start,
    software: document.documentElement.dataset.softwareRendering !== undefined,
    traces: document.querySelectorAll('canvas[data-entrance], [data-moving]').length,
  }));

/** The text of a session's terminal. */
const buffer = (page, sid) =>
  page.evaluate((id) => {
    const lines = window.__terms[id]?.buffer.active;
    if (!lines) return '';
    let text = '';
    for (let i = 0; i < lines.length; i++) text += lines.getLine(i)?.translateToString(true) ?? '';
    return text;
  }, sid);

let code = 0;
let launched = null;
try {
  // Without a folder of its own: the one terminal below is what the next start restores.
  launched = await launchApp({ preload, openFolder: false, settleOpen: false });
  const { userDataDir } = launched;
  await over(launched.page);
  const first = await seen(launched.page);
  log('first start', first);
  assert(first.screen, 'the page holds the start screen before the app renders');
  assert(first.start === 'first', 'the first start is a real one');
  assert(
    first.software ? first.fade && !first.entrance : first.entrance !== first.fade,
    `a real start ${first.software ? 'without a graphics card fades' : 'plays the entrance, or fades'}`,
  );
  log(
    first.entrance
      ? 'SAW the entrance'
      : `SAW the fade (${first.software ? 'no graphics card' : 'the graphics card was busy'})`,
  );
  assert(first.traces === 0, 'nothing of the start is left');

  const sid = await openSession(launched.page, { path: dir });
  await waitForShellPrompt(launched.page, sid, 25000);
  // Quitting leaves the terminal running; the profile's cleanup would stop it.
  await closeApp(launched.app, launched.page);

  // A real start again, now with a terminal to restore: act while it plays.
  launched = await launchApp({ preload, userDataDir, openFolder: false, settleOpen: false });
  const { app, page } = launched;
  const changes = page.locator('button[data-right-view="changes"]');
  await changes.waitFor({ state: 'attached', timeout: 30000 });
  const during = await page.evaluate(() => !!document.getElementById('start'));
  const box = await changes.boundingBox();
  assert(box, 'the tab has a place while the start plays');
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  const terminal = await page.locator('.termpane').filter({ visible: true }).first().boundingBox();
  assert(terminal, 'the terminal has a place while the start plays');
  await page.mouse.click(terminal.x + terminal.width / 2, terminal.y + terminal.height / 2);
  await page.keyboard.type(`echo ${MARK}`);
  await page.keyboard.press('Enter');
  log(during ? 'acted while the start screen was up' : 'the start was over before the first act');
  assert((await changes.getAttribute('aria-pressed')) === 'true', 'a click on a tab arrives');
  assert(
    await pollUntil(async () => (await buffer(page, sid)).includes(MARK), 25000),
    'typing in the terminal arrives',
  );
  await over(page);
  assert((await seen(page)).traces === 0, 'nothing of the start is left after being used');

  // From here on before the page's own code: on a slow machine a fade is over before dom-ready is heard.
  await page.context().addInitScript(WATCH);
  await page.reload();
  await page.waitForFunction(
    () => window.__start?.screen && !document.getElementById('start'),
    null,
    {
      timeout: 30000,
    },
  );
  const reloaded = await seen(page);
  assert(reloaded.start === 'again', 'a reload is no real start');
  log('reload', reloaded);
  assert(!reloaded.entrance && reloaded.fade, 'a reload fades and plays no entrance');

  const opening = app.waitForEvent('window');
  await page.evaluate(() => window.agentDeck.post({ type: 'win:new' }));
  const second = await opening;
  await second.waitForFunction(
    () => window.__start?.screen && !document.getElementById('start'),
    null,
    {
      timeout: 30000,
    },
  );
  const further = await seen(second);
  log('further window', further);
  assert(second.url().includes('window=more'), 'a further window says that it is one');
  assert(further.start === 'again', 'a further window is no real start');
  assert(!further.entrance && further.fade, 'a further window fades');
  log('PASS');
} catch (error) {
  code = 1;
  console.error(error);
}
await finishScenario(code);
