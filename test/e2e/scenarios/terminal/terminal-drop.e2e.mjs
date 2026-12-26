/** Files-tree native and editor-tab HTML drags both paste a path at the terminal prompt. */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { assert, openSession, runScenario, showRightView, tapBridge } from '../../harness.mjs';
import { dragFilesTo } from '../../helpers/native-file-drag-helpers.mjs';
import { openFromExplorer } from '../../helpers/split-editor-helpers.mjs';

const MIME = 'application/x-conduit-path';
const project = mkdtempSync(join(tmpdir(), 'conduit-terminal-drop-'));
const first = join(project, 'native-grabbed.png');
const second = join(project, 'native-batch.png');
writeFileSync(first, 'not image data');
writeFileSync(second, 'also not image data');
writeFileSync(join(project, 'legacy.txt'), 'legacy source');
process.on('exit', () => rmSync(project, { recursive: true, force: true, maxRetries: 3 }));

runScenario('terminal-drop', async ({ page, log }) => {
  await openSession(page, { path: project });
  await tapBridge(page);
  await showRightView(page, 'files');

  await openFromExplorer(page, 'legacy.txt');
  const tab = page.locator('.tabbar [role="tab"]').filter({ hasText: 'legacy.txt' });
  const stamped = await tab.evaluate((el, mime) => {
    const dt = new DataTransfer();
    el.dispatchEvent(
      new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: dt }),
    );
    el.dispatchEvent(new DragEvent('dragend', { bubbles: true, dataTransfer: dt }));
    return dt.getData(mime);
  }, MIME);
  assert(stamped.endsWith('legacy.txt'), `editor tab stamps the path, got "${stamped}"`);

  const terminalButton = page.locator(
    '.editor-group[data-group="1"] button[data-tabid][aria-pressed]',
  );
  await terminalButton.click();
  const terminal = page.locator('.termpane:visible');
  const sentinel = 'conduit_dnd_zzz';
  await terminal.evaluate(
    (term, { mime, path }) => {
      window.__cap = '';
      const dataTransfer = new DataTransfer();
      dataTransfer.setData(mime, path);
      term.dispatchEvent(
        new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer }),
      );
      term.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer }));
    },
    { mime: MIME, path: `C:\\tmp\\${sentinel}.txt` },
  );
  await page.waitForFunction((name) => window.__cap.includes(name), sentinel);
  log('legacy terminal MIME inserts its path');

  const row = (name) => page.locator('.filerow', { has: page.getByText(name, { exact: true }) });
  await row('native-batch.png').click();
  await row('native-grabbed.png').click({ modifiers: ['Control'] });
  await terminalButton.click();
  await dragFilesTo(page, row('native-grabbed.png'), terminal, [first, second]);
  await page.waitForFunction(() => window.__cap.includes('native-grabbed.png'));
  assert(
    !(await page.evaluate(() => window.__cap.includes('native-batch'))),
    'Files-tree batch pastes only the grabbed path',
  );
  log('native Files drag inserts the grabbed path');
});
