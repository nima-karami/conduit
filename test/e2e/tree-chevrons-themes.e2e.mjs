/**
 * Tree chevrons in Aero and Neon: what a theme's own rules can break and a story can't drive.
 * tree-chevrons.e2e.mjs runs the whole matrix in the default theme, and the `Tree headers` stories
 * hold the resting geometry in every theme; neither emulates the media modes or a real hover in
 * these two. docs/specs/archive/2026-09-28-tree-chevrons.md §7 AC5, AC10, AC13.
 *   - exactly two Files headers, one per root
 *   - AC5  a chevron's transition is off under reduced motion and 0.1s otherwise, on both tabs
 *   - AC13 under forced colours every chevron's stroke is drawn and follows the forced colour
 *   - AC10 a hovered Changes row shows its actions, and they stay inside the row
 */

import { assert, e2ePlatformSupported, finishScenario, makeLog } from './harness.mjs';
import { showTab, withTrees } from './tree-chevrons-helpers.mjs';

const NAME = 'tree-chevrons-themes';
const log = makeLog(NAME);

const durations = (page) =>
  page.$$eval('.treechev', (cs) => [
    ...new Set(cs.map((c) => getComputedStyle(c).transitionDuration)),
  ]);

async function runTheme(theme) {
  const t = (msg) => `[${theme}] ${msg}`;
  await withTrees(theme, async (page) => {
    const headers = await page.locator('.files__bar').count();
    assert(headers === 2, t(`two Files headers, one per root: ${headers}`));

    for (const tab of ['Files', 'Changes']) {
      await showTab(page, tab);
      await page.waitForSelector('.treechev', { timeout: 10000 });
      await page.emulateMedia({ reducedMotion: 'reduce' });
      const reduced = await durations(page);
      await page.emulateMedia({ reducedMotion: 'no-preference' });
      const normal = await durations(page);
      assert(
        JSON.stringify(reduced) === '["0s"]' && JSON.stringify(normal) === '["0.1s"]',
        t(`AC5 ${tab} durations reduced ${reduced} / normal ${normal}`),
      );

      await page.emulateMedia({ forcedColors: 'active' });
      // Computed `color` is always a system colour under forced colours, so it can't fail; the
      // glyph's own stroke is what goes invisible if it stops following currentColor.
      const paints = await page.$$eval('.treechev', (cs) =>
        cs.map((c) => {
          const path = c.querySelector('path');
          return {
            stroke: path ? getComputedStyle(path).stroke : 'none',
            color: getComputedStyle(c).color,
          };
        }),
      );
      await page.emulateMedia({ forcedColors: 'none' });
      assert(
        paints.length > 0 &&
          paints.every(
            (p) => p.stroke !== 'none' && p.stroke !== 'rgba(0, 0, 0, 0)' && p.stroke === p.color,
          ),
        t(`AC13 ${tab} chevron strokes follow the forced colour: ${JSON.stringify(paints)}`),
      );
    }

    // The Changes tab is showing from the loop above.
    const row = page
      .locator('.repo-head[aria-label^="ref,"] + .repo-head__list .change')
      .filter({ has: page.locator('.change__file', { hasText: /^a\.ts$/ }) });
    await row.hover();
    const shown = await page
      .waitForFunction(
        (r) =>
          r.matches(':hover') &&
          getComputedStyle(r.querySelector('.change__row-actions')).opacity === '1',
        await row.elementHandle(),
        { timeout: 5000 },
      )
      .then(
        () => true,
        (error) => {
          if (error.name !== 'TimeoutError') throw error;
          return false;
        },
      );
    assert(shown, t('AC10 hovering the row shows its actions'));
    const rowBox = await row.boundingBox();
    const actBox = await row.locator('.change__row-actions').boundingBox();
    assert(
      actBox.y >= rowBox.y - 1 &&
        actBox.y + actBox.height <= rowBox.y + rowBox.height + 1 &&
        actBox.x >= rowBox.x - 1 &&
        actBox.x + actBox.width <= rowBox.x + rowBox.width + 1,
      t(`AC10 hovered row actions inside the row: ${JSON.stringify([rowBox, actBox])}`),
    );
    log(`${theme}: Files headers, AC5, AC13, AC10 hover ✓`);
  });
}

if (!e2ePlatformSupported()) {
  console.log(`[${NAME}] SKIP — suite does not run on this platform (macOS)`);
  await finishScenario(0);
}
let code = 0;
try {
  for (const theme of ['aero', 'neon']) await runTheme(theme);
  log('PASS ✓');
} catch (e) {
  if (e?.name === 'AssertionError') {
    log('FAIL ✗', e.message);
    code = 1;
  } else {
    console.error(`[${NAME}] ERROR:`, e?.message || e);
    if (e?.stack) console.error(e.stack);
    code = 2;
  }
}
await finishScenario(code);
