/**
 * split-editor-move — moving tabs between editor groups and group-scoped navigation
 * (docs/specs/archive/2026-09-28-split-editor.md §7). Starts from split-editor-split's end state, replayed
 * as setup in one launch (`replaySplitToE6`). These steps run in that session, not after a restart
 * as in the unsplit original, so they no longer exercise a restored layout:
 *   M1  with one group, Move to Other Group is enabled and Mod+Alt+ArrowRight creates the right
 *       group holding the tab, active and focused; the reverse move collapses it again.
 *   MV  Mod+Alt+ArrowRight moves the active tab from the left group to the right, which becomes
 *       active.
 *   RV  Review scrolled in one group, moved to the other, keeps its scroll anchor (±2px).
 *   E4  F12 in the left group navigates the left group; the right one is untouched.
 *   E5  explorer opens land in the active group, and in the right one while the left shows the
 *       Terminal.
 */

import {
  assert,
  e2ePlatformSupported,
  finishScenario,
  launchApp,
  makeLog,
  openReview,
  openSession,
} from '../../harness.mjs';
import {
  editorPosition,
  explorer,
  G,
  groupCount,
  groupState,
  groupTabs,
  makeSplitRepo,
  openFromExplorer,
  replaySplitToE6,
  same,
  tabOf,
  tokenPoint,
  waitPolite,
  waitShown,
} from '../../helpers/split-editor-helpers.mjs';

if (!e2ePlatformSupported()) {
  console.log('[split-editor-move] SKIP — suite does not run on this platform (macOS)');
  await finishScenario(0);
}

const log = makeLog('split-editor-move');

const { repoArg, hasGit } = makeSplitRepo();

/** One group holding b.ts → split a.ts, then move b.ts from the left group with the keyboard. */
async function phaseMove(page) {
  await openFromExplorer(page, 'a.ts');
  await page.locator(`${G(1)} .monaco-editor`).click();
  await page.keyboard.press('Control+Backslash');
  await page.waitForFunction(() => document.querySelectorAll('.editor-group').length === 2, null, {
    timeout: 10000,
  });
  await page.locator(`${G(1)} [role="tab"]`, { hasText: 'b.ts' }).click();
  await page
    .locator(`${G(1)}[data-active="true"] .tab--active`)
    .first()
    .waitFor({ timeout: 5000 });
  await page.locator(`${G(1)} .monaco-editor`).click();
  await page.keyboard.press('Control+Alt+ArrowRight');
  await page
    .waitForFunction(
      (sel) =>
        document.querySelector(`${sel}[data-active="true"] .tab--active span`)?.textContent ===
        'b.ts',
      G(2),
      { timeout: 5000 },
    )
    .catch(() => assert(false, 'MV: b.ts is not the active tab of an active right group'));
  const left = await groupTabs(page, 1);
  assert(!left.includes('b.ts'), `MV: b.ts is still in the left group (${left})`);
  assert(
    (await page.locator(G(1)).getAttribute('data-active')) === null,
    'MV: the left group is still active',
  );
  await waitPolite(page, 'Moved b.ts to right group', 'MV');
  log('MV ✓ Mod+Alt+ArrowRight moved b.ts to the right group');
}

/** One group holding b.ts: Move to Other Group creates group 2 (VS Code "Move Editor into Right
 *  Group"), then the reverse move collapses back to one group. */
async function phaseMoveOneGroup(page) {
  assert((await groupCount(page)) === 1, 'M1: expected one group');
  await tabOf(page, 1, 'b.ts').click({ button: 'right' });
  const item = page.locator('.ctxmenu__item', { hasText: /^Move to Other Group$/ });
  await item.waitFor({ timeout: 5000 }).catch(() => assert(false, 'M1: no Move to Other Group'));
  assert(!(await item.isDisabled()), 'M1: Move to Other Group is disabled with one group');
  await page.keyboard.press('Escape');
  await page.locator(`${G(1)} .monaco-editor`).click();
  await page.keyboard.press('Control+Alt+ArrowRight');
  await page
    .waitForFunction(() => document.querySelectorAll('.editor-group').length === 2, null, {
      timeout: 5000,
    })
    .catch(() => assert(false, 'M1: Mod+Alt+ArrowRight with one group did not create group 2'));
  await waitShown(page, 2, 'b.ts', 'M1');
  assert(!(await groupTabs(page, 1)).includes('b.ts'), 'M1: b.ts is still in the left group');
  await page
    .waitForFunction((sel) => !!document.activeElement?.closest(sel), G(2), { timeout: 5000 })
    .catch(() => assert(false, 'M1: focus is not in the right group'));
  await page.keyboard.press('Control+Alt+ArrowLeft');
  await page
    .waitForFunction(() => document.querySelectorAll('.editor-group').length === 1, null, {
      timeout: 5000,
    })
    .catch(() => assert(false, 'M1: moving b.ts back did not collapse to one group'));
  await waitShown(page, 1, 'b.ts', 'M1');
  log('M1 ✓ Move to Other Group with one group creates the right group');
}

