import { fileRowByName, scrollToRow } from '../../helpers/file-tree.mjs';
/**
 * Explorer state + reveal-on-open (real-app smoke).
 *
 * Covers two reported bugs:
 *  - #2: switching the active session must NOT collapse the file tree. Each project's
 *    expansion state is cached and restored, so switching back to a session shows the
 *    tree as you left it.
 *  - #3: opening a file from anywhere (here: the in-pane search) reveals it in the tree —
 *    the Files tab activates, the ancestor folders auto-expand, and the file row is
 *    highlighted.
 *
 * Driven against the REAL app (a sample project is opened), so the
 * readDir/dirEntries host round-trips and the reveal expansion loop are exercised for real.
 */

import { basename, join } from 'node:path';
import { assert, openFileSearch, openSession, runScenario, showRightView } from '../../harness.mjs';
import { sampleProject } from '../../helpers/sample-project.mjs';

const project = sampleProject();

const NAME_A = basename(project); // the root session's label

runScenario('explorer', async ({ page, log }) => {
  // Two sessions rooted at DIFFERENT folders, so switching changes the explorer root.
  const sidA = await openSession(page, { path: project });
  log('session A (repo root) =', sidA);
  const sidB = await openSession(page, { path: join(project, 'apps', 'engine') });
  log('session B (engine) =', sidB);

  // Switch the right pane to the Files tab.
  await showRightView(page, 'files');

  const activate = async (id) => {
    const card = `.session[data-sessionid="${id}"]`;
    await page.locator(card).click();
    await page.locator(`${card}.session--active`).waitFor({ state: 'visible' });
  };

  // ── Bug #2: tree state survives a session switch ──────────────────────────────
  await activate(sidA);
  await page.locator('.filerow').first().waitFor({ state: 'attached', timeout: 20000 });
  await fileRowByName(page, 'apps').first().waitFor({ state: 'attached', timeout: 20000 });

  // Expand the renderer's ancestors and wait for a stable child to appear.
  for (const folder of ['packages', 'client']) {
    await fileRowByName(page, folder).first().click();
  }
  await fileRowByName(page, 'agent-setup').first().waitFor({ state: 'attached', timeout: 20000 });
  log('expanded packages/client/ (agent-setup visible) ✓');

  // Switch to B (a different project root) — its tree has no 'apps'.
  await activate(sidB);
  await fileRowByName(page, 'apps').first().waitFor({ state: 'detached', timeout: 20000 });
  await fileRowByName(page, 'agent-identity').first().waitFor({ state: 'visible' });
  log('switched to session B (engine) ✓');

  // Switch back to A. The expansion must be restored WITHOUT re-clicking its ancestors.
  await activate(sidA);
  const restored = await fileRowByName(page, 'agent-setup')
    .first()
    .waitFor({ state: 'attached', timeout: 20000 })
    .then(() => true)
    .catch(() => false);
  assert(
    restored,
    'packages/client/ should still be expanded after switching session away and back',
  );
  log('tree expansion restored after session switch ✓');

  // ── Bug #3: opening from search reveals + highlights in the tree ──────────────
  // Collapse the home section (D3: every subfolder with it) so the reveal genuinely has to
  // re-expand the section and its ancestors.
  await page.locator(`.files__bar button[aria-label="Collapse ${NAME_A}"]`).click();
  await page
    .locator(`.files__bar button[aria-label="Expand ${NAME_A}"]`)
    .waitFor({ state: 'visible', timeout: 5000 });
  await fileRowByName(page, 'agent-setup')
    .first()
    .waitFor({ state: 'detached', timeout: 10000 })
    .catch(() => {});

  // Search for a token that lives in packages/client/shell/right-pane.tsx (four levels deep). If a
  // refactor deletes it the wait below just times out, as if search hung — check `git grep -w`.
  const token = ['nextStatus', 'Text'].join('');
  // Scope the search to the target file: this checks reveal-on-open, not walk speed, and a
  // whole-repo walk races the product's 2s search budget on a cold runner disk.
  const input = await openFileSearch(page);
  await page.locator('.search__filterstoggle').click();
  await page.locator('.search__glob').first().fill('packages/client/shell/right-pane.tsx');
  await input.click();
  await input.fill(token);
  const stoppedEarly = page.locator('.search .emptystate__title', {
    hasText: 'Search stopped early',
  });
  await page
    .locator('.searchmatch')
    .first()
    .or(stoppedEarly)
    .waitFor({ state: 'visible', timeout: 20000 });
  assert(
    !(await stoppedEarly.isVisible()),
    'find-in-files over one included file must not stop early',
  );
  log('search produced results ✓');

  // Open the hit — this routes through the same openFile path every opener uses.
  await page.locator('.searchmatch').first().click();

  // The reveal should: switch to the tree (search cleared), expand ancestors, highlight file.
  const revealed = page.locator('.filerow--revealed');
  await revealed.first().waitFor({ state: 'attached', timeout: 20000 });
  const revealedName = await revealed.first().locator('.filerow__name').innerText();
  assert(
    revealedName.trim() === 'right-pane.tsx',
    `revealed row should be right-pane.tsx, got "${revealedName}"`,
  );

  // The reveal can scroll the parent outside the virtual window.
  await page.locator('.rightpane__scroll--files').evaluate((el) => {
    el.scrollTop = 0;
  });
  const parent = await scrollToRow(page, 'shell');
  assert(
    (await parent.getAttribute('aria-expanded')) === 'true',
    'the shell folder should be expanded',
  );

  // Search results were cleared (we're back on the tree, not the results list).
  await page
    .locator('.searchmatch')
    .first()
    .waitFor({ state: 'detached', timeout: 5000 })
    .catch(() => {});
  const stillSearching = await page.locator('.searchmatch').count();
  assert(stillSearching === 0, 'search results should be cleared after revealing the file');
  log('reveal-on-open: ancestors expanded + file highlighted + search cleared ✓');
});
