/**
 * review-navigator — the first-class Review surface (spec 2026-07-02-review-changes-first-class):
 * a diffstat SUMMARY header (`N files changed · +X −Y`) and a file NAVIGATOR (click a changed
 * file → its card scrolls into view + expands). Real-app: crosses the working-tree diff IPC and
 * the windowed scroll-to-file path the mock shell can't exercise.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { assert, openReview, openSession, runScenario, showRightView } from '../../harness.mjs';

const git = (dir, ...a) => execFileSync('git', a, { cwd: dir, encoding: 'utf8' }).trim();

runScenario('review-navigator', async ({ page, log }) => {
  const shot = join(tmpdir(), 'conduit-shot-review-navigator.png');
  const root = mkdtempSync(join(tmpdir(), 'conduit-review-nav-'));

  // Baseline commit, then a mix of uncommitted edits/adds/delete for a multi-file diffstat.
  const base = {
    'alpha.ts': `${Array.from({ length: 20 }, (_, i) => `const a${i} = ${i};`).join('\n')}\n`,
    'beta.ts': 'export const beta = 1;\n',
    'gamma.md': '# Gamma\n\nold line\n',
    'delete-me.txt': 'remove this file\n',
  };
  git(root, 'init', '-q');
  for (const [f, c] of Object.entries(base)) writeFileSync(join(root, f), c);
  git(root, 'add', '.');
  git(root, '-c', 'user.email=e2e@conduit.test', '-c', 'user.name=e2e', 'commit', '-qm', 'base');
  writeFileSync(
    join(root, 'alpha.ts'),
    `${Array.from({ length: 30 }, (_, i) => `const a${i} = ${i * 2};`).join('\n')}\n`,
  );
  writeFileSync(join(root, 'gamma.md'), '# Gamma\n\nnew line\nanother new line\n');
  writeFileSync(join(root, 'newfile.tsx'), 'export const New = () => null;\n');
  unlinkSync(join(root, 'delete-me.txt'));

  await openSession(page, { path: root.replace(/\\/g, '/') });
  await openReview(page);
  await page.locator('.review .rcard').first().waitFor({ state: 'visible', timeout: 15000 });

  // (1) Diffstat summary header: "N files · +X −Y" (design 5b).
  const summary = (await page.textContent('.review__sub'))?.trim() ?? '';
  log(`diffstat header: "${summary}"`);
  assert(/\d+\s+files?\b/.test(summary), `header should read "N files"; got "${summary}"`);
  assert(
    /\+\d+/.test(summary) && /\d+/.test(summary),
    `header should carry +ins −del; got "${summary}"`,
  );

  // (2) The file list lives in the right pane now (spec 2026-09-05-review-mode), auto-opened on
  // entering review mode. Collapsing/reopening the pane (Mod+Shift+E) leaves the Review header
  // and action bar in place — they are independent of pane visibility. A visibility toggle is
  // not a mode transition, so reopening does not reassert the Changes tab on its own (spec
  // §2.1) — the header's panel toggle is what a user reaches for, so this exercises that too.
  await page
    .locator('.rightpane .review__navrow')
    .first()
    .waitFor({ state: 'visible', timeout: 8000 });
  await page.keyboard.press('Control+Shift+E');
  await page.locator('.rightpane').first().waitFor({ state: 'detached', timeout: 8000 });
  await page.locator('.review__head').first().waitFor({ state: 'visible', timeout: 8000 });
  await page.locator('.review__actionbar').first().waitFor({ state: 'visible', timeout: 8000 });
  await page.keyboard.press('Control+Shift+E');
  await page.locator('.rightpane').first().waitFor({ state: 'visible', timeout: 8000 });
  // openReview enters from the Changes tab; put the pane on Files so the panel button's
  // "Show changes" path is the one exercised, as the old tab-row entry left it.
  await showRightView(page, 'files');
  await page
    .locator('.rightpane .review__navrow')
    .first()
    .waitFor({ state: 'detached', timeout: 8000 });
  await page.click('.review__panel');
  await page
    .locator('.rightpane .review__navrow')
    .first()
    .waitFor({ state: 'visible', timeout: 8000 });
  const { navRows, cardCount } = await page.evaluate(() => ({
    navRows: document.querySelectorAll('.rightpane .review__navrow').length,
    cardCount: document.querySelectorAll('.review .rcard').length,
  }));
  log(`navigator rows: ${navRows} (cards: ${cardCount})`);
  assert(navRows >= 4, `expected ≥4 navigator rows, got ${navRows}`);
  await page.screenshot({ path: shot });
  log(`screenshot: ${shot}`);

  // (3) Click the last file in the navigator → its card scrolls into the viewport and expands.
  const lastPath = await page.evaluate(() => {
    const rows = document.querySelectorAll('.rightpane .review__navrow');
    return rows[rows.length - 1]?.getAttribute('data-path') ?? '';
  });
  assert(lastPath, 'navigator row should carry a data-path');
  await page.locator('.rightpane .review__navrow').last().locator('.review__navbtn').click();
  // The target card must be in the scroll viewport (top within the review body) after the jump.
  await page.waitForFunction(
    (p) => {
      const card = document.querySelector(`.review .rcard[data-path="${p}"]`);
      const scroll = document.querySelector('.review__scroll');
      if (!card || !scroll) return false;
      const c = card.getBoundingClientRect();
      const s = scroll.getBoundingClientRect();
      return c.top >= s.top - 4 && c.top < s.bottom;
    },
    lastPath,
    { timeout: 8000 },
  );
  log(`jumped to "${lastPath}" — card scrolled into view ✓`);

  // (4) Per-file reviewed tracking (D9): ticking a row moves the meter and marks the card. Both
  // ends read the SAME set, which only holds across the windowed card list in the real app.
  const before = (await page.textContent('.review__count'))?.trim() ?? '';
  assert(/^0 \/ \d+ reviewed$/.test(before), `meter should start at 0; got "${before}"`);
  await page.locator('.rightpane .review__navrow').first().locator('.review__check').click();
  const firstPath = await page.evaluate(
    () => document.querySelector('.rightpane .review__navrow')?.getAttribute('data-path') ?? '',
  );
  await page.waitForFunction(
    (p) =>
      /^1 \/ \d+ reviewed$/.test(document.querySelector('.review__count')?.textContent ?? '') &&
      document
        .querySelector(`.review .rcard[data-path="${p}"] .rcard__reviewed`)
        ?.getAttribute('aria-pressed') === 'true',
    firstPath,
    { timeout: 8000 },
  );
  log(`reviewed meter + card button agree on "${firstPath}" ✓`);

  // (5) Working-tree source ⇒ the action bar offers Stage all + the overflow (Discard all…),
  // D10. Hidden for a commit, which has nothing to accept — covered by the visual harness's
  // review-commit scene.
  const actionBar = await page.evaluate(() => ({
    stageAll: !!document.querySelector('.review__actionbar .review__stageall'),
    barMore: !!document.querySelector('.review__actionbar .review__barmore'),
  }));
  assert(
    actionBar.stageAll && actionBar.barMore,
    'working-tree review must offer Stage all + the overflow menu',
  );
  log('Stage all / overflow present in the action bar on the working tree ✓');

  log('PASS ✓ review-navigator: diffstat, file list, reviewed meter, action bar');
});