/** The scroller's offset and the card at its top edge, with the edge's offset into that card. */
const reviewAnchor = (page, g) =>
  page.evaluate((sel) => {
    const el = document.querySelector(`${sel} .review__scroll`);
    if (!el) return null;
    const y = el.getBoundingClientRect().top;
    const contentTop = y + Number.parseFloat(getComputedStyle(el).paddingTop);
    const card = [...el.querySelectorAll('.rcard')]
      .sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top)
      .find((c) => c.getBoundingClientRect().bottom > y);
    return {
      scrollTop: Math.round(el.scrollTop),
      path: card?.getAttribute('data-path') ?? null,
      offset: card ? Math.round(y - card.getBoundingClientRect().top) : null,
      logicalOffset: card ? Math.round(contentTop - card.getBoundingClientRect().top) : null,
      metrics: {
        width: el.clientWidth,
        viewportHeight: el.clientHeight,
        scrollHeight: el.scrollHeight,
        pads: [...el.querySelectorAll('.review__pad')].map((p) => p.getBoundingClientRect().height),
        cards: [...el.querySelectorAll('.rcard')].map((c) => ({
          path: c.getAttribute('data-path'),
          height: c.getBoundingClientRect().height,
        })),
        font: card?.querySelector('.rline')
          ? getComputedStyle(card.querySelector('.rline')).font
          : null,
        fonts: document.fonts.status,
      },
    };
  }, G(g));

async function waitReviewSettled(page, g) {
  const selector = `${G(g)} .review__scroll`;
  await page
    .waitForFunction(
      (sel) =>
        new Promise((resolve) => {
          const el = document.querySelector(sel);
          if (!el) return resolve(false);
          let previous = el.scrollTop;
          let stableFrames = 0;
          const frame = () => {
            const current = el.scrollTop;
            stableFrames = Math.abs(current - previous) < 0.5 ? stableFrames + 1 : 0;
            previous = current;
            if (stableFrames >= 4) resolve(true);
            else requestAnimationFrame(frame);
          };
          requestAnimationFrame(frame);
        }),
      selector,
      { timeout: 15000 },
    )
    .catch(() => assert(false, `RV: group ${g} scrollTop did not settle`));
  const sample = await reviewAnchor(page, g);
  assert(sample?.path, `RV: group ${g} has no visible card after settling`);
  await page
    .waitForFunction(
      ({ group, path, offset }) => {
        const id = group === 1 ? 'review:@review' : `g${group}:review:@review`;
        const anchor = window.__rvSaved?.[id];
        return (
          anchor?.topPath?.replaceAll('\\', '/').endsWith(path) &&
          Math.abs(anchor.offset - offset) <= 2
        );
      },
      { group: g, path: sample.path, offset: sample.logicalOffset },
      { timeout: 5000 },
    )
    .catch(() => assert(false, `RV: group ${g} anchor capture did not settle for ${sample.path}`));
  return reviewAnchor(page, g);
}

