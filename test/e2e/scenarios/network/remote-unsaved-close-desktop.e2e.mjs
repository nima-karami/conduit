import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { evaluateMain, finishScenario, phase, pollUntil, showRightView } from '../../harness.mjs';
import { isDirty } from '../../helpers/auto-save-helpers.mjs';
import { showAgents } from '../../helpers/dashboard.mjs';
import { clickDialog, dirtyDialog } from '../../helpers/dirty-quit-helpers.mjs';
import { publishedAgent, twoEngines } from '../../helpers/two-engines.mjs';

const BEFORE = 'As it was';
const TYPED = 'Typed here. ';
const TITLE = 'Release notes';

async function checkWindowClose({ app, page, peer, directory }) {
  const path = join(peer.work, 'notes.txt');
  writeFileSync(path, BEFORE);
  const sessionId = await publishedAgent({ peer, directory }, { name: TITLE });
  await showAgents(page);
  await page
    .getByRole('region', { name: 'Agents', exact: true })
    .getByRole('treeitem')
    .filter({ hasText: TITLE })
    .click();
  await showRightView(page, 'files');
  await page.locator('.filerow__name').filter({ hasText: 'notes.txt' }).first().click();
  const lines = page.locator('.monaco-editor .view-lines');
  await lines.getByText(BEFORE, { exact: true }).first().click();
  await page.keyboard.press('Home');
  await page.keyboard.type(TYPED);
  await lines.getByText(TYPED + BEFORE, { exact: true }).waitFor();
  assert(
    await pollUntil(() => isDirty(page, 'notes.txt'), 5000),
    'Editor did not mark the remote file dirty',
  );
  assert.equal(readFileSync(path, 'utf8'), BEFORE);

  phase('Cancel the actual Desktop window close');
  await evaluateMain(app, ({ BrowserWindow }) => {
    const windows = BrowserWindow.getAllWindows().filter((window) => !window.isDestroyed());
    if (windows.length !== 1) throw new Error('Expected the one signed-in Desktop window');
    windows[0].close();
  });
  const dialog = await dirtyDialog(page);
  await dialog.getByText('notes.txt', { exact: true }).waitFor();
  await clickDialog(page, 'Cancel');
  await dialog.waitFor({ state: 'hidden' });
  await lines.getByText(TYPED + BEFORE, { exact: true }).waitFor();
  assert.equal(readFileSync(path, 'utf8'), BEFORE);
  assert(
    (await directory()).sessions.some((row) => row.session === sessionId && row.state !== 'ended'),
  );
}

let code = 0;
try {
  await twoEngines('remote-unsaved-close-desktop', checkWindowClose);
} catch (error) {
  console.error(error);
  code = 1;
}
await finishScenario(code);
