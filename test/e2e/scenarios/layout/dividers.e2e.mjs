/**
 * dividers — every dragged edge with a real mouse and keyboard, over what can steal a pointer or a
 * key (docs/plans/2026-12-29-dividers.plan.md):
 *   - both side panels dragged across a terminal, an editor and a web tab;
 *   - Escape during a drag over a terminal puts the width back and reaches nothing else;
 *   - a side panel closes past its smallest and opens again at its earlier width;
 *   - the split of two editors, by keys and across a web tab, and History's edge;
 *   - the width after a restart.
 */

import { createServer } from 'node:http';
import {
  assert,
  e2ePlatformSupported,
  finishScenario,
  launchApp,
  makeLog,
  openHistory,
  openSession,
  profileDir,
  shutdownApp,
} from '../../harness.mjs';
import { makeSplitRepo, openFromExplorer } from '../../helpers/split-editor-helpers.mjs';

if (!e2ePlatformSupported()) {
  console.log('[dividers] SKIP — suite does not run on this platform (macOS)');
  await finishScenario(0);
}

const log = makeLog('dividers');
const server = createServer((_req, res) => {
  res.writeHead(200, { 'content-type': 'text/html' });
  res.end('<body style="height:100vh">page</body>');
});
await new Promise((ready) => server.listen(0, '127.0.0.1', ready));
const { repoArg, hasGit } = makeSplitRepo();
const userDataDir = profileDir('dividers');

const separator = (page, name) => page.getByRole('separator', { name });
const AGENTS = 'Resize the agents panel';
const SIDE = 'Resize the side panel';
const SPLIT = 'Resize editor groups';
const DETAIL = 'Resize commit detail';

const widthVar = (page, name) =>
  page.evaluate((n) => Number.parseFloat(document.documentElement.style.getPropertyValue(n)), name);
const shownValue = async (page, name) =>
  Number(await separator(page, name).getAttribute('aria-valuenow'));

async function press(page, name) {
  const box = await separator(page, name).boundingBox();
  assert(box, `no "${name}" separator`);
  const at = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  await page.mouse.move(at.x, at.y);
  await page.mouse.down();
  return at;
}

async function drag(page, name, dx, dy = 0) {
  const at = await press(page, name);
  await page.mouse.move(at.x + dx, at.y + dy, { steps: 12 });
  await page.mouse.up();
}

/** Out across whatever lies on both sides and back to 60 px wider, past frames and canvases. */
async function sweepPanels(page, over) {
  for (const [name, cssVar, wider] of [
    [AGENTS, '--left-w', 1],
    [SIDE, '--right-w', -1],
  ]) {
    await separator(page, name).dblclick();
    const before = await widthVar(page, cssVar);
    const at = await press(page, name);
    await page.mouse.move(at.x + 200 * wider, at.y, { steps: 10 });
    await page.mouse.move(at.x - 40 * wider, at.y, { steps: 10 });
    await page.mouse.move(at.x + 60 * wider, at.y, { steps: 10 });
    await page.mouse.up();
    const after = await widthVar(page, cssVar);
    assert(Math.abs(after - before - 60) <= 1, `${over}: ${name} went ${before} → ${after}`);
  }
  log(`both side panels follow the pointer across ${over} ✓`);
}

let launched = null;
let code = 0;
try {
  launched = await launchApp({ userDataDir });
  let { page } = launched;
  await page.setViewportSize({ width: 1600, height: 900 });
  assert(await openSession(page, { path: repoArg }), 'no session id from openSession');

  await page.locator('.termhost .xterm >> visible=true').first().click();
  await sweepPanels(page, 'a terminal');

  const width = await widthVar(page, '--left-w');
  const at = await press(page, AGENTS);
  await page.mouse.move(at.x + 120, at.y, { steps: 8 });
  await page.keyboard.press('Escape');
  await page.mouse.up();
  assert((await widthVar(page, '--left-w')) === width, 'Escape did not put the width back');
  assert(
    await page.evaluate(() => !!document.activeElement?.closest('.xterm')),
    'the drag took the focus from the terminal',
  );
  log('Escape during a drag puts the width back, and focus stays in the terminal ✓');

  await press(page, AGENTS);
  await page.mouse.move(at.x - 600, at.y, { steps: 12 });
  await page.locator('.panel--sessions [role="status"]', { hasText: 'Close' }).waitFor();
  await page.mouse.up();
  await page.locator('.panel--sessions').waitFor({ state: 'detached' });
  // In a terminal the key is the terminal's.
  await page.evaluate(() => document.activeElement?.blur());
  await page.keyboard.press('Control+B');
  await page.locator('.panel--sessions').waitFor();
  assert((await widthVar(page, '--left-w')) === width, 'reopened at another width');
  log('the agents panel closes past its smallest and opens at its earlier width ✓');

  await openFromExplorer(page, 'b.ts');
  await sweepPanels(page, 'an editor');

  await page.locator('.viewer__monaco .monaco-editor').first().click();
  await page.keyboard.press('Control+Backslash');
  await page.waitForFunction(() => document.querySelectorAll('.editor-group').length === 2);
  await separator(page, SPLIT).press('ArrowLeft');
  const stepped = await shownValue(page, SPLIT);
  assert(stepped < 50, `ArrowLeft left the split at ${stepped}`);
  await separator(page, SPLIT).press('Enter');
  assert((await shownValue(page, SPLIT)) === 50, 'Enter did not give equal halves');
  await drag(page, SPLIT, -150);
  assert((await shownValue(page, SPLIT)) < 45, 'the split did not follow a drag over an editor');

  await page.click('.omnibar');
  await page.fill('.palette__input', '>open web page');
  await page.keyboard.press('Enter');
  await page.fill('.modal__input', `http://127.0.0.1:${server.address().port}/`);
  await page.keyboard.press('Enter');
  await page.locator('.webview__frame').first().waitFor({ state: 'attached' });
  const held = await shownValue(page, SPLIT);
  await drag(page, SPLIT, 100);
  assert((await shownValue(page, SPLIT)) > held, 'the split did not follow a drag over a web tab');
  await sweepPanels(page, 'a web tab');

  if (hasGit) {
    await openHistory(page);
    await page.locator('.gh__row').first().click();
    await separator(page, DETAIL).waitFor();
    const height = await shownValue(page, DETAIL);
    await drag(page, DETAIL, 0, -60);
    assert((await shownValue(page, DETAIL)) > height, 'History’s edge did not follow the drag');
    log('History’s edge follows the drag ✓');
  }

  const saved = await widthVar(page, '--left-w');
  await shutdownApp(launched.app, page);
  launched = null;
  launched = await launchApp({ userDataDir });
  page = launched.page;
  await separator(page, AGENTS).waitFor();
  await page.waitForFunction(
    (px) => document.documentElement.style.getPropertyValue('--left-w') === `${px}px`,
    saved,
  );
  log('the width is there after a restart ✓');
  log('PASS ✓');
} catch (e) {
  code = e?.name === 'AssertionError' ? 1 : 2;
  console.error(`[dividers] ${code === 1 ? 'FAIL ✗' : 'ERROR:'}`, e?.message || e);
}
if (launched) await shutdownApp(launched.app, launched.page);
server.close();
await finishScenario(code);
