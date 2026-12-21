import { pauseOverlayBackground, stillBackground } from './hidden-window-frames.mjs';
/**
 * scoped-diff-tabs — a Changes row opens the side of the file it sits under: Staged → HEAD→index
 * `<name> (Index)`, Changes → index→worktree `<name> (Working Tree)` (spec
 * 2026-09-22-scoped-diff-tabs §7). Real-app: the scope is a `readDiff` base/side pair crossing
 * into `git show`, and restore crosses docs.json — neither exists in the mock shell.
 *
 * Tab titles are compared EXACTLY ("both.ts" is a substring of "both.ts (Index)"), and diff
 * content is compared per CHANGED line: the unstaged side's context contains the staged marker.
 */

import { execFileSync } from 'node:child_process';
import { appendFileSync, mkdtempSync, readFileSync, watch, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  changeRow,
  commitBase,
  git,
  installTabHelpers,
  openChangesPanel,
  rowIndex,
  tabTitles,
  waitActiveTab,
} from './changes-fixture.mjs';
import {
  assert,
  closeApp,
  e2ePlatformSupported,
  finishScenario,
  launchApp,
  makeLog,
  openReview,
  openSession,
  profileDir,
  tapBridge,
} from './harness.mjs';
import { patchMain } from './main-process-patch.mjs';
import { assertMenuGroups, REVEAL } from './menu-groups.mjs';

const NAME = 'scoped-diff-tabs';
if (!e2ePlatformSupported()) {
  console.log(`[${NAME}] SKIP — suite does not run on this platform (macOS)`);
  await finishScenario(0);
}
const log = makeLog(NAME);

const STAGED_MARK = 'MARK_STAGED_SIDE';
const UNSTAGED_MARK = 'MARK_UNSTAGED_SIDE';
const LATER_MARK = 'MARK_LATER_EDIT';
const NEW_MARK = 'MARK_UNTRACKED';

// ── Fixture: both.ts is `MM` (one hunk per side) and conflicted.ts is a real merge conflict ──
function makeRepo() {
  const root = mkdtempSync(join(tmpdir(), 'conduit-scoped-diff-'));
  const lines = Array.from({ length: 20 }, (_, i) => `const l${i + 1} = ${i + 1};`);
  const body = (ls) => `${ls.join('\n')}\n`;
  writeFileSync(join(root, 'both.ts'), body(lines));
  writeFileSync(join(root, 'conflicted.ts'), body(lines.slice(0, 6)));
  commitBase(root);

  git(root, 'checkout', '-qb', 'other');
  writeFileSync(join(root, 'conflicted.ts'), `${body(lines.slice(0, 6))}const fromOther = 1;\n`);
  git(root, 'commit', '-qam', 'other');
  git(root, 'checkout', '-q', '-');
  writeFileSync(join(root, 'conflicted.ts'), `${body(lines.slice(0, 6))}const fromMine = 1;\n`);
  git(root, 'commit', '-qam', 'mine');
  try {
    git(root, 'merge', 'other');
  } catch {
    /* the conflict IS the fixture */
  }

  const staged = [...lines];
  staged[1] = `const l2 = '${STAGED_MARK}';`;
  writeFileSync(join(root, 'both.ts'), body(staged));
  git(root, 'add', 'both.ts');
  const worktree = [...staged];
  worktree[17] = `const l18 = '${UNSTAGED_MARK}';`;
  writeFileSync(join(root, 'both.ts'), body(worktree));
  writeFileSync(join(root, 'new.ts'), `const fresh = '${NEW_MARK}';\nconst two = 2;\n`);
  const status = execFileSync('git', ['status', '--porcelain', 'both.ts'], {
    cwd: root,
    encoding: 'utf8',
  });
  assert(status.startsWith('MM'), `fixture: both.ts must be MM, got "${status}"`);
  return root;
}

