/**
 * review-tab-state — the Review Changes tab keeps ALL of its state across a tab round-trip.
 *
 * The user's complaint: leaving Review for another tab and coming back forgets the scroll
 * position (and everything folded / unfolded / collapsed with it). Every piece of that state
 * lives in per-instance React state or refs inside `ReviewView`, which `center-pane.tsx`
 * unmounts when another doc becomes active — so this can only be proven against the real app
 * (the preview mock has no host-streamed diffs and no real measurement/windowing).
 *
 * Asserts, after Review → file tab → Review:
 *   1. the scroller's exact `scrollTop` is back (the headline complaint);
 *   2. a collapsed card is still collapsed, an expanded one still expanded;
 *   3. an expanded fold still shows the lines it revealed;
 *   4. the navigator's file filter and the find bar's query survive;
 *   5. a source change still resets that per-card state — including when it happens while the
 *      Review tab is INACTIVE, which is the common path ("Review this commit" from git history
 *      retargets the source and activates the tab in one dispatch);
 *   6. and when it happens while the tab is ACTIVE, where a card already mounted under the old
 *      changeset would otherwise keep its own copy of that state.
 *
 * The card assertions are read at the TOP of the list, not at the restored offset: the list is
 * windowed, so the cards mutated in step 1 are not mounted at a scrolled position.
 *
 * GOTCHA (CLAUDE.md): the runner drives ./out — run `npm run build` first.
 */

import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  assert,
  openHistory,
  openReview,
  openSession,
  pollUntil,
  runScenario,
  showRightView,
} from '../../harness.mjs';

const FILES = 14;
const BODY_LINES = 120;
const name = (n) => `f${String(n).padStart(2, '0')}.txt`;
/** Its first fold gets expanded. Top of the list ⇒ always in the window at scrollTop 0. */
const FOLD = name(1);
/** Collapsed. Also top-of-list for the same reason. */
const COLLAPSE = name(2);
/** Matches every fixture file, so setting it does not shorten the list (which would reset scroll). */
const FILTER = 'f';
const QUERY = 'edited';

function makeRepo(dir) {
  mkdirSync(dir, { recursive: true });
  execFileSync('git', ['init', '-q'], { cwd: dir });
  execFileSync('git', ['config', 'user.email', 't@t'], { cwd: dir });
  execFileSync('git', ['config', 'user.name', 't'], { cwd: dir });
  const base = (n) => Array.from({ length: BODY_LINES }, (_, i) => `${n} line ${i + 1}`);
  for (let n = 1; n <= FILES; n++) writeFileSync(join(dir, name(n)), `${base(n).join('\n')}\n`);
  execFileSync('git', ['add', '.'], { cwd: dir });
  execFileSync('git', ['commit', '-qm', 'init'], { cwd: dir });
  // Two edits far apart in every file → two hunks with a ~110-line UNCHANGED run between them,
  // which Review renders as a fold. That gives the test both a fold to expand and enough card
  // height for the list to scroll.
  //
  // Every third file is rewritten WHOLESALE. Its card is capped at 40 rendered rows while
  // `estimateCardHeight` bills it for all ~240 changed lines, so the estimate table and the
  // measured one disagree wildly — which is exactly the real-repo shape that makes an
  // estimate-resolved scroll anchor land in the wrong place. f01/f02 stay small so both
  // survive in the window at the top of the list.
  for (let n = 1; n <= FILES; n++) {
    const lines = base(n);
    if (n % 3 === 0) {
      writeFileSync(join(dir, name(n)), `${lines.map((l) => `${l} rewritten`).join('\n')}\n`);
      continue;
    }
    lines[3] = `${n} line 4 edited`;
    lines[BODY_LINES - 4] = `${n} line ${BODY_LINES - 3} edited`;
    writeFileSync(join(dir, name(n)), `${lines.join('\n')}\n`);
  }
}

const card = (path) => `.review .rcard[data-path="${path}"]`;

/** The per-card state, read at the top of the list where both target cards are mounted. */
const topState = (page) =>
  page.evaluate(
    (sel) => {
      const read = (p) => {
        const el = document.querySelector(`.review .rcard[data-path="${p}"]`);
        if (!el) return null;
        return {
          expanded: el.querySelector('.rcard__toggle')?.getAttribute('aria-expanded') ?? null,
          rows: el.querySelectorAll('.rline').length,
          hidden: el.querySelector('.rfold__count')?.textContent ?? null,
        };
      };
      return { fold: read(sel.fold), collapse: read(sel.collapse) };
    },
    { fold: FOLD, collapse: COLLAPSE },
  );

