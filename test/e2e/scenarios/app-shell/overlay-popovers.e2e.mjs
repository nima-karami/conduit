import { pauseOverlaySpinners } from '../../hidden-window-frames.mjs';
/**
 * overlay-popovers (spec docs/specs/archive/2026-09-07-overlay-layers.md, plan
 * docs/plans/2026-09-07-overlay-layers.plan.md T3.0) — real-app proof that the compare-refs
 * combobox list escapes its clipping ancestors by portaling through `Popover`.
 *
 * Findings covered (numbering matches the spec's table):
 *   2. The compare-refs ref combobox's listbox is clipped by the dialog's clipped corner at the
 *      base commit (it renders inline, `position: absolute` inside `.cmp-combo`). After the fix
 *      it is a `Popover` portaled to `document.body`.
 *
 * Not `runScenario`-based: it seeds its profile BEFORE first paint, and `runScenario` launches
 * with no profile hook, so this file drives `launchApp`/`closeApp` directly.
 *
 * Windows only, real app — see CLAUDE.md (run alone on a quiet machine).
 */

import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  assert,
  closeApp,
  finishScenario,
  launchApp,
  makeLog,
  openReview,
  openSession,
  profileDir,
} from '../../harness.mjs';

const log = makeLog('overlay-popovers');

function git(dir, ...args) {
  return execFileSync('git', args, { cwd: dir, encoding: 'utf8' }).trim();
}

function seedProfile() {
  const dir = profileDir('overlay-popovers');
  writeFileSync(
    join(dir, 'settings.json'),
    JSON.stringify({ version: 1, settings: { restoreSessions: false } }),
  );
  return dir;
}

