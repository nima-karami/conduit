/**
 * Folders and files opened from Finder (mac-app spec §6, criterion 8): before the app is ready,
 * while it runs, with its window minimized, and with no window open. Finder itself needs an
 * installed app, so the scenario sends Electron's `open-file`, one event per path as macOS does.
 */
import { assert, evaluateMain, runScenario } from '../../harness.mjs';
import {
  closeWindow,
  fixtureRoot,
  macProfile,
  makeFolder,
  nextWindow,
  readyPage,
  until,
  waitForSession,
  windowCount,
} from '../../helpers/mac-app-helpers.mjs';

const root = fixtureRoot('mac-open-file');
const cold = makeFolder(root, 'cold folder');
const warm = makeFolder(root, 'warm folder', { 'notes.md': '# Notes\n' });
const back = makeFolder(root, 'minimized folder');
const windowless = makeFolder(root, 'windowless folder', { 'later.ts': 'export const a = 1;\n' });

/** One Finder selection: every event in the same turn. Returns how many were claimed. */
const openFromFinder = (app, paths) =>
  evaluateMain(
    app,
    ({ app: electronApp }, files) => {
      let claimed = 0;
      const ev = {
        preventDefault: () => {
          claimed += 1;
        },
      };
      for (const file of files) electronApp.emit('open-file', ev, file);
      return claimed;
    },
    paths,
  );

const sessionAt = (page, home) =>
  page.evaluate((h) => (window.__sessions ?? []).find((s) => s.home === h)?.id ?? null, home);

const pickerOf = (page) => page.getByRole('dialog', { name: 'Open in Conduit' });

/** Accepts the open dialog and returns the session it made for `home`. */
async function accept(page, home) {
  const picker = pickerOf(page);
  const start = picker.getByRole('button', { name: 'Start', exact: true });
  await until(
    async () => (await picker.isVisible()) && (await start.isEnabled()),
    `an open dialog that can start a session in ${home}`,
  );
  await start.click();
  await picker.waitFor({ state: 'hidden', timeout: 10_000 });
  return until(() => sessionAt(page, home), `a session in ${home}`);
}

const tabOf = (page, file) =>
  page
    .locator(`[data-tabid="${`file:${file}`.replaceAll('"', '\\"')}"]`)
    .first()
    .waitFor({
      state: 'attached',
      timeout: 15_000,
    });

await runScenario(
  'mac-open-file',
  async ({ app, page: first, log }) => {
    const page = await readyPage(first);

    const early = await evaluateMain(app, () => global.__e2eMac.early);
    assert(early, 'Conduit never listened for open-file while it loaded');
    assert(early.ready === false, 'the early open came after ready, so it proves nothing');
    assert(early.prevented === 1, 'Conduit left the early open to the default handler');
    const coldSession = await accept(page, cold);
    log('a folder opened before ready became a session ✓');

    const notes = `${warm}/notes.md`;
    assert((await openFromFinder(app, [warm, notes])) === 2, 'Conduit did not claim both paths');
    const picker = pickerOf(page);
    await picker.waitFor({ state: 'visible', timeout: 15_000 });
    const listed = await picker.locator('.modal__sub').getAttribute('title');
    assert(listed === `${warm}\n${notes}`, `the dialog lists ${JSON.stringify(listed)}`);
    const warmSession = await accept(page, warm);
    await tabOf(page, notes);
    assert(!(await picker.isVisible()), 'one selection asked twice');
    log('a folder and a file selected together opened as one request ✓');

    // Minimizing would put the hidden test window in the Dock, so only its state is stood in for.
    const win = await app.browserWindow(page);
    await win.evaluate((w) => {
      const restore = w.restore;
      w.isMinimized = () => true;
      w.restore = () => {
        global.__e2eRestored = true;
        delete w.isMinimized;
        w.restore = restore;
      };
    });
    await openFromFinder(app, [back]);
    await until(
      () => evaluateMain(app, () => global.__e2eRestored === true),
      'the window to come back',
    );
    await accept(page, back);
    log('an open brought a minimized window back ✓');

    await closeWindow(app, page);
    await windowCount(app, 0);
    const later = `${windowless}/later.ts`;
    const reopened = await nextWindow(app, () => openFromFinder(app, [windowless, later]));
    await accept(reopened, windowless);
    await tabOf(reopened, later);
    await windowCount(app, 1);
    for (const id of [coldSession, warmSession]) await waitForSession(reopened, id);
    log('an open with no window brought the sessions back and opened the paths ✓');
  },
  { ...macProfile('mac-open-file', { openBeforeReady: [cold] }), settleOpen: false },
);
