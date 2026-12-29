// C15: the Editor's context menus, the Files row menu and staging with real input in signed-in
// Desktop, ending with the window's own Close button.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  evaluateMain,
  finishScenario,
  fixtureMkdtemp,
  phase,
  showRightView,
} from '../../harness.mjs';
import {
  button,
  eventually,
  findings,
  LINE_AGENT,
  localEcho,
  makeRepo,
  menuEntry,
  menuOn,
  visibleControl,
} from '../../helpers/editor-controls.mjs';
import { twoEngines } from '../../helpers/two-engines.mjs';
import { patchMain } from '../../main-process-patch.mjs';

const { found, finding } = findings('c15-menus');

const clip = (app) => evaluateMain(app, ({ clipboard }) => clipboard.readText());
const setClip = (app, text) =>
  evaluateMain(app, ({ clipboard }, value) => clipboard.writeText(value), text);
// Windows takes either separator, and a folder keeps the one it was opened with.
const slashed = (text) => text.replaceAll('\\', '/');
const clipHolds = (app, text, what) =>
  eventually(async () => slashed(await clip(app)).includes(slashed(text)), what);

const PAGE =
  '<!doctype html><h1>Served page</h1>\n<p style="margin:30px 0"><a href="https://example.com/there">A link to there</a></p>\n';
const CODE = 'const alpha = 1;\nexport const beta = alpha;\n';
const LONG = `${'word '.repeat(80)}\n`;

/** Until the page has painted, a right click on it goes to the window behind, and no menu opens. */
const guestDrawn = (app, text) =>
  eventually(
    () =>
      evaluateMain(
        app,
        async ({ webContents }, wanted) => {
          const guest = webContents.getAllWebContents().find((c) => c.getType() === 'webview');
          if (!guest || guest.isLoading()) return false;
          // Electron never answers a script whose page went away in a reload, so each ask has an end.
          return Promise.race([
            guest.executeJavaScript(
              `new Promise((drawn) => requestAnimationFrame(() => requestAnimationFrame(() => drawn(performance.getEntriesByName('first-contentful-paint').length > 0 && document.body.innerText.includes(${JSON.stringify(wanted)})))))`,
            ),
            new Promise((resolve) => setTimeout(resolve, 2000, false)),
          ]);
        },
        text,
      ),
    `The page never showed "${text}"`,
  );

/** Playwright's own key never reaches `before-input-event`, which is how the app hears a key in the guest. */
const escapeInGuest = (app) =>
  evaluateMain(app, ({ webContents }) => {
    const guest = webContents.getAllWebContents().find((c) => c.getType() === 'webview');
    guest.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' });
    guest.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' });
  });
const inGuest = (app, script) =>
  evaluateMain(
    app,
    ({ webContents }, code) =>
      webContents
        .getAllWebContents()
        .find((c) => c.getType() === 'webview')
        .executeJavaScript(code),
    script,
  );

async function openFile(page, name) {
  await showRightView(page, 'files');
  await page.locator('#right-pane .filerow__name').getByText(name, { exact: true }).click();
}

