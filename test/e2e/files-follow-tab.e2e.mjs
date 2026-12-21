/**
 * files-follow-tab — the Files tree follows the focused editor tab: it highlights that file,
 * expands its collapsed ancestors and scrolls it into view, without switching the right pane or
 * moving focus/selection (docs/specs/archive/2026-09-28-changes-active-highlight.md §14; plan Slice 2
 * AC-F1…F10). Real-app: the tree is windowed over one shared scroller and loaded by readDir.
 */
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  changeRow,
  commitBase,
  installTabHelpers,
  openChangesPanel,
  tabTitles,
  waitActiveTab,
} from './changes-fixture.mjs';
import { assert, openSession, runScenario, showRightView, waitForRepoGit } from './harness.mjs';
import { clickTerminalTab } from './nav-history-fixture.mjs';

const FILLER = Array.from({ length: 80 }, (_, i) => `f${String(i).padStart(2, '0')}.txt`);

function makeRepo() {
  const root = mkdtempSync(join(tmpdir(), 'conduit-fft-'));
  mkdirSync(join(root, 'src', 'deep'), { recursive: true });
  for (const f of ['a.txt', 'b.txt', 'zz.txt', ...FILLER]) writeFileSync(join(root, f), `${f}\n`);
  writeFileSync(join(root, 'src', 'deep', 'x.ts'), 'export const x = 1;\n');
  commitBase(root);
  writeFileSync(join(root, 'b.txt'), 'b changed\n');
  return root;
}

const SCROLLER = '.rightpane__scroll--files';
// src, deep, x.ts, a.txt, b.txt, zz.txt and the filler, with src/deep expanded.
const TREE_ROWS = 6 + FILLER.length;

const fileRow = (page, name) =>
  page
    .locator('.filerow', {
      has: page.locator('.filerow__name', { hasText: new RegExp(`^${name.replace('.', '\\.')}$`) }),
    })
    .first();

const revealedNames = (page) =>
  page.evaluate(() =>
    Array.from(
      document.querySelectorAll('.filerow--revealed'),
      (e) => e.querySelector('.filerow__name')?.textContent ?? null,
    ),
  );