/** Resolves when `ok(docs)` holds for docs.json — event-driven off the profile dir, bounded by `ms`. */
function waitDocsPersisted(dir, ok, ms) {
  const file = join(dir, 'docs.json');
  const holds = () => {
    try {
      return ok(JSON.parse(readFileSync(file, 'utf8')).docs ?? []);
    } catch {
      return false;
    }
  };
  return new Promise((resolve, reject) => {
    const watcher = watch(dir, () => holds() && done());
    const deadline = setTimeout(() => {
      watcher.close();
      reject(new Error(`docs.json never held the expected tabs within ${ms} ms`));
    }, ms);
    function done() {
      clearTimeout(deadline);
      watcher.close();
      resolve();
    }
    if (holds()) done();
  });
}

// ── Page helpers ───────────────────────────────────────────────────────────────────────────

/** The mounted diff editor's content, with changed lines split per side. */
function readDiff(spec) {
  const eds = (window.monaco?.editor.getDiffEditors() ?? []).filter(
    (e) => e.getContainerDomNode().isConnected,
  );
  const ed = eds[eds.length - 1];
  const model = ed?.getModel();
  const changes = ed?.getLineChanges();
  if (!ed || !model || !changes) return null;
  const added = [];
  const removed = [];
  for (const c of changes) {
    if (c.originalEndLineNumber > 0)
      for (let l = c.originalStartLineNumber; l <= c.originalEndLineNumber; l++)
        removed.push(model.original.getLineContent(l));
    if (c.modifiedEndLineNumber > 0)
      for (let l = c.modifiedStartLineNumber; l <= c.modifiedEndLineNumber; l++)
        added.push(model.modified.getLineContent(l));
  }
  const pos = ed.getModifiedEditor().getPosition();
  const info = {
    original: model.original.getValue(),
    modified: model.modified.getValue(),
    added: added.join('\n'),
    removed: removed.join('\n'),
    cursorLine: pos?.lineNumber ?? null,
    toggle:
      document
        .querySelector(
          '.diff-controls [aria-label="Inline view"], .diff-controls [aria-label="Side-by-side view"]',
        )
        ?.getAttribute('aria-label') ?? null,
  };
  if (!spec) return info;
  const holds = Object.entries(spec).every(([side, marks]) =>
    marks.every((m) => info[side].includes(m)),
  );
  return holds ? info : null;
}

const diffInfo = (page) => page.evaluate(readDiff, null);

/**
 * Wait in the page until the mounted diff editor holds every mark in `spec` ({ added: [...],
 * modified: [...] }); returns the last info either way, so the caller's assert names the failure.
 */
async function waitDiff(page, spec, timeout = 15000) {
  try {
    const handle = await page.waitForFunction(readDiff, spec, { timeout });
    return await handle.jsonValue();
  } catch (error) {
    if (error.name !== 'TimeoutError') throw error;
    return diffInfo(page);
  }
}

async function closeTab(page, title) {
  const titles = await tabTitles(page);
  const i = titles.indexOf(title);
  assert(i >= 0, `no tab titled "${title}" to close (tabs: ${JSON.stringify(titles)})`);
  await page.locator('.tabbar [role="tab"]').nth(i).locator('.tab__close').click();
  await page.waitForFunction((t) => !window.__sd.titles().includes(t), title, { timeout: 8000 });
}

async function activateTab(page, title) {
  const i = (await tabTitles(page)).indexOf(title);
  assert(i >= 0, `no tab titled "${title}"`);
  await page.locator('.tabbar [role="tab"]').nth(i).click();
  await waitActiveTab(page, title);
}

/**
 * Samples, once per animation frame, how many distinct token classes each side of the diff
 * editor paints. A side with no tokenization paints everything as the default `mtk1`, so a count
 * of 1 means "plain". Armed BEFORE the click, because in the hidden e2e window a frame is ~1 s
 * and the interesting frames are the first few after mount.
 */