async function filesMenu(page, app, folder) {
  phase('Files row menu');
  await showRightView(page, 'files');
  const pane = page.locator('#right-pane');
  const file = (name) => pane.locator('.filerow__name').getByText(name, { exact: true });
  await setClip(app, 'nothing');
  await menuOn(page, file('kept.txt'), 'Copy path');
  await clipHolds(app, join(folder, 'kept.txt'), 'Copy path');
  await menuOn(page, file('kept.txt'), 'Copy relative path');
  await eventually(async () => (await clip(app)) === 'kept.txt', 'Copy relative path');
  // Only a web page has a rendered view to choose against its source.
  await menuOn(page, file('page.html'), 'Open source');
  await page.locator('.monaco-editor:visible .view-line', { hasText: '<h1>' }).first().waitFor();
  await menuOn(page, file('page.html'), 'Open preview');
  await page.locator('webview:visible').first().waitFor();
  // In a split, the choice is for the group the file opens in, and leaves the other as it was.
  await button(page, 'Split editor right').first().click();
  const group = (n) => page.locator(`.editor-group[data-group="${n}"]`);
  await group(2).locator('webview:visible').waitFor();
  await menuOn(page, file('page.html'), 'Open source');
  await group(2)
    .locator('.monaco-editor:visible .view-line', { hasText: '<h1>' })
    .first()
    .waitFor();
  assert(await group(1).locator('webview:visible').isVisible(), 'Open source changed group 1 too');
  await menuOn(page, file('page.html'), 'Open preview');
  await group(2).locator('webview:visible').waitFor();
  await menuOn(page, page.locator('.tabbar:visible').nth(1).locator('.tab').last(), 'Close');
  await eventually(
    async () => (await page.locator('.tabbar:visible').count()) === 1,
    'Still split',
  );
  await menuOn(page, file('kept.txt'), 'Copy');
  await menuOn(page, file('sub'), 'Paste into folder');
  await eventually(() => existsSync(join(folder, 'sub', 'kept.txt')), 'Copy and Paste into folder');
}

async function editorMenu(page, app, check) {
  phase('Editor context menu');
  await openFile(page, 'code.ts');
  const editor = page.locator('.monaco-editor:visible').first();
  const line = (text) => editor.locator('.view-line', { hasText: text }).first();
  await line('export').waitFor();
  const onAlpha = () => line('export').getByText('alpha', { exact: true }).last();

  await check('Editor Copy', async () => {
    await setClip(app, 'nothing');
    await onAlpha().dblclick();
    await menuOn(page, onAlpha(), 'Copy');
    await eventually(async () => (await clip(app)) === 'alpha', 'Copy did not copy the selection');
  });
  await check('Editor Cut', async () => {
    await setClip(app, 'nothing');
    await line('export').getByText('beta', { exact: true }).dblclick();
    await menuOn(page, line('export').getByText('beta', { exact: true }), 'Cut');
    await eventually(async () => (await clip(app)) === 'beta', 'Cut put nothing on the clipboard');
  });
  await check('Editor Paste', async () => {
    await setClip(app, 'gamma');
    await line('export').click();
    await menuOn(page, line('export'), 'Paste');
    await line('gamma').waitFor({ timeout: 8000 });
  });
  await check('Editor Select All', async () => {
    await menuOn(page, onAlpha(), 'Select All');
    await setClip(app, 'nothing');
    await onAlpha().click({ button: 'right' });
    assert(await menuEntry(page, 'Copy').isEnabled(), 'Select All selected nothing');
    await menuEntry(page, 'Copy').click();
    await clipHolds(app, 'const alpha = 1;', 'Select All selected nothing more');
  });
  await check('Editor Find', async () => {
    await menuOn(page, onAlpha(), 'Find');
    await editor.locator('.find-widget.visible').waitFor();
    await page.keyboard.press('Escape');
  });
  await check('Editor Command Palette', async () => {
    await menuOn(page, onAlpha(), 'Command Palette');
    await page.locator('.palette__input, .quick-input-widget').first().waitFor();
    await page.keyboard.press('Escape');
  });
  await check('Editor Toggle Word Wrap', async () => {
    await openFile(page, 'long.txt');
    const long = page.locator('.monaco-editor:visible').first();
    await long.locator('.view-line', { hasText: 'word' }).first().waitFor();
    const rows = () => long.locator('.view-line').count();
    const before = await rows();
    await menuOn(page, long.locator('.view-line').first(), 'Toggle Word Wrap', { x: 20, y: 5 });
    await eventually(async () => (await rows()) !== before, 'No line changed');
  });
}

