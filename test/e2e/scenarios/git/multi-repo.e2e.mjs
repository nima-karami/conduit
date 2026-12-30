/**
 * Multi-repo awareness (real-app smoke). Crosses the host/IPC boundary (detection runs
 * host-side; the active-repo state rides the `state` broadcast), so it must drive the REAL
 * app, not the mock preview. Verifies, against the real renderer + host, that a folder
 * containing two git repos:
 *  - the All view shows both repos at once, one head each;
 *  - under changesView 'active' the one repo head's picker lists both
 *    (docs/specs/archive/2026-09-23-mf-changes.md §7.4);
 *  - picking a repo pins it and re-scopes the host's active repo (asserted via bridge state);
 *  - **Changes follow the active repo** — under the Active repo view the change list shows the
 *    pinned repo's dirty file and not the other's;
 *  - **History follows the active repo** — git:history resolves against the pinned repo, so
 *    its commit subjects appear and the other repo's don't;
 *  - a pin survives an auto-follow trigger (a `repo:context` for another repo is ignored).
 */

import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  assert,
  openChangesTab,
  openHistory,
  openSession,
  runScenario,
  showRightView,
} from '../../harness.mjs';

const PER_REPO_TITLE = 'Works on one repo. Right-click a repo header, or switch to Active repo.';

// Matched on the name span exactly: a row-level `hasText` substring also hit the other repo's row
// (strict-mode violation, run 40382206600), whose secondary text named this repo.
const pickerRow = (menu, name) =>
  menu.locator('.repo-picker-menu__row', {
    has: menu.page().locator('.repo-picker-menu__name', { hasText: new RegExp(`^${name}$`) }),
  });

function makeRepo(dir, file, committed, working, subject) {
  mkdirSync(dir, { recursive: true });
  execFileSync('git', ['init', '-q'], { cwd: dir });
  execFileSync('git', ['config', 'user.email', 't@t'], { cwd: dir });
  execFileSync('git', ['config', 'user.name', 't'], { cwd: dir });
  writeFileSync(join(dir, file), committed);
  execFileSync('git', ['add', '.'], { cwd: dir });
  execFileSync('git', ['commit', '-qm', subject], { cwd: dir });
  writeFileSync(join(dir, file), working); // leave an uncommitted change
}