const armPaintOrder = (page, title) =>
  page.evaluate((want) => {
    window.__paint = [];
    let n = 0;
    const classes = (side) =>
      new Set(
        Array.from(
          document.querySelectorAll(`.difftab .editor.${side} .view-lines span[class*="mtk"]`),
          (s) => s.className,
        ),
      ).size;
    const tick = () => {
      n += 1;
      // Until the tab switch commits, the editor on screen is the previous tab's.
      const onTarget = window.__sd.active() === want;
      const o = onTarget ? classes('original') : 0;
      const m = onTarget ? classes('modified') : 0;
      window.__paint.push([n, o, m]);
      if ((o > 1 && m > 1) || n > 60) return;
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }, title);

/**
 * The first frame the modified side shows syntax colours, the original side must too. The
 * regression this guards painted the original plain for ~5 frames after the modified side had
 * its colours (a mount-time view-state restore tokenized only the modified viewport).
 */
async function assertSidesHighlightTogether(page, label) {
  const trace = await page
    .waitForFunction(
      () => {
        const t = window.__paint;
        const last = t[t.length - 1];
        return last && ((last[1] > 1 && last[2] > 1) || last[0] > 60) ? t : null;
      },
      null,
      { timeout: 90000 },
    )
    .then((h) => h.jsonValue());
  const first = trace.find(([, , m]) => m > 1);
  const shown = trace.map((f) => f.join('/')).join(' ');
  assert(first, `${label}: the modified side never got syntax colours; frames ${shown}`);
  assert(
    first[1] > 1,
    `${label}: original side painted plain while the modified side was highlighted; frames (n/orig/mod) ${shown}`,
  );
  log(`${label}: both sides highlighted from the same frame (${shown}) ✓`);
}

// ── Scenarios ──────────────────────────────────────────────────────────────────────────────

async function stagedAndUnstagedTabs(page) {
  await (await changeRow(page, 'Staged', 'both.ts')).click();
  await waitActiveTab(page, 'both.ts (Index)');
  const idx = await waitDiff(page, { added: [STAGED_MARK] });
  assert(
    idx?.added.includes(STAGED_MARK) && !idx.added.includes(UNSTAGED_MARK),
    `(Index) must change only the staged line; added=${JSON.stringify(idx?.added)}`,
  );

  const row = await changeRow(page, 'Changes', 'both.ts');
  await armPaintOrder(page, 'both.ts (Working Tree)');
  await row.click();
  await waitActiveTab(page, 'both.ts (Working Tree)');
  await assertSidesHighlightTogether(page, '(Working Tree)');
  const wt = await waitDiff(page, { added: [UNSTAGED_MARK] });
  assert(
    wt?.added.includes(UNSTAGED_MARK) && !wt.added.includes(STAGED_MARK),
    `(Working Tree) must change only the unstaged line; added=${JSON.stringify(wt?.added)}`,
  );
  assert(
    (await tabTitles(page)).includes('both.ts (Index)'),
    '(Index) must still be open beside (Working Tree)',
  );
  const titleAttr = await (await changeRow(page, 'Staged', 'both.ts')).getAttribute('title');
  assert(titleAttr === 'Open staged diff', `staged row tooltip: "${titleAttr}"`);
  log('Staged row → (Index), Changes row → (Working Tree), both open ✓');
}

async function unscopedOpenerUnchanged(page) {
  await (await changeRow(page, 'Changes', 'both.ts')).click({ button: 'right' });
  await assertMenuGroups(
    page,
    'change row',
    [
      ['Open diff', 'Open file'],
      ['Copy path', REVEAL],
      ['Stage all', 'Unstage all'],
      ['Stash changes', 'Pop stash'],
      ['Discard all changes'],
    ],
    ['Discard all changes'],
  );
  await page.getByRole('menuitem', { name: 'Open diff', exact: true }).click();
  await waitActiveTab(page, 'both.ts');
  const all = await waitDiff(page, { added: [STAGED_MARK, UNSTAGED_MARK] });
  assert(
    all?.added.includes(STAGED_MARK) && all.added.includes(UNSTAGED_MARK),
    `unscoped tab must change both lines against HEAD; added=${JSON.stringify(all?.added)}`,
  );
  await closeTab(page, 'both.ts');
  log('context-menu "Open diff" is still the unscoped both.ts tab ✓');
}

async function reviewCardAtScope(page) {
  await closeTab(page, 'both.ts (Working Tree)');
  await openReview(page);
  await page.waitForSelector('.review .rcard', { state: 'visible', timeout: 15000 });
  await page.getByRole('radio', { name: 'Unstaged', exact: true }).click();
  await page.waitForFunction(
    () => {
      const card = document.querySelector('.review .rcard[data-path="both.ts"]');
      return !!card && !card.querySelector('.rcard__notice--loading');
    },
    null,
    { timeout: 15000 },
  );
  await page.click('.review .rcard[data-path="both.ts"] .rcard__sbs');
  await waitActiveTab(page, 'both.ts (Working Tree)');
  const wt = await waitDiff(page, { added: [UNSTAGED_MARK] });
  assert(
    wt?.added.includes(UNSTAGED_MARK) && !wt.added.includes(STAGED_MARK),
    `Review@Unstaged card must open the (Working Tree) side; added=${JSON.stringify(wt?.added)}`,
  );
  assert(wt.toggle === 'Inline view', `card-opened diff must be side-by-side; toggle=${wt.toggle}`);
  await closeTab(page, 'Review Changes');
  await openChangesPanel(page);
  log('Review card at Unstaged opens (Working Tree), side-by-side ✓');
}

async function conflictedRowUnscoped(page) {
  const section = (await rowIndex(page, 'Staged', 'conflicted.ts')) >= 0 ? 'Staged' : 'Changes';
  const row = await changeRow(page, section, 'conflicted.ts');
  const titleAttr = await row.getAttribute('title');
  await row.click();
  await waitActiveTab(page, 'conflicted.ts');
  assert(titleAttr === 'Open diff', `conflicted row tooltip: "${titleAttr}"`);
  await closeTab(page, 'conflicted.ts');
  log(`conflicted row (under ${section}) opens the unscoped tab ✓`);
}

async function editOnDiskRefreshes(page, root) {
  await (await changeRow(page, 'Changes', 'both.ts')).click();
  await waitActiveTab(page, 'both.ts (Working Tree)');
  await waitDiff(page, { added: [UNSTAGED_MARK] });
  await page.evaluate(() => {
    const eds = window.monaco.editor
      .getDiffEditors()
      .filter((e) => e.getContainerDomNode().isConnected);
    eds[eds.length - 1].getModifiedEditor().setPosition({ lineNumber: 18, column: 1 });
  });
  appendFileSync(join(root, 'both.ts'), `const later = '${LATER_MARK}';\n`);
  const after = await waitDiff(page, { modified: [LATER_MARK] }, 20000);
  assert(
    after?.modified.includes(LATER_MARK),
    '(Working Tree) must pick up an on-disk edit without being reopened',
  );
  assert(after.cursorLine === 18, `cursor must survive the refresh; on line ${after.cursorLine}`);
  log('on-disk edit refreshed (Working Tree) in place, cursor kept on line 18 ✓');
}

/** Records every "Loading diff…" the center pane ever shows from now on. */
const armLoadingObserver = (page) =>
  page.evaluate(() => {
    window.__loadingSeen = [];
    const center = document.querySelector('.centerpane');
    const check = () => {
      if (center?.textContent?.includes('Loading diff…')) window.__loadingSeen.push(Date.now());
    };
    window.__loadingObs?.disconnect();
    window.__loadingObs = new MutationObserver(check);
    window.__loadingObs.observe(center, { subtree: true, childList: true, characterData: true });
  });

async function stagingEmptiesWorkingTree(page) {
  await activateTab(page, 'both.ts (Working Tree)');
  await armLoadingObserver(page);
  const row = await changeRow(page, 'Changes', 'both.ts');
  await row.hover();
  await row.locator('.change__action[title="Stage this file"]').click();
  await page.waitForFunction(
    () =>
      !Array.from(document.querySelectorAll('.change .change__file')).some(
        (f) => f.textContent === 'both.ts' && f.closest('.change')?.title === 'Open unstaged diff',
      ),
    null,
    { timeout: 15000 },
  );
  const want = 'No unstaged changes in both.ts.';
  const notice = await page
    .waitForFunction(
      (w) => {
        const n = document.querySelector('.docpanel__body .viewer__notice > div');
        return n?.textContent === w ? n.textContent : null;
      },
      want,
      { timeout: 15000 },
    )
    .then((h) => h.jsonValue())
    .catch(() =>
      page.evaluate(() => document.querySelector('.docpanel__body .viewer__notice')?.textContent),
    );
  assert(notice === want, `(Working Tree) must show "${want}" once staged; got "${notice}"`);
  assert(
    (await tabTitles(page)).includes('both.ts (Working Tree)'),
    'the emptied (Working Tree) tab must stay open',
  );
  await activateTab(page, 'both.ts (Index)');
  const idx = await waitDiff(page, { added: [UNSTAGED_MARK, LATER_MARK] });
  assert(
    idx?.added.includes(UNSTAGED_MARK) && idx.added.includes(STAGED_MARK),
    `(Index) must now hold every staged change; added=${JSON.stringify(idx?.added)}`,
  );
  const seen = await page.evaluate(() => window.__loadingSeen.length);
  assert(seen === 0, `a refresh flashed "Loading diff…" ${seen} time(s)`);
  log('staging emptied (Working Tree), (Index) gained the unstaged hunk, no Loading flash ✓');
}

async function untrackedFile(page) {
  await (await changeRow(page, 'Changes', 'new.ts')).click();
  await waitActiveTab(page, 'new.ts (Working Tree)');
  const d = await waitDiff(page, { added: [NEW_MARK] });
  assert(
    d &&
      d.original === '' &&
      d.removed === '' &&
      d.added.replace(/\n$/, '') === d.modified.replace(/\n$/, ''),
    `untracked (Working Tree) must be a whole-file add; ${JSON.stringify(d)}`,
  );
  log('untracked new.ts opens (Working Tree) as a whole-file add ✓');
}

async function restartKeepsScope(page, root) {
  const titles = await tabTitles(page);
  assert(
    titles.includes('both.ts (Index)') && titles.includes('both.ts (Working Tree)'),
    `both scoped tabs must be open before the restart: ${JSON.stringify(titles)}`,
  );
  // The debounced persistDocs has landed once docs.json holds both scopes.
  await waitDocsPersisted(
    userDataDir,
    (docs) =>
      ['staged', 'unstaged'].every((scope) =>
        docs.some((d) => d.kind === 'diff' && d.diffScope === scope && d.path.endsWith('both.ts')),
      ),
    10000,
  );
  await closeApp(launched.app, page);
  launched = await launchApp({ userDataDir });
  const next = launched.page;
  await tapBridge(next);
  await installTabHelpers(next);
  const repoName = root.replace(/\\/g, '/').split('/').filter(Boolean).pop();
  await next.waitForSelector(`.session:has-text("${repoName}")`, { timeout: 45000 });
  await next.locator('.session', { hasText: repoName }).first().click();
  await next.waitForFunction(
    () => {
      const ts = window.__sd.titles();
      return ts.includes('both.ts (Index)') && ts.includes('both.ts (Working Tree)');
    },
    null,
    { timeout: 20000 },
  );
  await activateTab(next, 'both.ts (Index)');
  const idx = await waitDiff(next, { added: [STAGED_MARK] });
  assert(
    idx?.added.includes(STAGED_MARK) && !idx.added.includes(UNSTAGED_MARK),
    `restored (Index) must show the staged side; added=${JSON.stringify(idx?.added)}`,
  );
  await activateTab(next, 'both.ts (Working Tree)');
  const wt = await waitDiff(next, { added: [UNSTAGED_MARK] });
  assert(
    wt?.added.includes(UNSTAGED_MARK) && !wt.added.includes(STAGED_MARK),
    `restored (Working Tree) must show the unstaged side; added=${JSON.stringify(wt?.added)}`,
  );
  log('both scoped tabs restored with their titles and content ✓');

  await closeTab(next, 'both.ts (Index)');
  await next.locator('.tabbar [role="tab"][aria-selected="true"]').focus();
  await next.keyboard.press('Control+Shift+T');
  await waitActiveTab(next, 'both.ts (Index)');
  const re = await waitDiff(next, { added: [STAGED_MARK] });
  assert(
    re?.added.includes(STAGED_MARK) && !re.added.includes(UNSTAGED_MARK),
    `Mod+Shift+T must reopen (Index) with the staged side; added=${JSON.stringify(re?.added)}`,
  );
  log('Mod+Shift+T reopened (Index) with its scope ✓');
  return next;
}

/**
 * The host catches every blob/fs failure itself, so there is no natural way to make a read
 * fail. Rewrite the host's `fileDiff` replies for `leaf` into error DTOs while the flag is set.
 */
const setDiffFailure = (app, leaf, on) =>
  patchMain(
    app,
    (electron, [l, flag]) => {
      global.__failDiffLeaf = flag ? l : null;
      const wc = electron.BrowserWindow.getAllWindows()[0].webContents;
      if (wc.__failWrapped) return;
      wc.__failWrapped = true;
      const send = wc.send.bind(wc);
      wc.send = (channel, msg, ...rest) => {
        const leafNow = global.__failDiffLeaf;
        if (leafNow && msg?.type === 'fileDiff' && msg.doc.path.endsWith(leafNow))
          msg = { ...msg, doc: { ...msg.doc, head: '', work: '', error: 'e2e: injected failure' } };
        return send(channel, msg, ...rest);
      };
    },
    [leaf, on],
  );

async function retryRecoversAndKeepsFocus(page) {
  await setDiffFailure(launched.app, 'both.ts', true);
  await (await changeRow(page, 'Staged', 'both.ts')).click();
  await waitActiveTab(page, 'both.ts (Index)');
  const errorText = "Couldn't read this diff.";
  await page.waitForFunction(
    (t) => document.querySelector('.difftab .viewer__notice > div')?.textContent === t,
    errorText,
    { timeout: 15000 },
  );
  // An idle project must leave the Error state alone: nothing re-reads it behind the user's back.
  try {
    await page.waitForFunction(
      (t) => document.querySelector('.difftab .viewer__notice > div')?.textContent !== t,
      errorText,
      { timeout: 2000 },
    );
  } catch (error) {
    if (error.name !== 'TimeoutError') throw error;
  }
  const still = await page.evaluate(
    () => document.querySelector('.difftab .viewer__notice > div')?.textContent ?? null,
  );
  assert(still === errorText, `the Error notice must hold while idle; now "${still}"`);

  await setDiffFailure(launched.app, 'both.ts', false);
  await page.locator('.difftab .viewer__notice-action', { hasText: 'Retry' }).click();
  const d = await waitDiff(page, { added: [UNSTAGED_MARK] });
  assert(d?.added.includes(UNSTAGED_MARK), 'Retry must bring the real diff back');
  const focus = await page.evaluate(() => {
    const a = document.activeElement;
    return { tag: a?.tagName ?? null, inTab: !!a?.closest('.difftab') };
  });
  assert(focus.inTab, `after a successful Retry focus must stay in the tab, not ${focus.tag}`);
  log('Error state holds while idle; Retry restores the diff and keeps focus in the tab ✓');
}

// ── Run ────────────────────────────────────────────────────────────────────────────────────

const userDataDir = profileDir('scoped');
let launched = null;
let code = 0;
try {
  const root = makeRepo();
  launched = await launchApp({ userDataDir, defaultBackground: true });
  const { page } = launched;
  await pauseOverlayBackground(page);
  await tapBridge(page);
  await installTabHelpers(page);
  await openSession(page, { path: root.replace(/\\/g, '/') });
  await openChangesPanel(page);

  await stagedAndUnstagedTabs(page);
  await unscopedOpenerUnchanged(page);
  await stillBackground(page);
  await reviewCardAtScope(page);
  await conflictedRowUnscoped(page);
  await editOnDiskRefreshes(page, root);

  const relaunched = await restartKeepsScope(page, root);
  await openChangesPanel(relaunched);
  await stagingEmptiesWorkingTree(relaunched);
  await untrackedFile(relaunched);
  await retryRecoversAndKeepsFocus(relaunched);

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
try {
  await launched?.cleanup();
} catch {
  /* already gone */
}
await finishScenario(code);