async function markdownMenu(page, app) {
  phase('Markdown context menu');
  await openFile(page, 'doc.md');
  const body = page.getByText('Plain words here.', { exact: true }).filter({ visible: true });
  await setClip(app, 'nothing');
  await menuOn(page, body, 'Select All');
  await menuOn(page, body, 'Copy');
  await clipHolds(app, 'Plain words', 'Markdown Select all and Copy');
  const text = page.getByText('Cut me here.', { exact: true }).filter({ visible: true });
  await text.click({ clickCount: 3 });
  await setClip(app, 'nothing');
  await menuOn(page, text, 'Cut');
  await clipHolds(app, 'Cut me here.', 'Markdown Cut');
  await text.waitFor({ state: 'detached' });
  await setClip(app, 'Pasted words.');
  await menuOn(page, body, 'Paste');
  await page.getByText('Pasted words.').filter({ visible: true }).first().waitFor();
}

async function htmlMenu(page, app, folder) {
  phase('HTML context menu');
  await openFile(page, 'page.html');
  const view = page.locator('webview:visible').first();
  await view.waitFor();
  await guestDrawn(app, 'Served page');
  const box = await view.boundingBox();
  const onPage = async (label) => {
    await page.mouse.click(box.x + 60, box.y + 30, { button: 'right' });
    await menuEntry(page, label).click();
  };
  // The page has the keys after a click in it; the menu over it must still hear Escape.
  await page.mouse.click(box.x + 60, box.y + 30);
  await page.mouse.click(box.x + 60, box.y + 30, { button: 'right' });
  await menuEntry(page, 'Reload').waitFor();
  await escapeInGuest(app);
  await menuEntry(page, 'Reload').waitFor({ state: 'detached' });
  /** The page tells the app of its selection a moment after Select all. */
  const copyPage = async () => {
    await onPage('Select all');
    await eventually(async () => {
      await page.mouse.click(box.x + 60, box.y + 30, { button: 'right' });
      const copy = menuEntry(page, 'Copy');
      await copy.waitFor();
      if (await copy.isEnabled()) return true;
      await escapeInGuest(app);
      await copy.waitFor({ state: 'detached' });
      return false;
    }, 'HTML Copy stays disabled after Select all');
    await menuEntry(page, 'Copy').click();
  };
  await setClip(app, 'nothing');
  await copyPage();
  await clipHolds(app, 'Served page', 'HTML Select all and Copy');
  await patchMain(app, ({ shell }) => {
    globalThis.__opened = [];
    shell.openExternal = async (url) => {
      globalThis.__opened.push(url);
    };
  });
  const link = async (label) => {
    await page.mouse.click(box.x + 40, box.y + 90, { button: 'right' });
    await menuEntry(page, label).click();
  };
  await link('Copy link address');
  await clipHolds(app, 'https://example.com/there', 'HTML Copy link address');
  await link('Open link externally');
  await eventually(
    async () => (await evaluateMain(app, () => globalThis.__opened)).length === 1,
    'HTML Open link externally',
  );
  await onPage('Find…');
  const find = page.locator('.term-find:visible input').first();
  await find.waitFor();
  await find.press('Escape');
  writeFileSync(join(folder, 'page.html'), PAGE.replace('Served page', 'Reloaded page'));
  // The app reloads a changed file by itself. Asked before that is over, the menu's Reload would be a second one
  // on top, and the right click below could meet it halfway.
  await guestDrawn(app, 'Reloaded page');
  await inGuest(app, `document.querySelector('h1').textContent = 'Before Reload'; 0`);
  await onPage('Reload');
  await guestDrawn(app, 'Reloaded page');
  await setClip(app, 'nothing');
  await copyPage();
  await clipHolds(app, 'Reloaded page', 'HTML Reload');
  await onPage('View source');
  await page.locator('.monaco-editor:visible .view-line', { hasText: '<h1>' }).first().waitFor();
}

