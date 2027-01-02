/**
 * Auto-save basics (docs/specs/archive/2026-09-28-auto-save.md §7) against the real built app: the
 * setting and its persistence, `off` behaving as before, and background tabs being saveable or
 * released. The mode-driven saves and conflicts are in auto-save.e2e.mjs.
 *
 * Run after a fresh build: `npm run build` then `node test/e2e/run-smoke.mjs auto-save`.
 */

import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  assert,
  closeApp,
  launchApp,
  leaveTerminalFocus,
  openAccountSettings,
  openSession,
  profileDir,
  settingsGone,
  showRightView,
  shutdownApp,
} from '../../harness.mjs';
import {
  activate,
  closeTab,
  disk,
  isDirty,
  openFile,
  paletteSaveAll,
  runAutoSave,
  setMode,
  sleep,
  tab,
  typeAtStart,
  waitFor,
  writesTo,
} from '../../helpers/auto-save-helpers.mjs';

async function openGeneral(page) {
  await openAccountSettings(page);
  await page.locator('.settings__navitem', { hasText: 'General' }).first().click();
  await page.locator('.selectfield[aria-label="Auto save"]').waitFor({ timeout: 8000 });
}

async function phaseSettings({ log }) {
  const udd = profileDir('autosave');
  let launched = await launchApp({ userDataDir: udd });
  try {
    let { page } = launched;
    await openGeneral(page);
    const select = page.locator('.selectfield[aria-label="Auto save"]');
    assert((await select.textContent())?.trim() === 'Off', 'Auto save starts at "Off"');
    assert(
      (await page.locator('.settings-page input[type="number"]').count()) === 0,
      'no delay field while Off',
    );

    await select.click();
    await page.getByRole('menuitem', { name: 'After a pause' }).click();
    assert(!(await page.getByRole('spinbutton').count()), 'the pause has no editable delay');
    await waitFor(
      () =>
        JSON.parse(readFileSync(join(udd, 'settings.json'), 'utf8')).settings?.autoSave ===
        'afterDelay',
      'Auto save mode is saved',
    );
    await page.keyboard.press('Escape');
    await settingsGone(page);

    await closeApp(launched.app, page);
    launched = await launchApp({ userDataDir: udd });
    page = launched.page;
    await openGeneral(page);
    assert(
      (await page.locator('.selectfield[aria-label="Auto save"]').textContent())?.trim() ===
        'After a pause',
      'mode survives a relaunch',
    );
    log('Auto save mode survives a relaunch');
  } finally {
    await shutdownApp(launched.app, launched.page).catch(() => {});
  }
}

async function phaseOffManual({ page, root, log }) {
  await setMode(page, 'off');
  await openFile(page, 'off1.ts');
  await typeAtStart(page, 'x');
  await sleep(1500);
  assert(disk(root, 'off1.ts') === 'one\n', 'off: nothing is written without Ctrl+S');
  assert(await isDirty(page, 'off1.ts'), 'off: the tab stays dirty');
  await page.keyboard.press('Control+S');
  await waitFor(() => disk(root, 'off1.ts') === 'xone\n', 'Ctrl+S to write');
  await waitFor(async () => !(await isDirty(page, 'off1.ts')), 'the dot to clear');
  await closeTab(page, 'off1.ts');
  log('off: Ctrl+S writes and no automatic write happens ✓');
}

async function phaseOffSaveAll({ page, root, log }) {
  await setMode(page, 'off');
  await openFile(page, 'off2.ts');
  await openFile(page, 'off3.ts');
  await activate(page, 'off2.ts');
  await typeAtStart(page, 'y');
  await waitFor(() => isDirty(page, 'off2.ts'), 'off2 dirty');
  await activate(page, 'off3.ts');
  await paletteSaveAll(page);
  await waitFor(() => disk(root, 'off2.ts') === 'yone\n', 'Save All to write the background tab');
  await waitFor(async () => !(await isDirty(page, 'off2.ts')), 'the background dot to clear');
  log('off: Save All saves a dirty background tab ✓');

  await activate(page, 'off2.ts');
  await typeAtStart(page, 'z');
  await waitFor(() => isDirty(page, 'off2.ts'), 'off2 dirty again');
  await activate(page, 'off3.ts');
  await closeTab(page, 'off2.ts', 'Save');
  await waitFor(async () => (await tab(page, 'off2.ts').count()) === 0, 'the tab to close');
  assert(disk(root, 'off2.ts') === 'zyone\n', 'close→Save wrote the background tab');
  log('off: close-dirty prompts, and Save on a background tab saves and closes ✓');
  await closeTab(page, 'off3.ts');
}

async function phaseSessionClose({ app, page, log }) {
  await setMode(page, 'off');
  const other = mkdtempSync(join(tmpdir(), 'conduit-autosave-other-'));
  writeFileSync(join(other, 'gone.ts'), 'one\n');
  const sid = await openSession(page, { path: other });
  await showRightView(page, 'files');
  await openFile(page, 'gone.ts');
  await typeAtStart(page, 'orphan');
  await waitFor(() => isDirty(page, 'gone.ts'), 'gone.ts dirty');
  await page.evaluate((id) => window.agentDeck.post({ type: 'kill', id }), sid);
  await waitFor(async () => (await tab(page, 'gone.ts').count()) === 0, 'the session tab to go');
  await leaveTerminalFocus(page, { closed: sid });
  await paletteSaveAll(page);
  await sleep(800);
  assert(disk(other, 'gone.ts') === 'one\n', "Save All must not write a closed session's buffer");
  assert((await writesTo(app, 'gone.ts')).length === 0, 'no write was even attempted');
  log("closing a session releases its tabs' unsaved buffers ✓");
}

runAutoSave('auto-save-basics', {
  before: { settings: phaseSettings },
  files: { 'off1.ts': 'one\n', 'off2.ts': 'one\n', 'off3.ts': 'one\n' },
  phases: {
    offManual: phaseOffManual,
    offSaveAll: phaseOffSaveAll,
    sessionClose: phaseSessionClose,
  },
});
