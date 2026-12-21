/**
 * The fixture and launch the tree-chevron scenarios share. NOT a scenario: the runner only picks
 * up `*.e2e.mjs`.
 */

import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { commitBase, git } from './changes-fixture.mjs';
import {
  launchApp,
  openChangesTab,
  openSession,
  profileDir,
  removeDir,
  showRightView,
} from './harness.mjs';

/** A repo with a folder row, a file row at depth 0, one unstaged and one staged change. */
function makeRepo(dir) {
  mkdirSync(join(dir, 'src', 'deep'), { recursive: true });
  writeFileSync(join(dir, 'README.md'), '# fixture\n');
  writeFileSync(join(dir, 'src', 'deep', 'a.ts'), 'export const a = 1;\n');
  commitBase(dir);
  writeFileSync(join(dir, 'src', 'deep', 'a.ts'), 'export const a = 2;\n');
  writeFileSync(join(dir, 'src', 'new.ts'), 'export const n = 1;\n');
  git(dir, 'add', 'src/new.ts');
}

export async function showTab(page, name) {
  if (name === 'Changes') return openChangesTab(page);
  await showRightView(page, 'files');
  await page.waitForSelector('.files__bar', { state: 'visible', timeout: 15000 });
}

/**
 * Launches on a fresh profile in `theme` (a hidden window doesn't repaint on a live theme swap)
 * with a session on `home` and an attached `ref`, both repos listed in Changes and in Files.
 * Runs `body(page)`, then cleans up whatever happened.
 */
export async function withTrees(theme, body) {
  const work = mkdtempSync(join(tmpdir(), 'conduit-tc-'));
  const home = join(work, 'home');
  const ref = join(work, 'ref');
  makeRepo(home);
  makeRepo(ref);
  const userDataDir = profileDir('tc');
  writeFileSync(
    join(userDataDir, 'settings.json'),
    JSON.stringify({ version: 1, settings: { theme, restoreSessions: false } }),
  );
  const launched = await launchApp({ userDataDir });
  try {
    const { page } = launched;
    await openSession(page, { path: home, roots: [home, ref] });
    await openChangesTab(page);
    await page.waitForSelector('.change', { timeout: 20000 });
    await showTab(page, 'Files');
    await page.waitForSelector('.files-section__tree .filerow', { timeout: 15000 });
    await body(page);
  } finally {
    await launched.cleanup();
    await removeDir(work);
  }
}