async function planMenus(page, folder) {
  phase('Plan context menus');
  await showRightView(page, 'files');
  const pane = page.locator('#right-pane');
  const row = (name) => pane.locator('.filerow__name').getByText(name, { exact: true });
  await row('.conduit').click();
  await row('plans').click();
  await row('identity.md').click();
  const plan = page.locator('.plan__editor:visible').first();
  await plan.waitFor();
  await page.locator('.plancomment').getByRole('button', { name: 'Add comment' }).click();
  await page.keyboard.type('a remark');
  await page.keyboard.press('Control+Enter');
  const comment = page.locator('.plancomment [data-comment-id]').first();
  await menuOn(page, comment, 'Resolve');
  await comment.getByText('Resolved', { exact: true }).waitFor();
  await menuOn(page, comment, 'Delete');
  await comment.getByRole('button', { name: 'Yes', exact: true }).click();
  await comment.waitFor({ state: 'detached' });
  const nodes = plan.locator('.react-flow__node');
  await nodes.first().waitFor();
  const count = await nodes.count();
  const canvas = plan.locator('.react-flow__pane').first();
  await canvas.scrollIntoViewIfNeeded();
  await menuOn(page, canvas, 'Add node', { x: 12, y: 12 });
  await eventually(async () => (await nodes.count()) > count, 'Plan Add node added nothing');
  await eventually(
    () => readFileSync(join(folder, '.conduit', 'plans', 'identity.md'), 'utf8') !== PLAN,
    'Plan Add node was not written',
  );
  const written = () => readFileSync(join(folder, '.conduit', 'plans', 'identity.md'), 'utf8');
  const node = nodes.filter({ hasText: 'Web app' });
  await menuOn(page, node, 'Rename');
  await page.keyboard.press('Control+a');
  await page.keyboard.type('Shop front');
  await page.keyboard.press('Enter');
  await eventually(() => written().includes('Shop front'), 'Plan node Rename');
  const edges = plan.locator('.react-flow__edge');
  const wired = await edges.count();
  await menuOn(page, edges.first().locator('.react-flow__edge-interaction'), 'Relabel');
  await page.keyboard.press('Control+a');
  await page.keyboard.type('asks');
  await page.keyboard.press('Enter');
  await eventually(() => written().includes('asks'), 'Plan edge Relabel');
  await menuOn(page, edges.first().locator('.react-flow__edge-interaction'), 'Delete');
  await eventually(async () => (await edges.count()) < wired, 'Plan edge Delete');
  const before = await nodes.count();
  await menuOn(page, nodes.filter({ hasText: 'Shop front' }), 'Delete');
  await eventually(async () => (await nodes.count()) < before, 'Plan node Delete');
}

