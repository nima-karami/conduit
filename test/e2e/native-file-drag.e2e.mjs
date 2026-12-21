import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { waitFor } from './auto-save-helpers.mjs';
import { assert, evaluateMain, openSession, runScenario, showRightView } from './harness.mjs';
import {
  dragFilesTo,
  dropNativeFiles,
  nativeDropPoint,
  startFilesDrag,
} from './native-file-drag-helpers.mjs';
import { openFromExplorer } from './split-editor-helpers.mjs';

const project = mkdtempSync(join(tmpdir(), 'conduit-native-file-drag-'));
const file = join(project, 'drag.txt');
const folder = join(project, 'folder');
const extra = join(project, 'extra.txt');
const external = join(project, 'external.txt');
const destination = join(project, 'target');
const moveTarget = join(project, 'move-target');
const cancelFolder = join(project, 'cancel-target');
const returnTarget = join(project, 'return-target');
writeFileSync(file, 'dragged bytes');
writeFileSync(extra, 'second file');
writeFileSync(external, 'import bytes');
writeFileSync(join(project, 'editor.txt'), 'editor baseline');
mkdirSync(folder);
writeFileSync(join(folder, 'nested.txt'), 'nested bytes');
mkdirSync(destination);
mkdirSync(moveTarget);
mkdirSync(cancelFolder);
mkdirSync(returnTarget);
writeFileSync(join(cancelFolder, 'spring-child.txt'), 'spring fixture');

process.on('exit', () => rmSync(project, { recursive: true, force: true, maxRetries: 3 }));

await runScenario('native-file-drag', async ({ app, page, log }) => {
  await openSession(page, { path: project });
  await showRightView(page, 'files');
  const row = (path) =>
    page.locator(`.filerow[data-path=${JSON.stringify(path.replaceAll('\\', '/'))}]`);
  const fileRow = row(file);
  const folderRow = row(folder);
  const target = row(destination);
  const waitForTreeFiles = async (dir, ...paths) => {
    const folder = row(dir);
    if ((await folder.getAttribute('aria-expanded')) === 'false') await folder.click();
    await Promise.all(paths.map((path) => row(path).waitFor({ state: 'visible' })));
  };
  await fileRow.click();
  await folderRow.click({ modifiers: ['Control'] });
  const mixed = [file, folder];
  await startFilesDrag(page, folderRow, mixed);
  // This probe stops before the call to Electron. The real OS drag requires desktop input.
  const nativeLog = await evaluateMain(app, () => globalThis.__conduitNativeDragLog);
  assert(
    JSON.stringify([...nativeLog[0]].sort()) === JSON.stringify([...mixed].sort()),
    `main reached native start with both validated paths: ${JSON.stringify(nativeLog)}`,
  );

  await fileRow.click();
  await row(extra).click({ modifiers: ['Control'] });
  const files = [file, extra];
  await startFilesDrag(page, fileRow, files);
  await page.keyboard.down('Control');
  try {
    await dropNativeFiles(page, files, await nativeDropPoint(target), {
      ctrl: true,
      during: async () => {
        const highlighted = target.and(page.locator('.filerow--droptarget'));
        await highlighted.waitFor({ state: 'visible', timeout: 3000 });
        if (process.env.CONDUIT_DRAG_CAPTURES) {
          await page.screenshot({ path: join(process.env.CONDUIT_DRAG_CAPTURES, 'tree-drop.png') });
        }
      },
    });
  } finally {
    await page.keyboard.up('Control');
  }
  const copied = join(destination, 'drag.txt');
  const copiedExtra = join(destination, 'extra.txt');
  await waitFor(() => existsSync(copied) && existsSync(copiedExtra), 'copy into tree');
  await waitForTreeFiles(destination, copied, copiedExtra);
  assert(readFileSync(copied, 'utf8') === 'dragged bytes', 'Ctrl-drop copies file bytes');
  assert(existsSync(file) && existsSync(extra), 'Ctrl-drop preserves the originals');
  log('real mouse starts a mixed native batch; Ctrl-drop copies both selected files');

  await fileRow.click();
  await startFilesDrag(page, fileRow, [file]);
  await dropNativeFiles(page, [external], await nativeDropPoint(target));
  const imported = join(destination, 'external.txt');
  await waitFor(() => existsSync(imported), 'unmatched file is imported');
  await waitForTreeFiles(destination, imported);
  assert(existsSync(external) && existsSync(file), 'an unmatched drop uses the OS-copy route');

  await startFilesDrag(page, fileRow, [file]);
  await page.evaluate(() => window.dispatchEvent(new DragEvent('dragleave')));
  await dropNativeFiles(page, [file], await nativeDropPoint(row(returnTarget)));
  const returned = join(returnTarget, 'drag.txt');
  await waitFor(() => existsSync(returned), 'same file is imported after leaving');
  await waitForTreeFiles(returnTarget, returned);
  assert(existsSync(file), 'the fresh OS drop of the original file copies instead of moving it');

  await openFromExplorer(page, 'editor.txt');
  const editor = page.locator('.viewer__monaco .view-line').first();
  await startFilesDrag(page, fileRow, [file]);
  await dropNativeFiles(page, [file], await nativeDropPoint(editor, { x: 0.05 }));
  await editor.filter({ hasText: 'drag.txt' }).waitFor({ state: 'visible' });
  const editorText = await editor.textContent();
  const tail = page.locator('.tabbar .tabbar__tail').first();
  const tabs = await page.getByRole('tab').count();
  await dragFilesTo(page, fileRow, tail, [file]);
  assert(
    (await editor.textContent()) === editorText,
    'a bare tab strip drop leaves editor text alone',
  );
  assert((await page.getByRole('tab').count()) === tabs, 'a bare tab strip drop opens no tab');

  const field = page.getByPlaceholder('Search in files');
  await dragFilesTo(page, fileRow, field, [file]);
  assert(
    (await field.inputValue()).replaceAll('\\', '/') === file.replaceAll('\\', '/'),
    'controlled search field inserts the plain path',
  );
  await field.press('Control+A');
  await field.press('Backspace');
  await fileRow.waitFor({ state: 'visible' });
  log('same-window editor and text fields insert paths; tab chrome is inert');

  await startFilesDrag(page, fileRow, [file]);
  const cancelTarget = row(cancelFolder);
  await dropNativeFiles(page, [file], await nativeDropPoint(cancelTarget), {
    during: async () => {
      await row(join(cancelFolder, 'spring-child.txt')).waitFor({
        state: 'visible',
        timeout: 4000,
      });
      await page.keyboard.press('Escape');
      await row(join(cancelFolder, 'spring-child.txt')).waitFor({ state: 'hidden', timeout: 4000 });
      return false;
    },
  });
  assert(existsSync(file), 'Escape cancels the drag without moving the file');

  await dragFilesTo(page, fileRow, row(moveTarget), [file]);
  const moved = join(moveTarget, 'drag.txt');
  await waitFor(() => existsSync(moved), 'default drop moves the file');
  await waitForTreeFiles(moveTarget, moved);
  await fileRow.waitFor({ state: 'detached' });
  assert(!existsSync(file), 'default drop removes the old location');
  log('same-window default tree drop moves');
});