async function expectRevealed(page, want, what) {
  const ok = await page
    .waitForFunction(
      (expected) =>
        JSON.stringify(
          Array.from(
            document.querySelectorAll('.filerow--revealed'),
            (e) => e.querySelector('.filerow__name')?.textContent ?? null,
          ),
        ) === JSON.stringify(expected),
      want,
      { timeout: 10000 },
    )
    .then(
      () => true,
      (error) => {
        if (error.name === 'TimeoutError') return false;
        throw error;
      },
    );
  if (ok) return;
  const got = await revealedNames(page);
  assert(false, `${what}: revealed rows ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);
}

async function waitRevealedInView(page, what) {
  const ok = await page
    .waitForFunction(
      (sel) => {
        const sc = document.querySelector(sel);
        const row = document.querySelector('.filerow--revealed');
        if (!sc || !row) return false;
        const a = sc.getBoundingClientRect();
        const b = row.getBoundingClientRect();
        return b.top >= a.top - 1 && b.bottom <= a.bottom + 1;
      },
      SCROLLER,
      { timeout: 8000 },
    )
    .then(
      () => true,
      () => false,
    );
  assert(ok, `${what}: the revealed row is not inside the Files scroller's visible rect`);
}

const expandedOf = (page, name) =>
  page.evaluate((n) => {
    const row = Array.from(document.querySelectorAll('.filerow')).find(
      (r) => r.querySelector('.filerow__name')?.textContent === n,
    );
    return row?.getAttribute('aria-expanded') ?? null;
  }, name);

async function activateTab(page, title) {
  const i = (await tabTitles(page)).indexOf(title);
  assert(i >= 0, `no tab titled "${title}" (tabs: ${JSON.stringify(await tabTitles(page))})`);
  await page.locator('.tabbar [role="tab"]').nth(i).click();
  await waitActiveTab(page, title);
}

const shownViewLabel = (page) =>
  page.evaluate(
    () =>
      document
        .querySelector('button[data-right-view][aria-pressed="true"]')
        ?.getAttribute('aria-label') ?? '',
  );

async function showFiles(page) {
  await showRightView(page, 'files');
  await page.locator('.files__bar').first().waitFor({ state: 'visible', timeout: 15000 });
}

/** Scroll the Files scroller until the named row mounts (the tree is windowed). */
async function scrollToRow(page, name) {
  // The tree re-windows after the scroll event, so a scroller already at its end is not stuck: the
  // row is still coming. The only end condition is the row being mounted.
  await page
    .waitForFunction(
      ({ sel, row }) => {
        const mounted = Array.from(document.querySelectorAll('.filerow__name')).some(
          (n) => n.textContent === row,
        );
        if (mounted) return true;
        const sc = document.querySelector(sel);
        if (sc) sc.scrollTop += sc.clientHeight / 2;
        return false;
      },
      { sel: SCROLLER, row: name },
      { polling: 'raf', timeout: 15000 },
    )
    .catch((error) => {
      if (error.name !== 'TimeoutError') throw error;
      throw new Error(`Files row ${name} never mounted while scrolling the tree`, {
        cause: error,
      });
    });
  await fileRow(page, name).scrollIntoViewIfNeeded();
}

async function assertAbsentFor(page, ms, forbidden, what, arg = null) {
  try {
    await page.waitForFunction(forbidden, arg, { timeout: ms });
    assert(false, `${what} appeared during the ${ms} ms observation window`);
  } catch (error) {
    if (error.name !== 'TimeoutError') throw error;
  }
}

async function openFromTree(page, name) {
  await scrollToRow(page, name);
  await fileRow(page, name).dblclick();
  await waitActiveTab(page, name);
}

const setScrollTop = (page, top) =>
  page.evaluate(
    ([sel, t]) => {
      const sc = document.querySelector(sel);
      if (sc) sc.scrollTop = t;
    },
    [SCROLLER, top],
  );

const treeState = (page) =>
  page.evaluate(() => ({
    selected: Array.from(document.querySelectorAll('.filerow--selected'), (e) => e.dataset.path),
    roving: document.querySelector('.filerow[tabindex="0"]')?.dataset.path ?? null,
    focusInPane: !!document.activeElement?.closest('.rightpane'),
  }));

runScenario('files-follow-tab', async ({ page, log }) => {
  const root = makeRepo();
  await installTabHelpers(page);
  await openSession(page, { path: root });
  await waitForRepoGit(page);
  await showFiles(page);
  await fileRow(page, 'src').waitFor({ state: 'visible', timeout: 20000 });
  const sectionLabel = (
    await page.locator('.files__collapse').first().getAttribute('aria-label')
  ).replace(/^Collapse /, '');

  // ── F10: a tree double-click open highlights the file ─────────────────────────
  await fileRow(page, 'src').click();
  await fileRow(page, 'deep').waitFor({ state: 'visible', timeout: 10000 });
  await fileRow(page, 'deep').click();
  await fileRow(page, 'x.ts').waitFor({ state: 'visible', timeout: 10000 });
  await openFromTree(page, 'x.ts');
  await expectRevealed(page, ['x.ts'], 'F10 double-click x.ts');
  await openFromTree(page, 'a.txt');
  await expectRevealed(page, ['a.txt'], 'F10 double-click a.txt');
  await openFromTree(page, 'zz.txt');
  await expectRevealed(page, ['zz.txt'], 'F10 double-click zz.txt');
  log('F10: tree double-click opens are revealed ✓');

  // ── F1: tab click and Ctrl+PageDown move the highlight ────────────────────────
  await activateTab(page, 'a.txt');
  await expectRevealed(page, ['a.txt'], 'F1 a.txt tab click');
  await page.locator('.tabbar [role="tab"][aria-selected="true"]').focus();
  await page.keyboard.press('Control+PageDown');
  await page.waitForFunction(() => window.__sd.active() !== 'a.txt', null, { timeout: 8000 });
  const next = await page.evaluate(() => window.__sd.active());
  await expectRevealed(page, [next], `F1 Ctrl+PageDown to "${next}"`);
  log(`F1: tab click and Ctrl+PageDown (→ ${next}) each reveal exactly that file ✓`);

  // ── F2: collapsed ancestors are expanded and the row scrolled into view ───────
  await activateTab(page, 'a.txt');
  await setScrollTop(page, 0);
  await fileRow(page, 'src').click();
  await page.waitForFunction(
    () =>
      Array.from(document.querySelectorAll('.filerow')).some(
        (r) =>
          r.querySelector('.filerow__name')?.textContent === 'src' &&
          r.getAttribute('aria-expanded') === 'false',
      ),
    null,
    { timeout: 5000 },
  );
  await activateTab(page, 'x.ts');
  await expectRevealed(page, ['x.ts'], 'F2 x.ts under a collapsed src');
  assert((await expandedOf(page, 'src')) === 'true', 'F2: src must be expanded');
  assert((await expandedOf(page, 'deep')) === 'true', 'F2: deep must be expanded');
  await waitRevealedInView(page, 'F2');
  log('F2: ancestors expanded, row in view ✓');

  // ── F4: activation never moves focus, selection or the roving row ─────────────
  // Both files sit near the top, so the selected `src` row stays mounted in the windowed tree
  // and a DOM read of the selection means what it says.
  await activateTab(page, 'a.txt');
  const before = await treeState(page);
  assert(!before.focusInPane, 'F4 precondition: focus is on the tab bar');
  assert(before.selected.length > 0, 'F4 precondition: a row is selected');
  await activateTab(page, 'x.ts');
  await expectRevealed(page, ['x.ts'], 'F4 x.ts tab');
  const after = await treeState(page);
  assert(!after.focusInPane, 'F4: focus moved into the right pane');
  assert(
    JSON.stringify(after.selected) === JSON.stringify(before.selected),
    `F4: selection changed ${JSON.stringify(before.selected)} → ${JSON.stringify(after.selected)}`,
  );
  assert(after.roving === before.roving, `F4: roving row ${before.roving} → ${after.roving}`);
  // A far activation scrolls the selected row out of the window; back at the top it must still be
  // the selection.
  await activateTab(page, 'zz.txt');
  await expectRevealed(page, ['zz.txt'], 'F4 far zz.txt tab');
  await waitRevealedInView(page, 'F4 far zz.txt tab');
  await setScrollTop(page, 0);
  await fileRow(page, 'src').waitFor({ state: 'visible', timeout: 5000 });
  const back = await treeState(page);
  assert(
    JSON.stringify(back.selected) === JSON.stringify(before.selected),
    `F4: selection after a far activation ${JSON.stringify(before.selected)} → ${JSON.stringify(back.selected)}`,
  );
  log('F4: focus, selection and roving row untouched ✓');

  // ── F7: a refresh with the same target does not scroll ────────────────────────
  // zz.txt is already the active tab (F4); re-target so its reveal scroll genuinely runs.
  await activateTab(page, 'a.txt');
  await activateTab(page, 'zz.txt');
  await expectRevealed(page, ['zz.txt'], 'F7 zz.txt tab');
  await waitRevealedInView(page, 'F7 precondition');
  await setScrollTop(page, 0);
  await page.locator(`.files__bar button[aria-label="Refresh ${sectionLabel}"]`).click();
  await assertAbsentFor(
    page,
    1500,
    () => (document.querySelector('.rightpane__scroll--files')?.scrollTop ?? -1) !== 0,
    'F7: a refresh with the same target scrolled the tree',
  );
  // Once its reveal has scrolled, the focused row is no longer pinned: a pin widens the window
  // contiguously, so a permanent one would mount every row between the top and zz.txt.
  const mounted = await page.evaluate(() => ({
    rows: document.querySelectorAll('.files-section__tree .filerow').length,
    zz: Array.from(document.querySelectorAll('.filerow__name')).some(
      (n) => n.textContent === 'zz.txt',
    ),
  }));
  assert(
    !mounted.zz && mounted.rows < TREE_ROWS,
    `F7: at the top with zz.txt focused, ${mounted.rows}/${TREE_ROWS} rows mounted (zz.txt mounted: ${mounted.zz})`,
  );
  await scrollToRow(page, 'zz.txt');
  await expectRevealed(page, ['zz.txt'], 'F7 after refresh');
  log(`F7: refresh keeps scrollTop; ${mounted.rows}/${TREE_ROWS} rows mounted at the top ✓`);

  // ── F5: a tab that maps to no file clears the highlight ───────────────────────
  await clickTerminalTab(page);
  await expectRevealed(page, [], 'F5 Terminal tab');
  log('F5: Terminal tab → no revealed row ✓');

  // ── F3 + F6: activation keeps the pane on Changes; mounting Files reveals ─────
  await openChangesPanel(page);
  await activateTab(page, 'zz.txt');
  assert((await shownViewLabel(page)).startsWith('Changes'), 'F3: the pane left Changes');
  await showFiles(page);
  await expectRevealed(page, ['zz.txt'], 'F6 Files remount');
  await waitRevealedInView(page, 'F6');
  log('F3: pane stays on Changes; F6: Files mount reveals and scrolls ✓');

  // A diff tab (from Changes) is followed too.
  await openChangesPanel(page);
  await (await changeRow(page, 'Changes', 'b.txt')).click();
  await waitActiveTab(page, 'b.txt (Working Tree)');
  await showFiles(page);
  await expectRevealed(page, ['b.txt'], 'b.txt diff tab');
  log('a diff tab reveals its file ✓');

  // ── F8: a section collapsed via its bar stays collapsed ───────────────────────
  await page.locator(`.files__bar button[aria-label="Collapse ${sectionLabel}"]`).click();
  await page
    .locator(`.files__bar button[aria-label="Expand ${sectionLabel}"]`)
    .waitFor({ state: 'visible', timeout: 5000 });
  await activateTab(page, 'x.ts');
  await assertAbsentFor(
    page,
    800,
    (label) =>
      document.querySelectorAll(`.files__bar button[aria-label="Expand ${label}"]`).length !== 1,
    'F8: activating a tab expanded a collapsed section',
    sectionLabel,
  );
  await expectRevealed(page, [], 'F8 collapsed section');
  await page.locator(`.files__bar button[aria-label="Expand ${sectionLabel}"]`).click();
  await expectRevealed(page, ['x.ts'], 'F8 after expanding the section');
  log('F8: collapsed section stays collapsed; expanding reveals ✓');

  // ── F9: an active search query survives a tab activation ──────────────────────
  const input = page.locator('.search__inputbox textarea');
  await input.click();
  await input.fill('zz');
  await activateTab(page, 'a.txt');
  await assertAbsentFor(
    page,
    500,
    () => document.querySelector('.search__inputbox textarea')?.value !== 'zz',
    'F9: activating a tab cleared the search query',
  );
  await input.fill('');
  await expectRevealed(page, ['a.txt'], 'F9 after clearing the search');
  log('F9: search query kept ✓');
});