async function staging(page, folder) {
  phase('Changes and review: stage, unstage, discard');
  const git = (...args) => execFileSync('git', args, { cwd: folder, encoding: 'utf8' });
  // A plain status takes index.lock, which fails the app's own git while this polls.
  const status = () =>
    git('--no-optional-locks', 'status', '--porcelain', '--', 'kept.txt').slice(0, 2);
  const kept = () => {
    try {
      return readFileSync(join(folder, 'kept.txt'), 'utf8');
    } catch (error) {
      // Git takes the file away before it writes the old one.
      if (error.code === 'ENOENT') return null;
      throw error;
    }
  };
  writeFileSync(join(folder, 'kept.txt'), 'first\nsecond\n');
  await showRightView(page, 'changes');
  const pane = page.locator('#right-pane');
  await button(pane, 'Refresh changes').click();
  // Not sub/kept.txt, which the Files menu pasted.
  const row = pane.locator('.change', { hasText: 'kept.txt' }).filter({ hasNotText: 'sub/' });
  const act = async (label) => {
    const action = row.locator('.change__action', { hasText: new RegExp(`^${label}$`) });
    // The row moves between the groups: hovered before it has, the pointer is left behind.
    await action.waitFor({ state: 'attached' });
    await row.hover();
    await visibleControl(page, action, label);
    await action.click();
  };
  await act('Stage');
  await eventually(() => status() === 'M ', 'Stage file');
  await act('Unstage');
  await eventually(() => status() === ' M', 'Unstage file');

  await button(pane, 'Review changes').click();
  const card = page.locator('.review .rcard[data-path="kept.txt"]').first();
  await card.getByRole('button', { name: 'Stage', exact: true }).click();
  await eventually(() => status() === 'M ', 'Stage hunk');
  await page.getByRole('radio', { name: 'Staged', exact: true }).click();
  await card.getByRole('button', { name: 'Unstage', exact: true }).click();
  await eventually(() => status() === ' M', 'Unstage hunk');
  await page.getByRole('radio', { name: 'All', exact: true }).click();
  await card.locator('.rhunk__act--danger').click();
  const confirm = page.locator('.confirm');
  await eventually(async () => (await confirm.isVisible()) || status() === '', 'Discard hunk');
  if (await confirm.isVisible()) await confirm.locator('button').last().click();
  await eventually(() => kept() === 'first\n', 'Discard hunk left the change');

  // With the review open the right pane is its navigator, not the change list.
  await page.locator('.tabbar:visible [role="tab"]', { hasText: 'Review Changes' }).hover();
  await page
    .locator('.tabbar:visible [role="tab"]', { hasText: 'Review Changes' })
    .locator('.tab__close')
    .click();
  writeFileSync(join(folder, 'kept.txt'), 'first\nthird\n');
  await showRightView(page, 'changes');
  await button(pane, 'Refresh changes').click();
  await act('Discard');
  await eventually(async () => (await confirm.isVisible()) || status() === '', 'Discard file');
  if (await confirm.isVisible()) await confirm.locator('button').last().click();
  await eventually(() => kept() === 'first\n', 'Discard file left the change');
}

async function closeWindow(page, app) {
  phase('Window Close button');
  const windows = () =>
    evaluateMain(app, ({ BrowserWindow }) => BrowserWindow.getAllWindows().length);
  const [second] = await Promise.all([
    app.waitForEvent('window'),
    page.keyboard.press('Control+Shift+N'),
  ]);
  await eventually(async () => (await windows()) === 2, 'No second window');
  await button(second.locator('.winctl'), 'Close').click();
  await eventually(async () => (await windows()) === 1, 'Close left its window open');
}

const PLAN = readFileSync(new URL('../../../fixtures/plan-identity.md', import.meta.url), 'utf8');

let code = 0;
try {
  await twoEngines(
    'editor-controls-menus',
    async ({ page, app }) => {
      await page.setViewportSize({ width: 1440, height: 900 });
      const home = join(fixtureMkdtemp('editor-controls-menus'), 'near');
      makeRepo(home, 'local-branch');
      mkdirSync(join(home, 'sub'));
      mkdirSync(join(home, '.conduit', 'plans'), { recursive: true });
      writeFileSync(join(home, '.conduit', 'plans', 'identity.md'), PLAN);
      writeFileSync(join(home, 'doc.md'), '# Heading\n\nPlain words here.\n\nCut me here.\n');
      writeFileSync(join(home, 'page.html'), PAGE);
      writeFileSync(join(home, 'code.ts'), CODE);
      writeFileSync(join(home, 'long.txt'), LONG);
      await localEcho(page, home);
      await finding(page, 'Files row menu', () => filesMenu(page, app, home));
      const check = (what, run) => finding(page, what, run);
      await check('Editor menu', () => editorMenu(page, app, check));
      await finding(page, 'Markdown menu', () => markdownMenu(page, app));
      await finding(page, 'HTML menu', () => htmlMenu(page, app, home));
      await finding(page, 'Plan menus', () => planMenus(page, home));
      await finding(page, 'Staging', () => staging(page, home));
      await finding(page, 'Close window', () => closeWindow(page, app));
      assert.equal(found.length, 0, found.join('\n'));
    },
    {
      prepareDesktop: (dir) =>
        writeFileSync(join(dir, 'agents.json'), JSON.stringify([LINE_AGENT])),
    },
  );
} catch (error) {
  console.error(error);
  code = 1;
}
await finishScenario(code);