let launched;
try {
  launched = await launchApp({ userDataDir: seedProfile() });
  const { app, page } = launched;
  await pauseOverlaySpinners(page);

  // ── (2) Compare ref combobox list must not be clipped ───────────────────────────
  const rootA = mkdtempSync(join(tmpdir(), 'conduit-overlay-popovers-cmp-'));
  writeFileSync(join(rootA, 'seed.txt'), 'seed\n');
  git(rootA, 'init', '-q', '-b', 'main');
  git(rootA, 'config', 'user.email', 't@t');
  git(rootA, 'config', 'user.name', 't');
  git(rootA, 'add', '.');
  git(rootA, 'commit', '-qm', 'init seed');
  writeFileSync(join(rootA, 'seed.txt'), 'seed changed\n');

  await openSession(page, { path: rootA });
  await openReview(page);
  await page.locator('.review').first().waitFor({ state: 'visible', timeout: 10000 });
  log('session A open, Review tab open ✓');

  // The commit picker is one of the three menus that portal themselves and carry `.ctxmenu`
  // WITHOUT `.popover` — they position with inline left/top, so they need `.ctxmenu` to keep a
  // positioning scheme of its own. Measure against the trigger: a menu that lost `position:
  // fixed` lands in body flow (below the fold), and every click-based assertion still passes
  // because Playwright scrolls a target into view first.
  await page.click('.review__source');
  await page.locator('.commit-picker').first().waitFor({ state: 'visible', timeout: 8000 });
  const anchored = await page.evaluate(() => {
    // measured while the picker is open, before the Compare row is clicked
    const menu = document.querySelector('.commit-picker');
    const trigger = document.querySelector('.review__source');
    if (!menu || !trigger) return null;
    const m = menu.getBoundingClientRect();
    const t = trigger.getBoundingClientRect();
    return {
      pos: getComputedStyle(menu).position,
      z: getComputedStyle(menu).zIndex,
      menu: { x: m.x, y: m.y, w: m.width, h: m.height, bottom: m.bottom },
      trigger: { x: t.x, y: t.y, bottom: t.bottom },
      vp: { w: window.innerWidth, h: window.innerHeight },
    };
  });
  assert(!!anchored, 'the commit picker and its trigger must both be present');
  log(`wrapper-menu placement: ${JSON.stringify(anchored)}`);
  assert(
    anchored.pos === 'fixed',
    `a self-portaling wrapper menu must be positioned — got position: ${anchored.pos}`,
  );
  assert(
    anchored.menu.y >= 0 && anchored.menu.y <= anchored.vp.h,
    `the commit picker must sit inside the viewport — top ${anchored.menu.y} of ${anchored.vp.h}`,
  );
  assert(
    Math.abs(anchored.menu.y - anchored.trigger.bottom) < 200,
    `the commit picker must sit near its trigger — menu top ${anchored.menu.y}, trigger bottom ${anchored.trigger.bottom}`,
  );
  log('(wrapper menus) commit picker is positioned at its trigger, inside the viewport ✓');

  // The picker is already open, so finish opening Compare from here rather than closing and
  // re-opening it (the trigger's toggle contract makes a second open() racy).
  await page
    .locator('.commit-picker__list .commit-picker__row', { hasText: 'Compare refs…' })
    .click();
  await page.locator('.compare-dialog').first().waitFor({ state: 'visible', timeout: 8000 });
  // The loading marker also disappears when the app fails to read refs.
  await page
    .locator('.compare-dialog__loading')
    .first()
    .waitFor({ state: 'detached', timeout: 15000 });
  assert(
    !(await page.locator('.compare-dialog__status--error').isVisible()),
    '(2) Compare must load refs and history without showing an error',
  );
  log('compare dialog open ✓');

  const baseInput = '.compare-dialog__slots .cmp-field:nth-child(1) .cmp-combo__input';
  // The base field autofocuses on dialog mount, which can open-then-immediately-reclose its
  // list once (the focus-triggered scroll-into-view that settles the dialog's own layout is
  // itself an "outside scroll" from the popover's point of view). Blur first so the click below
  // is a real focus transition — the one that matters for this assertion — rather than a no-op
  // click on an element that was already focused.
  await page.evaluate(() => document.activeElement?.blur?.());
  await page.click(baseInput);
  const compareList = page.getByRole('listbox');
  const mainOption = compareList.getByRole('option', { name: 'main', exact: true });
  const options = compareList.getByRole('option');
  await mainOption.waitFor({ state: 'visible', timeout: 5000 });
  await options.filter({ hasText: 'init seed' }).waitFor({ state: 'visible', timeout: 5000 });
  // The stacking check needs an option inside the list's own scrollport.
  await options.last().scrollIntoViewIfNeeded();

  const geo2 = await page.evaluate(() => {
    const el = document.querySelector('[role="listbox"]');
    const r = el.getBoundingClientRect();
    return {
      parentIsBody: el.parentElement === document.body,
      parentClass: el.parentElement ? el.parentElement.className : null,
      rect: { x: r.x, y: r.y, w: r.width, h: r.height, bottom: r.bottom },
    };
  });
  const vh2 = await page.evaluate(() => document.documentElement.clientHeight);
  log(
    `(2) measured: parentIsBody=${geo2.parentIsBody} parentClass="${geo2.parentClass}" rect=${JSON.stringify(geo2.rect)} viewportH=${vh2}`,
  );
  assert(
    geo2.parentIsBody,
    `(2) [role=listbox] must be a direct child of body — measured parent class "${geo2.parentClass}"`,
  );
  assert(
    geo2.rect.bottom <= vh2,
    `(2) listbox bottom ${geo2.rect.bottom} must be <= viewport height ${vh2}`,
  );

  const hit2 = await page.evaluate(() => {
    const el = document.querySelector('[role="listbox"]');
    if (!el) return null;
    const rows = el.querySelectorAll('[role="option"]');
    const last = rows[rows.length - 1];
    if (!last) return null;
    const r = last.getBoundingClientRect();
    const hitEl = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
    return el.contains(hitEl);
  });
  assert(hit2, "(2) elementFromPoint at the last option's centre must land inside the listbox");
  log('(2) listbox parented to body, within the viewport, last option hit-tests correctly ✓');

  await page.locator(baseInput).fill('m');
  try {
    await page.waitForFunction(
      () => document.querySelectorAll('[role="listbox"]').length !== 1,
      null,
      {
        timeout: 200,
      },
    );
    assert(false, '(2) the list detached while typing a query');
  } catch (error) {
    if (error.name !== 'TimeoutError') throw error;
  }
  assert(
    (await page.locator('[role="listbox"]').count()) === 1,
    '(2) the list must stay attached while typing a query',
  );
  await mainOption.waitFor({ state: 'visible', timeout: 5000 });
  log('(2) list stays attached while typing ✓');

  // Spec §12 accepts that the dialog's Tab trap no longer walks the option rows now that the list
  // is portaled out of the dialog. Assert that directly, by running the trap's OWN focusable query
  // (compare-dialog.tsx:466-470) while the list is open: pressing Tab would not prove it, because
  // blurring the input closes the list before focus lands anywhere.
  const trap = await page.evaluate(() => {
    const root = document.querySelector('.compare-dialog');
    if (!root) return null;
    const focusables = [
      ...root.querySelectorAll(
        'button:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex="-1"])',
      ),
    ].filter((el) => el.offsetParent !== null);
    return {
      count: focusables.length,
      options: focusables.filter((el) => el.getAttribute('role') === 'option').length,
      listboxOpen: !!document.querySelector('[role="listbox"]'),
      optionsOnPage: document.querySelectorAll('[role="option"]').length,
    };
  });
  assert(!!trap, '(2) the compare dialog must be present for the Tab-trap check');
  log(`(2) Tab trap: ${JSON.stringify(trap)}`);
  assert(
    trap.listboxOpen && trap.optionsOnPage > 0,
    '(2) the Tab-trap check is only meaningful with the list open and options rendered',
  );
  assert(
    trap.options === 0 && trap.count > 0,
    `(2) the dialog's Tab trap must not walk the portaled option rows — ${trap.options} of ${trap.count} focusables are options`,
  );
  log('(2) Tab trap enumerates dialog controls only, never the portaled options ✓');

  await page.keyboard.press('Escape');
  await page.locator('[role="listbox"]').first().waitFor({ state: 'detached', timeout: 5000 });
  assert(
    await page.locator('.compare-dialog').isVisible(),
    '(2) the dialog must remain open after the first Escape (list-close only)',
  );
  log('(2) first Escape closed only the list; dialog remains open ✓');

  await page.keyboard.press('Escape');
  await page.locator('.compare-dialog').first().waitFor({ state: 'detached', timeout: 5000 });
  log('(2) second Escape closed the dialog ✓');

  log('all assertions passed ✓');
  await closeApp(app, page);
} catch (err) {
  console.error('[overlay-popovers] FAIL', err);
  if (launched) {
    await launched.page
      .screenshot({ path: join(tmpdir(), 'overlay-popovers-fail.png') })
      .catch(() => {});
    await closeApp(launched.app, launched.page).catch(() => {});
  }
  await finishScenario(err?.name === 'AssertionError' ? 1 : 2);
}
