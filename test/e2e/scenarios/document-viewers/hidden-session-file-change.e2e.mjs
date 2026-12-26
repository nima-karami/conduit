/**
 * Files changed on disk while their session is not shown, and so not watched, are current when it
 * is shown again: a picture tab, which is not re-read just by being shown, a text tab, and a tab
 * with unsaved edits, which keeps them.
 */
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDoc } from '../../goto-matrix.mjs';
import { assert, evaluateMain, openSession, runScenario } from '../../harness.mjs';

const svg = (side) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${side}" height="${side}"><rect width="${side}" height="${side}" fill="#2a8"/></svg>\n`;

runScenario('hidden-session-file-change', async ({ app, page, log }) => {
  const dir = mkdtempSync(join(tmpdir(), 'conduit-hidden-change-'));
  const other = mkdtempSync(join(tmpdir(), 'conduit-hidden-change-other-'));
  const at = (name) => join(dir, name).replace(/\\/g, '/');
  writeFileSync(at('pic.svg'), svg(40));
  writeFileSync(at('notes.txt'), 'first text\n');
  writeFileSync(at('draft.txt'), 'draft\n');
  writeFileSync(join(other, 'other.txt'), 'other\n');

  const tab = (name) => page.locator('.tabbar [role="tab"]', { hasText: name });
  const code = page.locator('.monaco-editor .view-lines').first();
  const picture = page.locator('.image-viewer');
  const shows = (locator, text) => locator.filter({ hasText: text }).waitFor({ timeout: 10_000 });

  const sid = await openSession(page, { path: dir });
  await evaluateMain(
    app,
    ({ BrowserWindow }, message) =>
      BrowserWindow.getAllWindows()[0].webContents.send('to-webview', message),
    { type: 'openFileInEditor', source: 'os', path: at('pic.svg'), sessionId: sid },
  );
  await shows(picture, '40 × 40');
  await openDoc(app, page, sid, at('draft.txt'));
  await code.click();
  await page.keyboard.press('Control+End');
  await page.keyboard.type('mine');
  await openDoc(app, page, sid, at('notes.txt'));
  await shows(code, 'first');

  // Another session's document on screen: the first session's files are no longer asked for.
  const second = await openSession(page, { path: other });
  await openDoc(app, page, second, join(other, 'other.txt').replace(/\\/g, '/'));
  await shows(code, 'other');
  writeFileSync(at('pic.svg'), svg(80));
  writeFileSync(at('notes.txt'), 'second text\n');
  writeFileSync(at('draft.txt'), 'theirs\n');

  // The row's left end: a truncated name runs on under the controls at its right.
  await page.click(`.session[data-sessionid="${sid}"] .session__select`, {
    position: { x: 12, y: 10 },
  });
  await shows(code, 'second');
  log('the text tab shows the new text ✓');
  await tab('pic.svg').click();
  await shows(picture, '80 × 80');
  log('the picture tab, not the one shown, shows the new picture ✓');
  await tab('draft.txt').click();
  await shows(code, 'mine');
  assert((await code.filter({ hasText: 'theirs' }).count()) === 0, 'unsaved edits were replaced');
  log('unsaved edits are kept ✓');
});
