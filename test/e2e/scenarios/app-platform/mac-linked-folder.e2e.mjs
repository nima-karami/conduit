/**
 * A project opened through a linked folder on a Mac: an HTML file renders with its own styles, and
 * trusting the project starts its language server, a stand-in for gopls. Every name shown is the
 * one the project was opened by. A save that is refused keeps the typed text and says why.
 */
import {
  chmodSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { delimiter, join } from 'node:path';
import { openDoc } from '../../goto-matrix.mjs';
import {
  assert,
  evaluateMain,
  openSession,
  REPO,
  runScenario,
  showRightView,
} from '../../harness.mjs';
import { disk, isDirty, modelValue, openFile, setMode } from '../../helpers/auto-save-helpers.mjs';
import { lsp, trustViaHost, waitServerState } from '../../helpers/lsp-fixture.mjs';
import {
  fixtureRoot,
  macProfile,
  makeFolder,
  readyPage,
  until,
} from '../../helpers/mac-app-helpers.mjs';

const root = fixtureRoot('mac-linked-folder');
const real = makeFolder(root, 'real', {
  'go.mod': 'module stub\n',
  'main.go': 'package main\n',
  'page.html':
    '<!doctype html><title>Linked</title><link rel="stylesheet" href="page.css"><h1 id="h">Linked</h1>\n',
  'page.css': '#h{color:rgb(9,8,7)}\n',
  'notes.txt': 'one\n',
});
const linked = join(root, 'linked');
symlinkSync(real, linked, 'dir');
const away = makeFolder(root, 'away', {});

const bin = join(root, 'bin');
mkdirSync(bin);
const stub = readFileSync(join(REPO, 'test/e2e/fixtures/stub-gopls.cjs'), 'utf8');
writeFileSync(join(bin, 'gopls'), `#!${process.execPath}\n${stub}`);
chmodSync(join(bin, 'gopls'), 0o755);

await runScenario(
  'mac-linked-folder',
  async ({ app, page: first, log }) => {
    const page = await readyPage(first);
    const sid = await openSession(page, { path: linked });

    await showRightView(page, 'files');
    await page.locator('.filerow', { hasText: 'page.html' }).first().click();
    const color = () =>
      evaluateMain(app, async ({ webContents }) => {
        const guest = webContents.getAllWebContents().find((c) => c.getType() === 'webview');
        return guest
          ?.executeJavaScript(`getComputedStyle(document.querySelector('#h')).color`)
          .catch(() => null);
      });
    await until(async () => (await color()) === 'rgb(9, 8, 7)', 'the page with its own styles');
    log('an HTML file renders with its styles ✓');

    const main = join(linked, 'main.go');
    await openDoc(app, page, sid, main);
    await waitServerState(page, 'go', 'restricted', log);
    await trustViaHost(page, main, 'go', log);
    const server = await waitServerState(page, 'go', 'ready', log);
    assert(server.root === linked, `the server is shown at ${server.root}`);
    const answer = JSON.stringify(
      await lsp(page, {
        type: 'lsp:request',
        requestId: 'linked-1',
        path: main,
        version: 1,
        op: 'hover',
        line: 0,
        character: 1,
      }),
    );
    assert(answer.includes('stub: package main'), `the hover answered ${answer}`);
    log('a trusted project has its language server ✓');

    await setMode(page, 'off');
    await openFile(page, 'notes.txt');
    await page.locator('.viewer__monaco .monaco-editor').first().click();
    await page.keyboard.press('Meta+ArrowUp');
    await page.keyboard.type('mine ');
    const notes = join(real, 'notes.txt');
    rmSync(notes);
    symlinkSync(join(away, 'later.txt'), notes);
    await page.keyboard.press('Meta+s');
    const refused = page.locator('.viewer__banner--error', { hasText: "can't tell where" });
    await refused.waitFor({ timeout: 10000 });
    assert(await isDirty(page, 'notes.txt'), 'a refused save keeps the unsaved dot');
    await page.keyboard.type('and more ');
    const kept = await modelValue(page, 'notes.txt');
    assert(kept === 'mine and more one\n', `the editor holds "${kept}"`);
    assert(readdirSync(away).length === 0, 'nothing was written where the link leads');
    assert(lstatSync(notes).isSymbolicLink(), 'the link is still there');
    rmSync(notes);
    await page.keyboard.press('Meta+s');
    await until(async () => !(await isDirty(page, 'notes.txt')), 'the save to work again');
    assert(disk(real, 'notes.txt') === 'mine and more one\n', 'the whole text is saved');
    log('a refused save keeps the text and says why ✓');
  },
  {
    ...macProfile('mac-linked-folder'),
    env: { PATH: `${bin}${delimiter}${process.env.PATH}` },
  },
);
