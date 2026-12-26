/**
 * Compare-refs dialog (real-app smoke). Spec 2026-06-30-review-compare-dialog.
 *
 * Crosses the renderer/host boundary: refs (branches/remotes/tags) are enumerated host-side and
 * the comparison is computed by git:rangeDiff with host-validated refs, so it can only be proven
 * against the built app — not the preview mock.
 *
 * Asserts: the dialog opens from the source picker's "Compare refs…" row; comparing tag↔branch,
 * remote↔local, and a pasted SHA renders the expected diff; the checked-out
 * branch is UNCHANGED (no-checkout guarantee, D); Swap flips the slots; identical endpoints disable
 * Compare; an unknown ref shows the error state with Retry; "Compare refs…" stays under a pressed
 * pointer while the commits load; a failed history read leaves the ref fields usable.
 *
 * GOTCHA (CLAUDE.md): the runner serves ./out — run `npm run build` before this scenario.
 * Teardown uses closeApp (NEVER a bare app.close(), which hangs on the quit-guard).
 */

import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  assert,
  closeApp,
  evaluateMain,
  openReview,
  openSession,
  runScenario,
} from '../../harness.mjs';
import { patchMain } from '../../main-process-patch.mjs';

function git(dir, ...args) {
  return execFileSync('git', args, { cwd: dir }).toString().trim();
}

function commit(dir, name, body, msg) {
  writeFileSync(join(dir, name), body);
  git(dir, 'add', '.');
  git(dir, 'commit', '-qm', msg);
  return git(dir, 'rev-parse', 'HEAD');
}

function makeRepo(dir) {
  // A separate "remote" repo with an unrelated main, fetched as origin/main.
  const remote = mkdtempSync(join(tmpdir(), 'conduit-compare-remote-'));
  git(remote, 'init', '-q', '-b', 'main');
  git(remote, 'config', 'user.email', 't@t');
  git(remote, 'config', 'user.name', 't');
  commit(remote, 'remote-only.txt', 'r1\nr2\n', 'remote work');

  mkdirSync(dir, { recursive: true });
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'config', 'user.email', 't@t');
  git(dir, 'config', 'user.name', 't');
  const initSha = commit(dir, 'seed.txt', 'seed\n', 'init seed');
  git(dir, 'tag', 'v1.0.0'); // v1.0.0 points at the seed commit
  // feature branch adds a file (main...feature shows feature-only.txt).
  git(dir, 'checkout', '-q', '-b', 'feature');
  commit(dir, 'feature-only.txt', 'a\nb\nc\n', 'add feature file');
  // Enough rows that the loaded picker is taller than a short window has room for.
  for (let i = 0; i < 12; i++) git(dir, 'commit', '--allow-empty', '-qm', `step ${i}`);
  git(dir, 'checkout', '-q', 'main');
  // main advances past the tag so v1.0.0...main is a non-empty diff.
  commit(dir, 'main-only.txt', 'm1\nm2\n', 'main work');
  git(dir, 'remote', 'add', 'origin', remote);
  git(dir, 'fetch', '-q', 'origin');
  return { initSha };
}

const DIALOG = '.compare-dialog';
const COMPARE_BTN = '.compare-dialog__actions .btn--primary';
const baseInput = `${DIALOG} .compare-dialog__slots .cmp-field:nth-child(1) .cmp-combo__input`;
const targetInput = `${DIALOG} .compare-dialog__slots .cmp-field:nth-child(3) .cmp-combo__input`;

async function pick(page, input, text) {
  await page.click(input);
  await page.fill(input, text);
  await page.locator(`.cmp-combo__menu .cmp-combo__row`).first().waitFor({
    state: 'visible',
    timeout: 5000,
  });
  await page.press(input, 'Enter');
}

/** Compare has no band button anymore: it is the picker's trailing "Compare refs…" row. */
async function openCompareDialog(page) {
  await page.click('.review__source');
  await page.locator('.commit-picker').first().waitFor({ state: 'visible', timeout: 8000 });
  await page
    .locator('.commit-picker__list .commit-picker__row', { hasText: 'Compare refs…' })
    .click();
  await page.locator(DIALOG).first().waitFor({ state: 'visible', timeout: 8000 });
}

/** Lets a step hold back the host's history replies, or turn them into failures. */
function controlHistory(app) {
  return patchMain(app, ({ BrowserWindow }) => {
    const { webContents } = BrowserWindow.getAllWindows()[0];
    const send = webContents.send.bind(webContents);
    let mode = 'pass';
    let held = [];
    webContents.send = (channel, msg, ...rest) => {
      if (msg?.type !== 'git:historyResult' || mode === 'pass') return send(channel, msg, ...rest);
      if (mode === 'hold') held.push([channel, msg, ...rest]);
      else send(channel, { ...msg, commits: [], state: 'error' }, ...rest);
    };
    globalThis.__setHistoryMode = (next) => {
      mode = next;
      const ready = held;
      held = [];
      if (mode === 'pass') for (const args of ready) send(...args);
    };
  });
}