runScenario('multi-repo', async ({ page, log }) => {
  const root = mkdtempSync(join(tmpdir(), 'conduit-multirepo-'));
  // Distinct dirty file + commit subject per repo so Changes/History are attributable.
  makeRepo(join(root, 'repo-a'), 'a.txt', 'a1\n', 'a2\n', 'alpha-commit');
  makeRepo(join(root, 'repo-b'), 'b.txt', 'b1\n', 'b2\n', 'beta-commit');

  // Subscribe BEFORE the session opens: the host pushes each repo's snapshot as a repoDelta once
  // and does not repeat it, so a late subscriber would never see the fill.
  await page.evaluate(() => {
    window.__hist = null;
    window.__deltas = {};
    window.agentDeck.subscribe((m) => {
      if (m.type === 'git:historyResult') window.__hist = m;
      if (m.type !== 'repoDelta') return;
      const next = m.full ? {} : { ...(window.__deltas[m.sessionId] ?? {}) };
      for (const [r, snap] of Object.entries(m.repos)) {
        if (snap.removed) delete next[r];
        else next[r] = snap;
      }
      window.__deltas[m.sessionId] = next;
    });
  });

  const sid = await openSession(page, { path: root.replace(/\\/g, '/') });

  // Detection runs host-side after open; wait for the two repos to land on the session state.
  await page.waitForFunction(
    (id) => ((window.__sessions || []).find((x) => x.id === id)?.repos?.length ?? 0) >= 2,
    sid,
    { timeout: 20000 },
  );
  log('two sub-repos detected ✓');

  // The pushed snapshots cover every repo; read in the session's display order, each lists only
  // its own dirty file.
  await page.waitForFunction((id) => Object.keys(window.__deltas[id] ?? {}).length === 2, sid, {
    timeout: 20000,
  });
  const perRepo = await page.evaluate(
    (id) =>
      ((window.__sessions || []).find((x) => x.id === id)?.repos ?? []).map((r) => ({
        root: r.root.replace(/\\/g, '/'),
        name: r.name,
        paths: (window.__deltas[id]?.[r.root]?.changes ?? []).map((c) => c.path),
      })),
    sid,
  );
  assert(
    perRepo.length === 2 &&
      perRepo[0].root.endsWith('/repo-a') &&
      perRepo[1].root.endsWith('/repo-b'),
    `repoDelta snapshots in display order (repo-a, repo-b): ${JSON.stringify(perRepo)}`,
  );
  assert(
    perRepo[0].name === 'repo-a' && perRepo[1].name === 'repo-b',
    `repo names are the repo basenames: ${JSON.stringify(perRepo)}`,
  );
  assert(
    JSON.stringify(perRepo[0].paths) === '["a.txt"]' &&
      JSON.stringify(perRepo[1].paths) === '["b.txt"]',
    `each repo lists only its own file: ${JSON.stringify(perRepo)}`,
  );
  log('repoDelta lists repo-a (a.txt) then repo-b (b.txt) ✓');

  // The All view (the default): one head per repo in display order, each list holding only its
  // own repo's file (docs/specs/archive/2026-09-23-mf-changes.md §2.2).
  await openChangesTab(page);
  await page.waitForFunction(
    () =>
      document.querySelectorAll('.repo-head').length === 2 &&
      document.querySelectorAll('.repo-head__list .change').length === 2,
    null,
    { timeout: 15000 },
  );
  const heads = await page.evaluate(() =>
    Array.from(document.querySelectorAll('.repo-head'), (h) => {
      const list = h.nextElementSibling?.classList.contains('repo-head__list')
        ? h.nextElementSibling
        : null;
      return {
        name: h.querySelector('.repo-head__name')?.textContent ?? '',
        files: list ? Array.from(list.querySelectorAll('.change__file'), (f) => f.textContent) : [],
      };
    }),
  );
  assert(
    JSON.stringify(heads) ===
      JSON.stringify([
        { name: 'repo-a', files: ['a.txt'] },
        { name: 'repo-b', files: ['b.txt'] },
      ]),
    `All view: repo-a then repo-b, each listing only its own file: ${JSON.stringify(heads)}`,
  );
  log('All view: two repo heads in display order, each with only its own file ✓');

  // Filter holds the View radio pair; in ··· the per-repo bulk items are listed disabled (L11).
  await page.click('.changes__filter');
  await page.locator('.ctxmenu [role="menuitemradio"]').first().waitFor({
    state: 'visible',
    timeout: 5000,
  });
  const radios = await page
    .locator('.ctxmenu:not([data-farewell]) [role="menuitemradio"]')
    .evaluateAll((els) =>
      els.map((r) => ({
        label: r.textContent?.trim(),
        checked: r.getAttribute('aria-checked'),
      })),
    );
  await page.keyboard.press('Escape');
  await page.locator('.ctxmenu').first().waitFor({ state: 'detached', timeout: 5000 });
  await page.click('.changes__kebab');
  await page.locator('.ctxmenu [role="menuitem"]').first().waitFor({
    state: 'visible',
    timeout: 5000,
  });
  const kebab = await page.evaluate(() => {
    const menu = document.querySelector('.ctxmenu');
    const item = (label) =>
      Array.from(menu?.querySelectorAll('.ctxmenu__item') ?? []).find(
        (b) => b.textContent?.trim() === label,
      );
    const state = (label) => {
      const b = item(label);
      return b
        ? {
            disabled: b.disabled && b.getAttribute('aria-disabled') === 'true',
            title: b.parentElement?.getAttribute('title') ?? '',
          }
        : null;
    };
    return {
      stageAll: state('Stage all'),
      perRepo: ['Stash changes', 'Pop stash', 'Discard all changes'].map(state),
    };
  });
  assert(
    JSON.stringify(radios) ===
      JSON.stringify([
        { label: 'All repos', checked: 'true' },
        { label: 'Active repo', checked: 'false' },
      ]),
    `Filter shows the View radio pair, All checked: ${JSON.stringify(radios)}`,
  );
  assert(kebab.stageAll && !kebab.stageAll.disabled, 'All view: Stage all fans out, enabled');
  assert(
    kebab.perRepo.every((x) => x?.disabled && x.title === PER_REPO_TITLE),
    `All view: Stash / Pop / Discard all disabled with the per-repo title: ${JSON.stringify(kebab.perRepo)}`,
  );
  await page.keyboard.press('Escape');
  await page.locator('.ctxmenu').first().waitFor({ state: 'detached', timeout: 5000 });
  log('Filter: 2 menuitemradio; ···: Stash / Pop / Discard disabled with the per-repo title ✓');

  // Switch to the Active repo view through the Filter radio; the pin/Auto assertions below
  // run against its single head's picker.
  await page.click('.changes__filter');
  await page
    .locator('.ctxmenu [role="menuitemradio"]', { hasText: 'Active repo' })
    .click({ timeout: 5000 });
  await page.waitForFunction(() => document.querySelectorAll('.repo-head').length === 1, null, {
    timeout: 10000,
  });
  const picker = page.locator('.repo-head .repo-head__picker');
  await picker.waitFor({ state: 'visible', timeout: 10000 });

  // The picker lists both repos.
  await picker.click();
  await page.locator('.repo-picker-menu').waitFor({ state: 'visible', timeout: 10000 });
  const names = await page.locator('.repo-picker-menu__name').allInnerTexts();
  assert(
    names.some((n) => n.includes('repo-a')),
    'menu lists repo-a',
  );
  assert(
    names.some((n) => n.includes('repo-b')),
    'menu lists repo-b',
  );
  await page.keyboard.press('Escape');
  log('picker lists repo-a + repo-b ✓');

  // The picker and the branch chip are two triggers in one repo head and must read as one row.
  // In the old tab-row band the picker's wrapper had no height, so it shrink-wrapped its text —
  // 19px beside a 37px branch chip.
  const chips = await page.evaluate(() => {
    const box = (s) => {
      const el = document.querySelector(s);
      if (!el) return null;
      const r = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      return {
        h: Math.round(r.height),
        top: Math.round(r.top),
        radius: cs.borderTopLeftRadius,
        border: cs.borderTopWidth,
      };
    };
    return {
      picker: box('.repo-head .repo-head__picker'),
      branch: box('.repo-head .branch-chip'),
    };
  });
  assert(chips.picker && chips.branch, 'both the repo picker and the branch chip should render');
  assert(
    chips.picker.h === chips.branch.h && chips.picker.top === chips.branch.top,
    `picker and branch chip must share the head's height and baseline — picker ${JSON.stringify(
      chips.picker,
    )} vs branch ${JSON.stringify(chips.branch)}`,
  );
  assert(
    chips.picker.radius === chips.branch.radius && chips.picker.border === chips.branch.border,
    `picker and branch chip must share radius and border width — picker ${JSON.stringify(
      chips.picker,
    )} vs branch ${JSON.stringify(chips.branch)}`,
  );
  log(`picker and branch chip match: ${chips.picker.h}px, radius ${chips.picker.radius} ✓`);

  // Pin a repo via the picker, then assert BOTH Changes and History re-scope to it.
  const expectActiveRepo = async (name, file, otherFile, subject, otherSubject) => {
    await picker.click();
    await page.locator('.repo-picker-menu').waitFor({ state: 'visible', timeout: 10000 });
    await pickerRow(page.locator('.repo-picker-menu'), name).click();

    // 1) Host state pins + re-scopes the active repo.
    await page.waitForFunction(
      ({ id, n }) => {
        const s = (window.__sessions || []).find((x) => x.id === id);
        return (
          !!s && s.repoPinned === true && (s.activeRepoRoot || '').replace(/\\/g, '/').endsWith(n)
        );
      },
      { id: sid, n: name },
      { timeout: 10000 },
    );

    // 2) Changes follow: the Active-repo list shows the pinned repo's file and not the other's.
    await page.waitForFunction(
      ({ f, of }) => {
        const shown = Array.from(document.querySelectorAll('.change__file'), (e) => e.textContent);
        return shown.includes(f) && !shown.includes(of);
      },
      { f: file, of: otherFile },
      { timeout: 10000 },
    );

    // 3) History follows: git:history resolves against the pinned repo (host gitRoot).
    await page.evaluate(
      (id) => window.agentDeck.post({ type: 'git:history', sessionId: id, requestId: Date.now() }),
      sid,
    );
    await page.waitForFunction(
      ({ subj, other }) => {
        const subs = (window.__hist?.commits || []).map((c) => c.subject);
        return subs.includes(subj) && !subs.includes(other);
      },
      { subj: subject, other: otherSubject },
      { timeout: 10000 },
    );
  };

  await expectActiveRepo('repo-a', 'a.txt', 'b.txt', 'alpha-commit', 'beta-commit');
  log('repo-a active → Changes show a.txt, History shows alpha-commit ✓');

  // Stage a.txt through the Changes UI. This is the path the fix repaired: the git action
  // must run in the ACTIVE repo (repo-a), not the opened parent, and the post-action refresh
  // must stay scoped to repo-a. If it ran in the parent, a.txt would never become staged.
  await showRightView(page, 'changes');
  // The row actions are pointer-events:none until the row is hovered (they overlay the diff-stat,
  // so an ungated overlay would make Discard hittable with nothing drawn). Playwright hit-tests
  // the click point BEFORE moving the mouse, so clicking cold resolves to the row text underneath
  // and never lands — hover the row first, the way a real pointer reaches the button.
  const changeRow = page.locator('.change', { hasText: 'a.txt' });
  await changeRow.hover();
  await changeRow.getByRole('button', { name: 'Stage' }).click();
  await page.waitForFunction(
    (id) => {
      const repoA = (window.__sessions || [])
        .find((x) => x.id === id)
        ?.repos?.find((r) => r.name === 'repo-a');
      return (window.__deltas[id]?.[repoA?.root]?.changes ?? []).some(
        (c) => c.path === 'a.txt' && c.staged === true,
      );
    },
    sid,
    { timeout: 10000 },
  );
  log('staged a.txt via the Changes UI → action ran in repo-a, refresh stayed scoped ✓');

  await expectActiveRepo('repo-b', 'b.txt', 'a.txt', 'beta-commit', 'alpha-commit');
  log('repo-b active → Changes + History flipped to repo-b ✓');

  // The drawn active list is repo-b's pushed snapshot, and pinning dropped no other repo's.
  await page.waitForFunction(
    (id) => {
      const repos = (window.__sessions || []).find((x) => x.id === id)?.repos ?? [];
      const b = repos.find((r) => r.name === 'repo-b');
      const snaps = window.__deltas[id] ?? {};
      const shown = Array.from(document.querySelectorAll('.change__file'), (e) => e.textContent);
      const want = (snaps[b?.root]?.changes ?? []).map((c) => c.path);
      return (
        Object.keys(snaps).length === 2 &&
        want.includes('b.txt') &&
        JSON.stringify(shown) === JSON.stringify(want)
      );
    },
    sid,
    { timeout: 10000 },
  );
  log('pinned repo-b: the drawn list equals its repoDelta snapshot ✓');

  // A pin survives an auto-follow trigger: a repo:context for repo-a must be ignored while pinned.
  await page.evaluate(
    ({ id, p }) => window.agentDeck.post({ type: 'repo:context', sessionId: id, path: p }),
    { id: sid, p: join(root, 'repo-a', 'a.txt').replace(/\\/g, '/') },
  );
  try {
    await page.waitForFunction(
      (id) => {
        const session = (window.__sessions || []).find((item) => item.id === id);
        return (
          !session?.repoPinned ||
          !(session.activeRepoRoot || '').replace(/\\/g, '/').endsWith('repo-b')
        );
      },
      sid,
      { timeout: 400 },
    );
    assert(false, 'pin did not hold across repo:context');
  } catch (error) {
    if (error.name !== 'TimeoutError') throw error;
  }
  const stillB = await page.evaluate((id) => {
    const s = (window.__sessions || []).find((x) => x.id === id);
    return (
      !!s &&
      s.repoPinned === true &&
      (s.activeRepoRoot || '').replace(/\\/g, '/').endsWith('repo-b')
    );
  }, sid);
  assert(stillB, 'pin holds across an auto-follow trigger (repo:context ignored while pinned)');

  // History follows the active repo: opened from the (pinned repo-b) head's chip menu, its own
  // repo chip names repo-b. The Changes head's picker stays visible — and switchable — beside it.
  await openHistory(page);
  await page.waitForFunction(
    () => document.querySelector('.gh__head .gh__repo')?.textContent?.trim() === 'repo-b',
    null,
    { timeout: 10000 },
  );
  await page.locator('.repo-head .repo-head__picker').waitFor({ state: 'visible', timeout: 5000 });
  log('History opened on repo-b (its repo chip), picker still visible ✓');

  // History's own repo chip retargets the view: its menu lists both repos, each pick shows only
  // that repo's commits, and the search text survives (docs/specs/archive/2026-09-23-mf-changes.md §2.5).
  const subjects = () =>
    page.evaluate(() =>
      Array.from(document.querySelectorAll('.gh__row .gh__subject'), (n) => n.textContent),
    );
  await page.waitForFunction(
    () =>
      Array.from(
        document.querySelectorAll('.gh__row .gh__subject'),
        (n) => n.textContent,
      ).join() === 'beta-commit',
    null,
    { timeout: 10000 },
  );
  await page.fill('.gh__searchbox input', 'commit');
  const historyMenu = page.locator('[role="menu"][aria-label="History repository"]');
  const pickHistoryRepo = async (name, other) => {
    await page.locator('.gh__head .gh__repo').click();
    await historyMenu.waitFor({ state: 'visible', timeout: 5000 });
    const rows = await historyMenu.locator('.repo-picker-menu__name').allInnerTexts();
    assert(
      JSON.stringify(rows) === JSON.stringify(['repo-a', 'repo-b']),
      `History repo menu lists repo-a then repo-b: ${JSON.stringify(rows)}`,
    );
    await pickerRow(historyMenu, name).click();
    await page.waitForFunction(
      (want) =>
        Array.from(
          document.querySelectorAll('.gh__row .gh__subject'),
          (n) => n.textContent,
        ).join() === want,
      `${name === 'repo-a' ? 'alpha' : 'beta'}-commit`,
      { timeout: 10000 },
    );
    const shown = await subjects();
    const state = await page.evaluate(() => ({
      chip: document.querySelector('.gh__head .gh__repo')?.textContent?.trim(),
      query: document.querySelector('.gh__searchbox input')?.value,
      live: document.querySelector('.gh__head [aria-live="polite"]')?.textContent,
      focused: document.activeElement?.classList.contains('gh__repo') ?? false,
    }));
    assert(!shown.some((t) => t.startsWith(other)), `${name}: no ${other} commits: ${shown}`);
    assert(state.chip === name, `chip names ${name}: ${JSON.stringify(state)}`);
    assert(state.query === 'commit', `search text survives the retarget: ${JSON.stringify(state)}`);
    assert(
      state.live === `Showing history for ${name}`,
      `retarget is announced: ${JSON.stringify(state)}`,
    );
    assert(state.focused, `focus returns to the repo chip: ${JSON.stringify(state)}`);
  };
  await pickHistoryRepo('repo-a', 'beta');
  log('History chip → repo-a: only alpha-commit, query kept, announced, focus on chip ✓');
  await pickHistoryRepo('repo-b', 'alpha');
  log('History chip → repo-b: only beta-commit, query kept ✓');

  log('PASS ✓ multi-repo: picker, pin, Changes + History both follow the active repo');
});