// The bundled closures own the saved anchor and measured slots; debugger logpoints observe
// those values without changing the scroll/restore code under test. `waitReviewSettled` waits on
// the saved anchor, so losing that point fails here by name; the other points only explain a failure.
async function traceReviewMove(page) {
  const cdp = await page.context().newCDPSession(page);
  const scripts = [];
  cdp.on('Debugger.scriptParsed', (script) => scripts.push(script));
  await cdp.send('Debugger.enable');
  const script = scripts.find((s) => /\/webview\.js$/.test(s.url));
  assert(script, 'RV diagnostics: renderer bundle was not found');
  const { scriptSource } = await cdp.send('Debugger.getScriptSource', {
    scriptId: script.scriptId,
  });
  const lines = scriptSource.split('\n');
  const at = (start, pattern) => {
    const from = lines.findIndex((line) => line.includes(start));
    const lineNumber = lines.findIndex((line, i) => i > from && pattern.test(line));
    assert(from >= 0 && lineNumber >= 0, `RV diagnostics: missing ${start} / ${pattern}`);
    return { lineNumber, match: lines[lineNumber].match(pattern) };
  };
  const save = at('function mergeReviewViewState(', /store\.set\((\w+), (\w+)\)/);
  const [saveId, next] = save.match.slice(1);
  const points = [
    [
      save.lineNumber,
      `(window.__rvSaved ??= {})[${saveId}] = {topPath: ${next}.topPath, offset: ${next}.offset}`,
    ],
  ];
  try {
    points.push(...explainingPoints(lines, at));
  } catch (error) {
    // A refactor may reshape these lines; that must not hide the assertions they explain.
    log(`[RV diagnostics unavailable] ${error.message}`);
  }
  const listener = (message) => {
    if (message.text().startsWith('[RV ')) log(message.text());
  };
  page.on('console', listener);
  for (const [lineNumber, expression] of points) {
    await cdp.send('Debugger.setBreakpoint', {
      location: { scriptId: script.scriptId, lineNumber },
      condition: `(${expression}, false)`,
    });
  }
  return async () => {
    page.off('console', listener);
    await cdp.detach();
  };
}

function explainingPoints(lines, at) {
  const restore = at(
    '// packages/client/review/review-view.tsx',
    /const (\w+) = (?:\w+ \? )?getViewState\((\w+)\)/,
  );
  const restored = at(lines[restore.lineNumber], /(\w+)\.scrollTop = (\w+);/);
  const measured = at('const slot = cardHeight + GAP', /(\w+)\.set\((\w+), (\w+)\)/);
  const previous = at(
    'const slot = cardHeight + GAP',
    /const (\w+) = (\w+)\.get\((\w+)\) \?\? estimatedSlot/,
  );
  const [saved, restoreId] = restore.match.slice(1);
  const [element, top] = restored.match.slice(1);
  const [table, key, slot] = measured.match.slice(1);
  const [oldHeight, previousTable] = previous.match.slice(1);
  assert(table === previousTable, 'RV diagnostics: previous and next heights use different tables');
  return [
    [
      restored.lineNumber + 1,
      `console.log('[RV restore]', JSON.stringify({id: ${restoreId}, saved: {topPath: ${saved}.topPath, offset: ${saved}.offset}, requested: ${top}, actual: ${element}.scrollTop}))`,
    ],
    [
      measured.lineNumber,
      `console.log('[RV onMeasure]', JSON.stringify({key: ${key}, old: ${oldHeight}, next: ${slot}, width: scrollerRef.current?.clientWidth, scrollTop: scrollerRef.current?.scrollTop, group: scrollerRef.current?.closest('.editor-group')?.dataset.group}))`,
    ],
  ];
}

async function pressMove(page, g, key) {
  await page.focus(`${G(g)} .review__scroll`);
  log(
    'RV: saved anchors immediately before move',
    JSON.stringify(await page.evaluate(() => window.__rvSaved)),
  );
  await page.keyboard.press(key);
  const to = g === 1 ? 2 : 1;
  await page
    .locator(`${G(to)}[data-active="true"] .review__scroll`)
    .first()
    .waitFor({ timeout: 10000 })
    .catch(() => assert(false, `RV: Review did not move to an active group ${to}`));
  await waitReviewSettled(page, to);
  log('RV: destination saved anchors', JSON.stringify(await page.evaluate(() => window.__rvSaved)));
  return reviewAnchor(page, to);
}

/**
 * Review opened in the left group, scrolled, moved right and back. The groups differ in width
 * (E8 left the ratio at ~0.3), so the top card and its offset are what must hold. Back in the same
 * group too: a card above may have loaded its diff meanwhile, which moves `scrollTop` but not the view.
 */