const setHistoryMode = (app, mode) =>
  evaluateMain(app, (_electron, next) => globalThis.__setHistoryMode(next), mode);

const setHeight = (app, height) =>
  evaluateMain(
    app,
    ({ BrowserWindow }, next) => {
      const w = BrowserWindow.getAllWindows()[0];
      const [width, previous] = w.getContentSize();
      w.setContentSize(width, next);
      return previous;
    },
    height,
  );

/** Press on "Compare refs…" while the picker is loading, release after its commits land. */
async function pressCompareWhileLoading(app, page) {
  await setHistoryMode(app, 'hold');
  await page.click('.review__source');
  await page.locator('.commit-picker[aria-busy="true"]').waitFor({ state: 'visible' });
  const row = page.locator('.commit-picker__row', { hasText: 'Compare refs…' });
  const before = await row.boundingBox();
  await page.mouse.move(before.x + before.width / 2, before.y + before.height / 2);
  await page.mouse.down();
  await setHistoryMode(app, 'pass');
  await page.locator('.commit-picker[aria-busy="false"]').waitFor({ state: 'visible' });
  await page.locator('.commit-picker__sha').first().waitFor({ state: 'visible' });
  const after = await row.boundingBox();
  assert(
    after.y === before.y,
    `"Compare refs…" moved while the commits loaded: y ${before.y} → ${after.y}`,
  );
  await page.mouse.up();
  await page.locator(DIALOG).waitFor({ state: 'visible', timeout: 8000 });
}

/** The loaded list overflows this window, so its last row is only reachable by scrolling. */
async function wheelToLastCommit(page) {
  await page.click('.review__source');
  await page.locator('.commit-picker[aria-busy="false"]').waitFor({ state: 'visible' });
  const list = await page.locator('.commit-picker__list').boundingBox();
  await page.mouse.move(list.x + list.width / 2, list.y + 40);
  await page.mouse.wheel(0, 5000);
  await page.waitForFunction(
    () => {
      const menu = document.querySelector('.commit-picker')?.getBoundingClientRect();
      const last = [...document.querySelectorAll('.commit-picker__row')]
        .at(-1)
        ?.getBoundingClientRect();
      return menu && last && last.top >= menu.top && last.bottom <= menu.bottom;
    },
    null,
    { timeout: 5000 },
  );
  await page.keyboard.press('Escape');
  await page.locator('.commit-picker').waitFor({ state: 'detached' });
}