const chrome = (page) =>
  page.evaluate(() => ({
    scrollTop: Math.round(document.querySelector('.review__scroll')?.scrollTop ?? -1),
    scrollHeight: Math.round(document.querySelector('.review__scroll')?.scrollHeight ?? -1),
    // The file at the top of the viewport — what the user actually perceives as "where I was".
    // A px offset alone can match while the list resolves to a different card.
    topCard: (() => {
      const el = document.querySelector('.review__scroll');
      if (!el) return null;
      const y = el.getBoundingClientRect().top;
      const c = Array.from(document.querySelectorAll('.review .rcard')).find(
        (n) => n.getBoundingClientRect().bottom > y,
      );
      return c ? c.getAttribute('data-path') : null;
    })(),
    filter: document.querySelector('.rightpane .review__filterinput')?.value ?? null,
    query: document.querySelector('.term-find--review .term-find__input')?.value ?? null,
    findOpen: !!document.querySelector('.term-find--review'),
  }));

/** Diffs load behind the list, and each one changes its height from an estimate to the real one. */
const listAtRest = async (page) => {
  let last = null;
  let same = 0;
  const rests = await pollUntil(async () => {
    const now = await page.$eval('.review__scroll', (el) => el.scrollHeight);
    const loading = await page
      .locator('.review .rcard__body > .still-water[aria-busy="true"]')
      .count();
    same = now === last && loading === 0 ? same + 1 : 0;
    last = now;
    return same >= 10;
  }, 20000);
  assert(rests, 'The list never came to rest');
};

/**
 * A card that was never drawn counts with an estimate, and coming back can draw one more than before. So each is drawn
 * once first: then every height is a measured one, and has to be the same afterwards.
 */
const drawEach = async (page) => {
  const drawn = new Set();
  const look = async () => {
    await listAtRest(page);
    for (const path of await page.$$eval('.review .rcard', (els) => els.map((e) => e.dataset.path)))
      drawn.add(path);
  };
  await look();
  for (let steps = 0; drawn.size < FILES && steps < 4 * FILES; steps++) {
    await page.$eval('.review__scroll', (el) => {
      el.scrollTop += el.clientHeight;
    });
    await look();
  }
  assert(drawn.size === FILES, `only ${drawn.size} of ${FILES} cards were drawn`);
};

const scrollTo = async (page, top) => {
  await page.$eval(
    '.review__scroll',
    (el, t) => {
      el.scrollTop = t;
    },
    top,
  );
  // Unmount capture is the debounce's safety net (VIEW_STATE_DEBOUNCE_MS); wait for the
  // virtual list to mount a card at the new offset — that's the snapshot's topCard.
  await page.waitForFunction(
    (t) => {
      const el = document.querySelector('.review__scroll');
      if (!el) return false;
      const at = Math.round(el.scrollTop);
      // The assigned offset can clamp below `t` when the list is still measuring;
      // the snapshot only needs a real offset (or the top, when asked).
      if (t === 0 ? at !== 0 : at < 200) return false;
      const y = el.getBoundingClientRect().top;
      return Array.from(document.querySelectorAll('.review .rcard')).some(
        (n) => n.getBoundingClientRect().bottom > y,
      );
    },
    top,
    { timeout: 10000 },
  );
};