async function phaseReviewMove(page) {
  if (!hasGit) {
    log('RV not run (no git)');
    return;
  }
  await page.locator(`${G(1)} .monaco-editor`).click();
  await openReview(page);
  await page
    .locator(`${G(1)} .review .rcard[data-path="rv/f1.txt"] .rline`)
    .first()
    .waitFor({
      state: 'attached',
      timeout: 25000,
    });
  // Mid-list: a fraction of the estimate-sized scrollHeight lands on the end clamp once the
  // narrow group's real heights resolve, and an end-clamped offset can't survive a wider group.
  await page.$eval(`${G(1)} .review__scroll`, (el) => {
    el.scrollTop = 1500;
  });
  // A measurement can still shift the scroller after the debounce interval; sample only after
  // those shifts stop and the live top card has reached the saved-anchor capture.
  const before = await waitReviewSettled(page, 1);
  assert(
    before?.path && before.scrollTop > 200,
    `RV: expected a scrolled Review, got ${JSON.stringify(before)}`,
  );
  const right = await pressMove(page, 1, 'Control+Alt+ArrowRight');
  log('RV: anchor', JSON.stringify(before), '→', JSON.stringify(right));
  assert(
    right?.path === before.path && Math.abs(right.offset - before.offset) <= 2,
    `RV: the right group's top card is ${JSON.stringify(right)}, was ${JSON.stringify(before)}`,
  );
  const back = await pressMove(page, 2, 'Control+Alt+ArrowLeft');
  log('RV: back in the left group', JSON.stringify(back));
  assert(
    back?.path === before.path && Math.abs(back.offset - before.offset) <= 2,
    `RV: Review came back at ${JSON.stringify(back)}, was at ${JSON.stringify(before)}`,
  );
  log('RV ✓ Review moved with its scroll anchor');
}

/** E4: F12 in the left group's c.ts navigates the left group; the right group is untouched. */
async function phaseE4(page) {
  await page.focus(`${G(1)} .review__scroll`);
  await page.keyboard.press('Control+W');
  await page.waitForFunction(() => !document.querySelector('.review'), null, { timeout: 8000 });
  await explorer(page, 'c.ts', 'dblclick');
  await waitShown(page, 1, 'c.ts', 'E4');
  await page
    .locator(`${G(1)} .monaco-editor .view-lines`)
    .first()
    .waitFor({ timeout: 15000 });
  const right = await groupState(page, 2);
  const at = await tokenPoint(page, 1, 'answer');
  assert(at, 'E4: `answer` is not painted in the left editor');
  await page.mouse.click(at.x, at.y);
  await page.keyboard.press('F12');
  await waitShown(page, 1, 'a.ts', 'E4');
  const pos = await editorPosition(page, 1);
  assert(pos?.lineNumber === 1, `E4: the left editor is at ${JSON.stringify(pos)}, not line 1`);
  const after = await groupState(page, 2);
  assert(
    same(after, right),
    `E4: the right group changed ${JSON.stringify(right)} → ${JSON.stringify(after)}`,
  );
  log('E4 ✓ F12 stays in its group');
}

/** E5: an explorer open lands in the active group, and in group 2 while group 1 shows the Terminal. */
async function phaseE5(page) {
  await page.locator(`${G(2)} .monaco-editor`).click();
  await explorer(page, 'x.ts', 'dblclick');
  await waitShown(page, 2, 'x.ts', 'E5');
  assert(!(await groupTabs(page, 1)).includes('x.ts'), 'E5: x.ts also opened in the left group');
  await page.locator(`${G(1)} button.tab[data-tabid="__terminal__"]`).click();
  await page
    .locator(`${G(1)}[data-active="true"] button.tab--active[data-tabid="__terminal__"]`)
    .first()
    .waitFor({
      timeout: 5000,
    });
  await explorer(page, 'y.ts', 'dblclick');
  await waitShown(page, 2, 'y.ts', 'E5 (Terminal in the left group)');
  assert(!(await groupTabs(page, 1)).includes('y.ts'), 'E5: y.ts opened in the left group');
  log('E5 ✓ opens follow the active group, and skip a Terminal-showing left group');
}

let launched = null;
let code = 0;
try {
  launched = await launchApp();
  const { page } = launched;
  await openSession(page, { path: repoArg });
  await replaySplitToE6(page);

  await phaseMoveOneGroup(page);

  await phaseMove(page);
  const stopReviewTrace = await traceReviewMove(page);
  try {
    await phaseReviewMove(page);
  } finally {
    await stopReviewTrace();
  }
  if (hasGit) {
    await phaseE4(page);
  } else {
    log('E4 not run (no git: it closes the Review tab RV opens)');
  }
  await phaseE5(page);

  log('PASS ✓ split-editor-move: all assertions passed');
} catch (e) {
  if (e?.name === 'AssertionError') {
    console.log('[split-editor-move] FAIL ✗', e.message);
    code = 1;
  } else {
    console.error('[split-editor-move] ERROR:', e?.message || e);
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
