/**
 * A project opened through a linked folder on a Mac: an HTML file renders with its own styles, and
 * trusting the project starts its language server, a stand-in for gopls. Every name shown is the
 * one the project was opened by.
 */
import { chmodSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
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
});
const linked = join(root, 'linked');
symlinkSync(real, linked, 'dir');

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
  },
  {
    ...macProfile('mac-linked-folder'),
    env: { PATH: `${bin}${delimiter}${process.env.PATH}` },
  },
);