runScenario('review-compare', async ({ app, page, log }) => {
  const shot = join(tmpdir(), 'conduit-shot-compare-dialog.png');
  const root = mkdtempSync(join(tmpdir(), 'conduit-review-compare-'));
  const { initSha } = makeRepo(root);

  await openSession(page, { path: root.replace(/\\/g, '/') });
  await openReview(page);
  await page.locator('.review').first().waitFor({ state: 'visible', timeout: 10000 });
  log('Review tab open');

  const headBefore = git(root, 'rev-parse', '--abbrev-ref', 'HEAD');
  assert(headBefore === 'main', `expected to start on main; got ${headBefore}`);

  // 1) Open via the source picker's "Compare refs…" row → compare tag v1.0.0 ↔ branch main.
  await openCompareDialog(page);
  log('dialog open (via source picker)');
  await pick(page, baseInput, 'v1.0.0');
  await pick(page, targetInput, 'main');
  await page.screenshot({ path: shot });
  log(`screenshot (compare dialog): ${shot}`);
  await page.locator(`${COMPARE_BTN}:not([disabled])`).first().waitFor({ timeout: 5000 });
  await page.click(COMPARE_BTN);

  await page.locator('.review .rcard[data-path="main-only.txt"]').first().waitFor({
    state: 'visible',
    timeout: 15000,
  });
  log('tag↔branch (v1.0.0…main) renders main-only.txt ✓');

  // 2) Reopen via the source picker → remote origin/main ↔ local main.
  await openCompareDialog(page);
  log('dialog open (via source picker, remote↔local)');
  await pick(page, baseInput, 'origin/main');
  await pick(page, targetInput, 'main');
  await page.locator(`${COMPARE_BTN}:not([disabled])`).first().waitFor({ timeout: 5000 });
  await page.click(COMPARE_BTN);
  await page.locator('.review .rcard').first().waitFor({ state: 'visible', timeout: 15000 });
  log('remote↔local (origin/main…main) renders a diff ✓');

  // 3) Pasted SHA as base (the seed commit) ↔ main → main-only.txt.
  await openCompareDialog(page);
  await pick(page, baseInput, initSha);
  await pick(page, targetInput, 'main');
  await page.locator(`${COMPARE_BTN}:not([disabled])`).first().waitFor({ timeout: 5000 });
  await page.click(COMPARE_BTN);
  await page.locator('.review .rcard[data-path="main-only.txt"]').first().waitFor({
    state: 'visible',
    timeout: 15000,
  });
  log('pasted SHA ↔ main renders main-only.txt ✓');

  // No-checkout guarantee (D): nothing above touched the working branch.
  const headAfter = git(root, 'rev-parse', '--abbrev-ref', 'HEAD');
  assert(headAfter === 'main', `compare must not checkout; HEAD changed to ${headAfter}`);
  log('checked-out branch unchanged after all comparisons ✓');

  // 4) Swap flips Base/Target.
  await openCompareDialog(page);
  await pick(page, baseInput, 'v1.0.0');
  await pick(page, targetInput, 'feature');
  await page.click('.compare-dialog__swap');
  const swapped = await page.evaluate(
    ({ b, t }) => ({
      base: document.querySelector(b)?.value,
      target: document.querySelector(t)?.value,
    }),
    { b: baseInput, t: targetInput },
  );
  assert(
    swapped.base === 'feature' && swapped.target === 'v1.0.0',
    `swap should flip slots; got ${JSON.stringify(swapped)}`,
  );
  log('Swap flips Base/Target ✓');

  // 5) Identical endpoints → Compare disabled.
  await pick(page, baseInput, 'main');
  await pick(page, targetInput, 'main');
  const disabled = await page.getAttribute(COMPARE_BTN, 'disabled');
  assert(disabled !== null, 'identical endpoints must disable Compare');
  log('identical endpoints disable Compare ✓');

  // 6) Unknown ref (a valid-shaped but nonexistent SHA) → error state with Retry.
  await page.fill(baseInput, '');
  await pick(page, baseInput, 'main');
  const bogus = 'deadbeefdeadbeefdeadbeefdeadbeefdeadbeef';
  await page.click(targetInput);
  await page.fill(targetInput, bogus);
  await page.locator(`.cmp-combo__menu .cmp-combo__row`).first().waitFor({
    state: 'visible',
    timeout: 5000,
  });
  await page.press(targetInput, 'Enter');
  await page.locator(`${COMPARE_BTN}:not([disabled])`).first().waitFor({ timeout: 5000 });
  await page.click(COMPARE_BTN);
  await page.waitForFunction(
    () =>
      /couldn't compare/i.test(
        document.querySelector('.review .emptystate__title')?.textContent ?? '',
      ),
    null,
    { timeout: 15000 },
  );
  await page.locator('.review .emptystate .btn--primary').first().waitFor({
    state: 'visible',
    timeout: 5000,
  });
  log('unknown ref shows the error state with Retry ✓');

  // 7) The picker's Compare row holds still while commits load, at full height and in a window too
  // short for the loaded list.
  await controlHistory(app);
  await pressCompareWhileLoading(app, page);
  log('"Compare refs…" keeps its place while commits load ✓');
  await page.click('.compare-dialog__actions .btn:not(.btn--primary)');
  await page.locator(DIALOG).waitFor({ state: 'detached' });
  const fullHeight = await setHeight(app, 560);
  await page.waitForFunction(() => window.innerHeight <= 560);
  await pressCompareWhileLoading(app, page);
  log('"Compare refs…" keeps its place in a short window ✓');
  await page.click('.compare-dialog__actions .btn:not(.btn--primary)');
  await page.locator(DIALOG).waitFor({ state: 'detached' });
  await wheelToLastCommit(page);
  log('the last commit scrolls into view in a short window ✓');
  await setHeight(app, fullHeight);
  await page.waitForFunction((h) => window.innerHeight >= h, fullHeight);

  // 8) A failed history read costs the commit rows only: refs and a pasted SHA still compare.
  await setHistoryMode(app, 'fail');
  await openCompareDialog(page);
  const notice = page.locator('.compare-dialog__status--error');
  await notice.waitFor({ state: 'visible', timeout: 15000 });
  await pick(page, targetInput, 'main');
  await pick(page, baseInput, initSha);
  await setHistoryMode(app, 'pass');
  await notice.getByRole('button', { name: 'Retry' }).click();
  await notice.waitFor({ state: 'detached' });
  await page.click(`${COMPARE_BTN}:not([disabled])`);
  await page
    .locator('.review .rcard[data-path="main-only.txt"]')
    .first()
    .waitFor({ state: 'visible', timeout: 15000 });
  log('a failed history read keeps the fields, and Retry clears it ✓');

  log(
    'PASS ✓ review-compare: dialog from icon+row, tag/remote/SHA compare, no-checkout, swap, identical, error',
  );
  await closeApp(app, page);
});