runScenario('review-tab-state', async ({ page, log }) => {
  const root = mkdtempSync(join(tmpdir(), 'conduit-review-state-'));
  makeRepo(root);

  await openSession(page, { path: root.replace(/\\/g, '/') });

  await openReview(page);
  await page.locator('.review').first().waitFor({ state: 'visible', timeout: 15000 });
  await page
    .locator(`${card(FOLD)} .rhunks .rline`)
    .first()
    .waitFor({ state: 'attached', timeout: 25000 });
  await page
    .locator(`${card(COLLAPSE)} .rhunks .rline`)
    .first()
    .waitFor({
      state: 'attached',
      timeout: 25000,
    });

  // ── 1. Set the state up, in the order the app allows ────────────────────────────────────
  // The file filter resets the scroll on purpose, so it goes FIRST and the scroll last.
  await page.click('.rightpane .changes__filter');
  await page.fill('.rightpane .review__filterinput', FILTER);
  await page.locator('.review__filtercount').waitFor({ state: 'visible', timeout: 8000 });

  // Find bar: `/` is scoped to focus inside the scroller (Lane B keymap).
  await page.click('.review__scroll');
  await page.keyboard.press('/');
  await page.locator('.term-find--review .term-find__input').first().waitFor({
    state: 'visible',
    timeout: 8000,
  });
  await page.fill('.term-find--review .term-find__input', QUERY);
  await page.waitForFunction(
    () => {
      const t =
        document.querySelector('.term-find--review .review__searchstatus')?.textContent ?? '';
      return t.length > 0 && !t.includes('loading');
    },
    null,
    { timeout: 15000 },
  );

  await page.$eval(`${card(COLLAPSE)} .rcard__toggle`, (el) => el.click());
  await page.waitForFunction((sel) => !document.querySelector(`${sel} .rhunks`), card(COLLAPSE), {
    timeout: 8000,
  });

  const foldRowsBefore = await page.$$eval(`${card(FOLD)} .rline`, (els) => els.length);
  // A bounded reveal (+10 lines), not "Show all": expanding the whole 110-line unchanged run
  // makes this card taller than the window and unmounts the collapsed card below it.
  await page.$eval(`${card(FOLD)} .rfold__exp`, (el) => el.click());
  await page.waitForFunction(
    (a) => document.querySelectorAll(`${a.sel} .rline`).length > a.before,
    { sel: card(FOLD), before: foldRowsBefore },
    { timeout: 8000 },
  );

  const cardsBefore = await topState(page);
  log('cards BEFORE', JSON.stringify(cardsBefore));
  assert(cardsBefore.collapse?.expanded === 'false', `${COLLAPSE} did not collapse`);
  assert(
    cardsBefore.fold !== null && cardsBefore.fold.rows > foldRowsBefore,
    `${FOLD}'s fold did not expand (${foldRowsBefore} → ${cardsBefore.fold?.rows})`,
  );

  // ── 2. Scroll a meaningful distance ─────────────────────────────────────────────────────
  await drawEach(page);
  const target = await page.$eval('.review__scroll', (el) => Math.round(el.scrollHeight * 0.4));
  await scrollTo(page, target);
  await listAtRest(page);
  const before = await chrome(page);
  log('chrome BEFORE', JSON.stringify(before));
  assert(before.scrollTop > 200, `expected a meaningful scroll offset, got ${before.scrollTop}`);
  assert(before.filter === FILTER, `filter should be ${FILTER}, got ${before.filter}`);
  assert(before.query === QUERY, `query should be ${QUERY}, got ${before.query}`);

  // ── 3. Leave Review for another tab, then come back ─────────────────────────────────────
  await showRightView(page, 'files');
  await page.locator('.filerow__name').first().waitFor({ timeout: 20000 });
  await page
    .locator('.filerow', { hasText: name(1) })
    .first()
    .dblclick();
  await page
    .locator('.viewer__monaco .view-lines')
    .first()
    .waitFor({ state: 'attached', timeout: 25000 });
  await page.waitForFunction(() => !document.querySelector('.review'), null, { timeout: 8000 });
  log('Review unmounted behind the file tab ✓');

  await page.locator('.tabbar [role="tab"]', { hasText: 'Review Changes' }).first().click();
  await page.locator('.review').first().waitFor({ state: 'visible', timeout: 15000 });
  await page.locator('.review .rcard .rhunks .rline').first().waitFor({
    state: 'attached',
    timeout: 25000,
  });
  await page
    .waitForFunction(
      (want) => {
        const el = document.querySelector('.review__scroll');
        if (!el) return false;
        if (Math.abs(Math.round(el.scrollTop) - want.scrollTop) > 2) return false;
        if (Math.abs(Math.round(el.scrollHeight) - want.scrollHeight) > 2) return false;
        const y = el.getBoundingClientRect().top;
        const c = Array.from(document.querySelectorAll('.review .rcard')).find(
          (n) => n.getBoundingClientRect().bottom > y,
        );
        if (c?.getAttribute('data-path') !== want.topCard) return false;
        const filter = document.querySelector('.rightpane .review__filterinput')?.value ?? null;
        const query = document.querySelector('.term-find--review .term-find__input')?.value ?? null;
        return (
          filter === want.filter &&
          query === want.query &&
          !!document.querySelector('.term-find--review')
        );
      },
      before,
      { timeout: 15000 },
    )
    .catch(() => {});

  const after = await chrome(page);
  log('chrome AFTER ', JSON.stringify(after));

  // 3a. The headline: the exact scroll position, and the file it lands on.
  assert(
    Math.abs(after.scrollTop - before.scrollTop) <= 2,
    `scroll not restored: was ${before.scrollTop}, got ${after.scrollTop} (drift ${after.scrollTop - before.scrollTop}px)`,
  );
  assert(
    after.topCard === before.topCard,
    `restored to the wrong file: was at ${before.topCard}, landed on ${after.topCard}`,
  );
  // The list must come back the same height too — an estimate-based height table is what makes
  // the anchor resolve somewhere else.
  assert(
    Math.abs(after.scrollHeight - before.scrollHeight) <= 2,
    `list height changed across the round-trip: was ${before.scrollHeight}, got ${after.scrollHeight}`,
  );
  // 3b. Find bar + file filter.
  assert(after.findOpen, 'the find bar should still be open after the round-trip');
  assert(after.query === QUERY, `query lost: was ${QUERY}, got ${JSON.stringify(after.query)}`);
  assert(
    after.filter === FILTER,
    `filter lost: was ${FILTER}, got ${JSON.stringify(after.filter)}`,
  );

  // ── 4. Back to the top: the collapsed card and the expanded fold ────────────────────────
  await scrollTo(page, 0);
  await page
    .locator(`${card(FOLD)} .rcard__toggle`)
    .first()
    .waitFor({ state: 'attached', timeout: 15000 });
  const cardsAfter = await topState(page);
  log('cards AFTER ', JSON.stringify(cardsAfter));

  assert(
    cardsAfter.collapse?.expanded === 'false',
    `${COLLAPSE} should still be collapsed, got aria-expanded=${JSON.stringify(cardsAfter.collapse?.expanded)}`,
  );
  assert(
    cardsAfter.fold?.rows === cardsBefore.fold.rows,
    `${FOLD}'s expanded fold was forgotten: was ${cardsBefore.fold.rows} rows, got ${JSON.stringify(cardsAfter.fold?.rows)}`,
  );
  assert(
    cardsAfter.fold?.hidden === cardsBefore.fold.hidden,
    `${FOLD}'s fold state changed: was ${JSON.stringify(cardsBefore.fold.hidden)}, got ${JSON.stringify(cardsAfter.fold?.hidden)}`,
  );

  // ── 5. Source change from OUTSIDE Review: it must not inherit the old changeset's cards ──
  // History is another tab, so Review unmounts; "Review this commit" then retargets the source
  // and activates the tab together. The view that has to reset is one mounting fresh — it has no
  // previous sourceKey of its own to compare, which is why the store holds that key.
  await openHistory(page);
  await page.locator('.gh__row').first().waitFor({ state: 'visible', timeout: 20000 });
  await page.click('.gh__row', { force: true });
  await page.locator('.gh__review-commit').first().waitFor({ state: 'visible', timeout: 10000 });
  await page.click('.gh__review-commit');
  await page.locator('.review').first().waitFor({ state: 'visible', timeout: 15000 });
  await page
    .locator(`${card(COLLAPSE)} .rcard__toggle`)
    .first()
    .waitFor({
      state: 'attached',
      timeout: 20000,
    });
  await page.waitForFunction(
    (sel) =>
      document.querySelector(`${sel} .rcard__toggle`)?.getAttribute('aria-expanded') === 'true',
    card(COLLAPSE),
    { timeout: 8000 },
  );

  const onCommit = await topState(page);
  log('cards ON COMMIT', JSON.stringify(onCommit));
  assert(
    onCommit.collapse?.expanded === 'true',
    `${COLLAPSE} kept the working tree's collapse under a different changeset (aria-expanded=${JSON.stringify(onCommit.collapse?.expanded)})`,
  );

  // ── 6. Source change from INSIDE Review, with the card already mounted ───────────────────
  // A card seeds its UI state once, at mount. Collapse one here, then switch source with Review
  // still active: clearing the shared cache is not enough if the card instance survives.
  await page.$eval(`${card(COLLAPSE)} .rcard__toggle`, (el) => el.click());
  await page.waitForFunction((sel) => !document.querySelector(`${sel} .rhunks`), card(COLLAPSE), {
    timeout: 8000,
  });

  await page.click('.review__source');
  await page.locator('.commit-picker__list').first().waitFor({ state: 'visible', timeout: 10000 });
  await page.click('.commit-picker__list .commit-picker__row:has(.commit-picker__working)');
  await page
    .locator(`${card(COLLAPSE)} .rcard__toggle`)
    .first()
    .waitFor({
      state: 'attached',
      timeout: 20000,
    });
  await page.waitForFunction(
    (sel) =>
      document.querySelector(`${sel} .rcard__toggle`)?.getAttribute('aria-expanded') === 'true',
    card(COLLAPSE),
    { timeout: 8000 },
  );

  const backOnWorking = await topState(page);
  log('cards BACK ON WORKING', JSON.stringify(backOnWorking));
  assert(
    backOnWorking.collapse?.expanded === 'true',
    `${COLLAPSE} was mounted across the source change and kept the commit review's collapse (aria-expanded=${JSON.stringify(backOnWorking.collapse?.expanded)})`,
  );

  // ── 7. Back/Forward lands keyboard focus in the view ─────────────────────────────────────
  // Review takes no focus on mount (an agent's open must leave DOM focus alone), so a user's
  // Back onto it has to ask for it, as it does for a file (spec 2026-10-30-conduit-mcp-app-control A4).
  const focusedIn = () =>
    page.evaluate(() => {
      const el = document.activeElement;
      if (el?.closest('.review__scroll')) return 'review';
      if (el?.closest('.viewer__monaco')) return 'editor';
      if (el?.closest('.gh')) return `history (${el.className})`;
      return `${el?.tagName}.${el?.className}`;
    });
  const SEL = { review: '.review__scroll', editor: '.viewer__monaco' };
  const waitFocus = async (want, what) => {
    await page
      .waitForFunction((sel) => !!document.activeElement?.closest(sel), SEL[want], {
        timeout: 10000,
      })
      .catch(async () => assert(false, `${what}: focus is on ${await focusedIn()}, not ${want}`));
  };
  const openFromFiles = async (n, leaving) => {
    await showRightView(page, 'files');
    await page.locator('.filerow', { hasText: n }).first().dblclick();
    await page.locator('.viewer__monaco .view-lines').first().waitFor({
      state: 'attached',
      timeout: 25000,
    });
    await page.waitForFunction((s) => !document.querySelector(s), leaving, { timeout: 8000 });
  };
  // A landing asked of Review prefers its open find bar's input; close the bar so the landing
  // measured is the scroller.
  await page.locator('.review .term-find__input').focus();
  await page.keyboard.press('Escape');
  await page
    .locator('.review .term-find__input')
    .first()
    .waitFor({ state: 'detached', timeout: 5000 });
  await openFromFiles(name(3), '.review');
  await page.keyboard.press('Alt+ArrowLeft');
  await page.locator('.review').first().waitFor({ state: 'visible', timeout: 15000 });
  await waitFocus('review', 'Back onto Review');
  await page.keyboard.press('Alt+ArrowRight');
  await page
    .locator('.viewer__monaco .view-lines')
    .first()
    .waitFor({ state: 'attached', timeout: 25000 });
  await waitFocus('editor', `Forward onto ${name(3)}`);
  log('Back onto Review focuses its scroller; Forward lands back in the editor ✓');

  // History, the other self-contained view: Back lands on its selected row.
  await openHistory(page);
  await page.locator('.gh__row').first().waitFor({ state: 'visible', timeout: 20000 });
  await openFromFiles(name(4), '.gh');
  await page.keyboard.press('Alt+ArrowLeft');
  await page.locator('.gh').first().waitFor({ state: 'visible', timeout: 15000 });
  await page
    .waitForFunction(() => !!document.activeElement?.closest('.gh__row--selected'), null, {
      timeout: 10000,
    })
    .catch(async () =>
      assert(false, `Back onto History: focus is on ${await focusedIn()}, not its selected row`),
    );
  log('Back onto History focuses its selected row ✓');

  log('PASS ✓ review-tab-state: state survives a tab round-trip and resets on a source change');
});
