/**
 * Terminal path links v2, MVP flows (plan docs/plans/2026-10-16-terminal-path-links.plan.md
 * T4.6; spec §2.2 rows 2, 4, 27, 32, 55). A non-git parent holds repoA, repoB and a worktree
 * T-123/repoA-wt of repoA (branch feat/x), each with src/index.ts. Every click is a real mouse
 * click at the link's cells, so xterm's hit-test → provider → activate path runs as for a user.
 *
 *   1. `src/index.ts:42` is ambiguous → the picker opens with 3 rows naming each repo/worktree,
 *      focus inside it and its accessible name announcing "3 matches".
 *   2. ArrowDown to repoB + Enter → repoB/src/index.ts opens at line 42.
 *   3. The same link again → repoB is row 0 (last pick).
 *   4. Esc closes it and focus returns to the terminal.
 *   5. `● Update(src/index.ts)` → only the path cells are a link; a click on `U` opens nothing.
 *   6. `…/repoB/src/index.ts` → a single candidate, opened directly.
 *   7. repoA's file deleted on disk, then picked → "no longer exists" toast, no tab opens.
 *   9. Keyboard (row 60): the palette's "Terminal: Open Detected Link…" lists the links on screen;
 *      picking …/repoB/src/index.ts opens it. 9b: Shift+F10 opens the highlighted terminal menu.
 *   7b. After `Bash(cd <parent>/repoA && npm test)`, `src/ctx.ts:9` → the repoA row says
 *      "working here" while the last pick (repoB) keeps row 0 (context is a label only, T7.2).
 *   8. Printed on the bottom row, the link is right-clicked and never moved off: its menu and then
 *      the Copy path picker are clamped up over the resting pointer, which neither highlights nor
 *      takes a row. ArrowDown starts on the menu's first item; Enter copies the top-ranked
 *      match (QA r1 Q3). The picker stays within its 640 px cap.
 *
 * Step 1 also checks the visible heading (Q2) and that the worktree row's accessible name
 * carries its tag and branch (Q4).
 *
 * exit 0 pass/SKIP · 1 assertion failed · 2 infra error
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  assert,
  openSession,
  pollUntil,
  runScenario,
  typeLine,
  waitForOutput,
  waitForShellPrompt,
} from '../../harness.mjs';
import { tabInfo } from '../../helpers/middle-click-fixture.mjs';
import { openPalette, paletteRow } from '../../helpers/middle-click-surfaces-helpers.mjs';
import { waitCursor } from '../../helpers/nav-history-fixture.mjs';

const git = (args, cwd) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
const body = (tag) =>
  `${Array.from({ length: 60 }, (_, i) => `export const ${tag}${i + 1} = ${i + 1};`).join('\n')}\n`;

function makeRepo(dir, tag) {
  mkdirSync(join(dir, 'src'), { recursive: true });
  git(['init', '-q', '-b', 'main'], dir);
  git(['config', 'user.email', 't@t'], dir);
  git(['config', 'user.name', 't'], dir);
  git(['config', 'commit.gpgsign', 'false'], dir);
  writeFileSync(join(dir, 'src', 'index.ts'), body(tag));
  writeFileSync(join(dir, 'src', 'ctx.ts'), body(`${tag}ctx`));
  git(['add', '-A'], dir);
  git(['commit', '-qm', tag], dir);
}

const norm = (p) => (p ?? '').replace(/\\/g, '/').toLowerCase();

const LINE_AMBIG = 'src/index.ts:42';
const LINE_TOOL = '● Update(src/index.ts)';
const LINE_ELIDED = '…/repoB/src/index.ts';
// Its own file: src/index.ts's cache entry is what step 7 relies on, and step 7 deletes repoA's.
const LINE_CTX = 'src/ctx.ts:9';
// Long, so the picker is wide enough to be clamped left of the pointer that opened it.
const DEEP_DIR = 'src/a-deliberately-long-folder-name-so-the-picker-is-wide/deep';
const LINE_BOTTOM = `${DEEP_DIR}/index.ts:7`;

/**
 * The bash form of `echo <line>`: the Windows lines are cmd.exe syntax, which bash would parse
 * (parentheses, `:`) as a syntax error. Single quotes keep them literal; a `'` in a line would end
 * the quote early, so such a line is refused rather than sent.
 */
function bashEcho(line) {
  if (line.includes("'")) throw new Error(`bashEcho: line contains a single quote: ${line}`);
  return `echo '${line}'`;
}

runScenario('terminal-path-links-v2', async ({ page, log }) => {
  const parent = mkdtempSync(join(tmpdir(), 'conduit-pl2-')).replace(/\\/g, '/');
  makeRepo(join(parent, 'repoA'), 'a');
  makeRepo(join(parent, 'repoB'), 'b');
  mkdirSync(join(parent, 'T-123'));
  git(
    ['worktree', 'add', '-q', '-b', 'feat/x', join(parent, 'T-123', 'repoA-wt')],
    join(parent, 'repoA'),
  );
  log('fixture', parent);

  await page.evaluate(() => {
    window.__terms = {};
    window.__termLinkProviders = {};
  });
  const sid = await openSession(page, { path: parent });
  await page.waitForFunction(
    (id) => {
      const s = (window.__sessions || []).find((x) => x.id === id);
      return (
        s?.repos?.length === 3 && Object.values(s.repoGit ?? {}).some((g) => g?.isWorktree === true)
      );
    },
    sid,
    { timeout: 30000 },
  );
  await waitForShellPrompt(page, sid, 30000);
  /** Until the PTY output stops growing: a repaint landing mid-hover moves the rows. */
  const waitQuiet = async () => {
    await page.evaluate(() => {
      window.__capQuietAt = (window.__cap || '').length;
      window.__capQuietT = Date.now();
    });
    await page.waitForFunction(
      () => {
        const len = (window.__cap || '').length;
        if (len !== window.__capQuietAt) {
          window.__capQuietAt = len;
          window.__capQuietT = Date.now();
          return false;
        }
        return Date.now() - window.__capQuietT >= 500;
      },
      null,
      { timeout: 20000 },
    );
  };
  /** Bounded window for a negative: a non-link click must open neither picker nor tab. */
  const observeNothingFor = async (ms, check) => {
    return !(await pollUntil(async () => !(await check()), ms));
  };
  await waitQuiet();
  // Printed by the shell, not written into the xterm: ConPTY repaints its screen when the
  // terminal is re-shown, and bytes it never produced would vanish from under the click.
  // Windows-only: chcp switches cmd's code page; bash has no such step.
  if (process.platform === 'win32') await typeLine(page, sid, 'chcp 65001 >nul');
  for (const line of [LINE_AMBIG, LINE_TOOL, LINE_ELIDED]) {
    await typeLine(page, sid, process.platform === 'win32' ? `echo ${line}` : bashEcho(line));
    await waitForOutput(page, sid, line);
  }
  await waitQuiet();

  /** Viewport point of char `charIdx` of the last row whose text contains `needle`. */
  const cellOf = (needle, charIdx) =>
    page.evaluate(
      ({ id, needle, charIdx }) => {
        const term = window.__terms[id];
        const buf = term.buffer.active;
        let row = -1;
        let col = -1;
        for (let y = 0; y < buf.length; y++) {
          const text = buf.getLine(y)?.translateToString(true) ?? '';
          const at = text.indexOf(needle);
          if (at >= 0) {
            row = y;
            col = at + charIdx;
          }
        }
        const r = term.element.querySelector('.xterm-screen').getBoundingClientRect();
        const cellW = r.width / term.cols;
        const cellH = r.height / term.rows;
        const screenRow = row - buf.viewportY;
        const resetRow = screenRow === 0 ? 1 : 0;
        return {
          row,
          col,
          onScreen: row >= 0 && screenRow >= 0 && screenRow < term.rows && r.width > 0,
          x: r.x + (col + 0.5) * cellW,
          y: r.y + (screenRow + 0.5) * cellH,
          resetX: r.x + cellW / 2,
          resetY: r.y + (resetRow + 0.5) * cellH,
        };
      },
      { id: sid, needle, charIdx },
    );

  /** Real hover then click (or right-click). With `onLink`, the click waits for xterm's pointer cursor — the
   *  same "this is a link" cue a user waits for — so it never lands before the link resolved. */
  const clickAt = async (needle, charIdx, { onLink = true, button = 'left' } = {}) => {
    const c = await cellOf(needle, charIdx);
    assert(c.onScreen, `"${needle}" is not on screen: ${JSON.stringify(c)}`);
    if (onLink && needle === LINE_BOTTOM) {
      await page.evaluate(
        ({ id, row }) => {
          window.__bottomProviderLinks = null;
          window.__termLinkProviders[id].provideLinks(row + 1, (links) => {
            window.__bottomProviderLinks = (links ?? []).map((link) => ({
              text: link.text,
              range: link.range,
            }));
          });
        },
        { id: sid, row: c.row },
      );
      // Diagnostic only: a provider that never calls back is logged, not fatal.
      const links = await pollUntil(() => page.evaluate(() => window.__bottomProviderLinks), 5000);
      const providerLinks = links ? { timedOut: false, links } : { timedOut: true };
      log('bottom-link provider before hover:', JSON.stringify({ cell: c, result: providerLinks }));
    }
    const hovering = () =>
      page.evaluate(
        (id) => !!window.__terms[id].element.querySelector('.xterm-cursor-pointer'),
        sid,
      );
    for (let attempt = 0; attempt < 8; attempt++) {
      // Off the cell first: xterm re-resolves a cell's link only on a mousemove into it, and the
      // pointer may still rest where an earlier, since-repainted link was.
      await page.mouse.move(c.resetX, c.resetY);
      await page.mouse.move(c.x, c.y);
      if (!onLink) break;
      const shown = await page
        .waitForFunction(
          (id) => !!window.__terms[id].element.querySelector('.xterm-cursor-pointer'),
          sid,
          { timeout: 500 },
        )
        .then(() => true)
        .catch(() => false);
      if (shown) break;
    }
    if (onLink) assert(await hovering(), `"${needle}" never showed the link pointer`);
    await page.mouse.click(c.x, c.y, { button });
    return c;
  };

  const pickerRowsText = () =>
    page.evaluate(() =>
      Array.from(document.querySelectorAll('.pathpick [role="option"]')).map(
        (el) => el.textContent ?? '',
      ),
    );

  const activeDocPath = () =>
    page.evaluate(() => {
      const eds = (window.monaco?.editor.getEditors() ?? []).filter(
        (e) => e.getDomNode()?.isConnected,
      );
      const ed = eds.find((e) => e.hasTextFocus()) ?? eds[eds.length - 1];
      return ed?.getModel()?.uri.path ?? null;
    });

  const backToTerminal = async () => {
    await page.click('.tab[data-tabid="__terminal__"]');
    await page.waitForFunction((id) => window.__terms[id]?.element?.offsetWidth > 0, sid, {
      timeout: 10000,
    });
    await waitQuiet();
  };

  // ── 1. ambiguous → picker ──────────────────────────────────────────────────────────
  await clickAt(LINE_AMBIG, 3);
  await page.locator('.pathpick').first().waitFor({ state: 'visible', timeout: 10000 });
  await page.waitForFunction(
    () => document.querySelectorAll('.pathpick [role="option"]').length === 3,
    null,
    {
      timeout: 5000,
    },
  );
  const rows1 = await pickerRowsText();
  log('picker rows:', JSON.stringify(rows1));
  for (const want of ['repoA', 'repoB', 'repoA-wt', 'feat/x']) {
    assert(
      rows1.some((t) => t.includes(want)),
      `picker rows should name ${want}: ${JSON.stringify(rows1)}`,
    );
  }
  const focusedLabel = await page.evaluate(
    () => document.activeElement?.getAttribute('aria-label') ?? '',
  );
  assert(
    focusedLabel.includes('3 matches'),
    `focused element should announce 3 matches, got "${focusedLabel}"`,
  );
  const head = await page.evaluate(() => {
    const el = document.querySelector('.pathpick__head');
    return el
      ? {
          text: el.textContent ?? '',
          shown: el.getBoundingClientRect().height > 0,
          inList: !!el.closest('[role="listbox"]'),
          focusable: el.tabIndex >= 0,
        }
      : null;
  });
  assert(
    head?.shown && head.text === 'src/index.ts · 3 matches' && !head.inList && !head.focusable,
    `the picker should show a non-row, non-focusable heading "src/index.ts · 3 matches", got ${JSON.stringify(head)}`,
  );
  const wtName = await page.evaluate(
    () =>
      Array.from(document.querySelectorAll('.pathpick [role="option"]'))
        .map((el) => el.getAttribute('aria-label') ?? '')
        .find((n) => n.startsWith('repoA-wt')) ?? '',
  );
  assert(
    wtName.includes('Worktree') && wtName.includes('feat/x'),
    `the worktree row's accessible name should carry its tag and branch, got "${wtName}"`,
  );
  log('step 1: picker with 3 named rows and a heading, focus announces the count ✓');

  // ── 2. pick repoB → opens at line 42 ───────────────────────────────────────────────
  const repoBIdx = rows1.findIndex((t) => /^repoB(?!-)/.test(t));
  assert(repoBIdx >= 0, `no repoB row in ${JSON.stringify(rows1)}`);
  for (let i = 0; i < repoBIdx; i++) await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await page.locator('.pathpick').first().waitFor({ state: 'detached', timeout: 5000 });
  await page.waitForFunction(() => (window.monaco?.editor.getEditors() ?? []).length > 0, null, {
    timeout: 15000,
  });
  await waitCursor(page, 42, 15000);
  const opened = norm(await activeDocPath());
  assert(
    opened.endsWith('/repob/src/index.ts'),
    `repoB's index.ts should be the active doc, got ${opened}`,
  );
  log('step 2: repoB/src/index.ts opened at line 42 ✓');

  // ── 3. last pick ranks first ───────────────────────────────────────────────────────
  await backToTerminal();
  await clickAt(LINE_AMBIG, 3);
  await page.locator('.pathpick').first().waitFor({ state: 'visible', timeout: 10000 });
  const rows3 = await pickerRowsText();
  assert(
    /^repoB(?!-)/.test(rows3[0] ?? ''),
    `row 0 should be repoB after picking it, got ${JSON.stringify(rows3)}`,
  );
  log('step 3: last pick is row 0 ✓');

  // ── 4. Esc closes, focus back in the terminal ──────────────────────────────────────
  await page.keyboard.press('Escape');
  await page.locator('.pathpick').first().waitFor({ state: 'detached', timeout: 5000 });
  const focusCls = await page.evaluate(() => document.activeElement?.className ?? '');
  assert(
    focusCls.includes('xterm-helper-textarea'),
    `focus should return to the terminal, got "${focusCls}"`,
  );
  log('step 4: Esc returns focus to the terminal ✓');

  // ── 5. tool header: only the path cells link ───────────────────────────────────────
  const tool = await cellOf(LINE_TOOL, 0);
  const links = await page.evaluate(
    ({ id, row }) =>
      new Promise((resolve) => {
        window.__termLinkProviders[id].provideLinks(row + 1, (ls) =>
          resolve(
            (ls ?? []).map((l) => ({ text: l.text, start: l.range.start.x, end: l.range.end.x })),
          ),
        );
      }),
    { id: sid, row: tool.row },
  );
  const pathCol = LINE_TOOL.indexOf('src/');
  log('tool-header links:', JSON.stringify(links), 'path col', tool.col + pathCol);
  assert(
    links.length === 1 &&
      links[0].text === 'src/index.ts' &&
      links[0].start === tool.col + pathCol + 1,
    `the tool header's only link should be its path cells, got ${JSON.stringify(links)}`,
  );
  const tabsBefore = (await tabInfo(page)).length;
  await clickAt(LINE_TOOL, LINE_TOOL.indexOf('U'), { onLink: false });
  assert(
    await observeNothingFor(
      800,
      async () =>
        (await page.locator('.pathpick').count()) === 0 &&
        (await tabInfo(page)).length === tabsBefore,
    ),
    'a click on "Update(" must open nothing',
  );
  log('step 5: tool header links only its path ✓');

  // ── 6. truncated …/ path → single candidate opens directly ─────────────────────────
  await clickAt(LINE_ELIDED, 4);
  await page.waitForFunction(
    () => {
      const eds = (window.monaco?.editor.getEditors() ?? []).filter(
        (e) => e.getDomNode()?.isConnected,
      );
      return eds.some((e) =>
        (e.getModel()?.uri.path ?? '').toLowerCase().endsWith('/repob/src/index.ts'),
      );
    },
    null,
    { timeout: 15000 },
  );
  assert(
    (await page.locator('.pathpick').count()) === 0,
    'a single candidate must open without the picker',
  );
  log('step 6: …/repoB/src/index.ts opened directly ✓');

  // ── 7. stale candidate → toast, nothing opens ──────────────────────────────────────
  rmSync(join(parent, 'repoA', 'src', 'index.ts'));
  await backToTerminal();
  const tabs7 = (await tabInfo(page)).length;
  await clickAt(LINE_AMBIG, 3);
  await page.locator('.pathpick').first().waitFor({ state: 'visible', timeout: 10000 });
  const rows7 = await pickerRowsText();
  const repoAIdx = rows7.findIndex((t) => /^repoA(?!-)/.test(t));
  assert(
    repoAIdx >= 0,
    `repoA should still be offered from the cache, got ${JSON.stringify(rows7)}`,
  );
  for (let i = 0; i < repoAIdx; i++) await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await page.locator('.toast').first().waitFor({ state: 'visible', timeout: 5000 });
  const toastText = await page.locator('.toast').last().textContent();
  assert(
    /no longer exists/.test(toastText ?? ''),
    `expected a "no longer exists" toast, got "${toastText}"`,
  );
  assert((await tabInfo(page)).length === tabs7, 'a stale pick must open no tab');
  log('step 7: stale pick toasts and opens nothing ✓');

  // ── 7b. context root (v1, T7.3): the agent was working in repoA ────────────────────
  // One command, so no prompt line (itself a path under home) lands between the two lines, as in
  // agent output. cmd's `^` keeps `(`, `)` and `&&` literal inside the echo.
  await typeLine(
    page,
    sid,
    process.platform === 'win32'
      ? `(echo Bash^(cd ${parent}/repoA ^&^& npm test^) & echo ${LINE_CTX})`
      : `printf 'Bash(cd %s/repoA && npm test)\\n%s\\n' '${parent}' '${LINE_CTX}'`,
  );
  await waitForOutput(page, sid, LINE_CTX);
  await waitQuiet();
  await clickAt(LINE_CTX, 3);
  await page.locator('.pathpick').first().waitFor({ state: 'visible', timeout: 10000 });
  const rowsCtx = await pickerRowsText();
  log('context rows:', JSON.stringify(rowsCtx));
  // T7.2 made context a label only, so the last pick (repoB) keeps row 0 and only the label moves.
  assert(
    /^repoB(?!-)/.test(rowsCtx[0] ?? ''),
    `the last pick should keep row 0 over the context root, got ${JSON.stringify(rowsCtx)}`,
  );
  const here = rowsCtx.filter((t) => t.includes('working here'));
  assert(
    here.length === 1 && /^repoA(?!-)/.test(here[0]),
    `exactly the repoA row should say "working here", got ${JSON.stringify(rowsCtx)}`,
  );
  await page.keyboard.press('Escape');
  await page.locator('.pathpick').first().waitFor({ state: 'detached', timeout: 5000 });
  log('step 7b: the context root labels the repoA row "working here" ✓');

  // ── 8. a resting pointer under the clamped menu and picker takes neither ───────────
  for (const dir of ['repoA', 'repoB', 'T-123/repoA-wt']) {
    mkdirSync(join(parent, dir, DEEP_DIR), { recursive: true });
    writeFileSync(join(parent, dir, DEEP_DIR, 'index.ts'), body('d'));
  }
  // The explorer would keep the terminal's right edge too far from the window's for the menu to
  // be clamped left over the pointer. Out of the terminal first: it keeps this chord for the shell.
  if (await page.isVisible('.rightpane')) {
    const colsBefore = await page.evaluate((id) => window.__terms[id].cols, sid);
    await page.evaluate(() => document.activeElement?.blur());
    await page.keyboard.press('Control+Shift+E');
    await page.locator('.rightpane').first().waitFor({ state: 'hidden', timeout: 8000 });
    // The right-aligned line below is padded to the terminal's width, so wait for the refit.
    await page.waitForFunction(
      ({ id, before }) => window.__terms[id].cols > before,
      { id: sid, before: colsBefore },
      { timeout: 8000 },
    );
    await waitQuiet();
  }
  await typeLine(page, sid, process.platform === 'win32' ? 'cls' : 'clear');
  // Blank lines first and right-aligned, so the link lands in the bottom-right corner and the
  // menu and picker are clamped up and left over the pointer that clicked it (unclamped, the
  // pointer only ever rests on the frame's own padding).
  await typeLine(
    page,
    sid,
    process.platform === 'win32'
      ? 'for /L %i in (1,1,120) do @echo.'
      : 'for i in $(seq 120); do echo; done',
  );
  const cols = await page.evaluate((id) => window.__terms[id].cols, sid);
  // Both forms end at column cols-1: the Windows padding is cols-1 minus the link's length.
  await typeLine(
    page,
    sid,
    process.platform === 'win32'
      ? `echo ${' '.repeat(cols - LINE_BOTTOM.length - 1)}${LINE_BOTTOM}`
      : `printf '%*s\\n' ${cols - 1} '${LINE_BOTTOM}'`,
  );
  await waitForOutput(page, sid, LINE_BOTTOM);
  await waitQuiet();
  // What the app copies, not what the OS clipboard holds (see markdown-viewer.e2e.mjs).
  await page.evaluate(() => {
    window.__copied = [];
    navigator.clipboard.writeText = async (text) => {
      window.__copied.push(text);
    };
  });
  const c8 = await clickAt(LINE_BOTTOM, LINE_BOTTOM.length - 6, { button: 'right' });
  await page.locator('.ctxmenu[role="menu"]').first().waitFor({ state: 'visible', timeout: 10000 });
  /** Where the pointer rests relative to `rowSel` rows under `frameSel`, and whether the row
   *  under it paints a hover fill a row it is not over does not (one highlight only). */
  const restingOn = (frameSel, rowSel, at = c8) =>
    page.evaluate(
      ({ x, y, frameSel, rowSel }) => {
        const frame = document.querySelector(frameSel);
        const rows = Array.from(frame?.querySelectorAll(rowSel) ?? []);
        const under = document.elementFromPoint(x, y)?.closest(rowSel);
        const underIdx = under ? rows.indexOf(under) : -1;
        const activeIdx = rows.findIndex((el) => el.classList.contains('ctxmenu__item--active'));
        const other = rows.find((_, i) => i !== underIdx && i !== activeIdx);
        const bg = (el) => (el ? getComputedStyle(el).backgroundColor : null);
        return {
          underIdx,
          activeIdx,
          underHovered: !!under?.matches(':hover'),
          underBg: bg(under),
          otherBg: bg(other),
          pointer: frame?.getAttribute('data-pointer') ?? null,
          width: frame?.getBoundingClientRect().width ?? 0,
          top: rows[0]?.textContent ?? '',
          labels: rows.map((el) => el.textContent ?? ''),
          at: { x, y, vw: window.innerWidth, vh: window.innerHeight },
          rect: frame?.getBoundingClientRect().toJSON(),
        };
      },
      { ...at, frameSel, rowSel },
    );
  /** Chromium sends a row that lands under a stationary pointer a pointermove at the same point,
   *  but on its own schedule; sending it here makes the hover state deterministic without moving
   *  at all, so an ungated pointermove handler fails this step (the unit test models the same). */
  const settleRestingPointer = async (rowSel, at = c8) => {
    await page.mouse.move(at.x, at.y);
    await page.waitForFunction(
      ({ x, y, rowSel: sel }) => !!document.elementFromPoint(x, y)?.closest(sel)?.matches(':hover'),
      { x: at.x, y: at.y, rowSel },
      { timeout: 5000 },
    );
  };
  await settleRestingPointer('.ctxmenu__item');
  const menu8 = await restingOn('.ctxmenu[role="menu"]', '.ctxmenu__item');
  log('step 8 menu: pointer rests on item', menu8.underIdx, 'active', menu8.activeIdx);
  assert(
    menu8.underIdx >= 1 && menu8.underHovered,
    `precondition: the resting pointer should hover a menu item below the first, got ${JSON.stringify(menu8)}`,
  );
  assert(
    menu8.activeIdx === -1 && menu8.pointer === 'resting',
    `a right-click menu should highlight nothing under a resting pointer, got ${JSON.stringify(menu8)}`,
  );
  assert(
    menu8.underBg === menu8.otherBg,
    `the item under a resting pointer should not paint a hover fill, got ${JSON.stringify(menu8)}`,
  );
  await page.keyboard.press('ArrowDown');
  const first8 = await page.evaluate(
    () => document.querySelector('.ctxmenu[role="menu"] .ctxmenu__item--active')?.textContent,
  );
  assert(
    first8 === menu8.labels[0],
    `ArrowDown should start on the first item, not after the one under the pointer; got "${first8}"`,
  );
  await page.keyboard.press('ArrowDown');
  const copy8 = await page.evaluate(
    () => document.querySelector('.ctxmenu[role="menu"] .ctxmenu__item--active')?.textContent,
  );
  assert(/^Copy path/.test(copy8 ?? ''), `the second item should be Copy path, got "${copy8}"`);
  await page.keyboard.press('Enter');
  await page.locator('.pathpick').first().waitFor({ state: 'visible', timeout: 10000 });
  await page.waitForFunction(
    () => document.querySelectorAll('.pathpick [role="option"]').length === 3,
    null,
    { timeout: 5000 },
  );
  assert(
    await page.isVisible('.pathpick'),
    'the picker should outlive the Enter that opened it: a key the menu takes must not reach the shell',
  );
  // The picker is clamped around the click point, so that point no longer rests on one of its
  // rows. Measure row 1's centre off the picker's own rect, then reopen the picker with the
  // pointer already parked there: a pointer that has not moved since the frame opened never takes
  // a row (hover-gate.ts), while moving onto a row after it opened would.
  const pickAt = await page.evaluate(() => {
    const r = document.querySelectorAll('.pathpick [role="option"]')[1].getBoundingClientRect();
    return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
  });
  await page.keyboard.press('Escape');
  await page.locator('.pathpick').first().waitFor({ state: 'detached', timeout: 5000 });
  await page.mouse.move(pickAt.x, pickAt.y);
  await clickAt(LINE_BOTTOM, LINE_BOTTOM.length - 6, { button: 'right' });
  await page.locator('.ctxmenu[role="menu"]').first().waitFor({ state: 'visible', timeout: 10000 });
  // Home first: parking the pointer may have highlighted a menu row, and the assertions above
  // already proved where ArrowDown starts under a resting pointer.
  await page.keyboard.press('Home');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await page.locator('.pathpick').first().waitFor({ state: 'visible', timeout: 10000 });
  await page.waitForFunction(
    () => document.querySelectorAll('.pathpick [role="option"]').length === 3,
    null,
    { timeout: 5000 },
  );
  await settleRestingPointer('[role="option"]', pickAt);
  const pick8 = await restingOn('.pathpick', '[role="option"]', pickAt);
  log('step 8 picker: pointer rests on row', pick8.underIdx, 'active', pick8.activeIdx);
  assert(
    pick8.underIdx >= 1 && pick8.underHovered,
    `precondition: the resting pointer should hover a picker row below the first, got ${JSON.stringify(pick8)}`,
  );
  assert(
    pick8.activeIdx === 0,
    `the top-ranked row should stay active under a resting pointer, got ${JSON.stringify(pick8)}`,
  );
  assert(
    pick8.underBg === pick8.otherBg,
    `the row under a resting pointer should not paint a hover fill, got ${JSON.stringify(pick8)}`,
  );
  // The deep path makes every row want more than 640 px; the cap must hold anyway.
  assert(pick8.width <= 640, `the picker should be at most 640 px wide, got ${pick8.width}`);
  const topRepo = `${
    /^repoA-wt/.test(pick8.top) ? '/t-123/repoa-wt' : /^repoB/.test(pick8.top) ? '/repob' : '/repoa'
  }/${DEEP_DIR}/index.ts`;
  await page.keyboard.press('Enter');
  await page.locator('.pathpick').first().waitFor({ state: 'detached', timeout: 5000 });
  const copied8 = norm((await page.evaluate(() => window.__copied))[0]);
  assert(copied8.endsWith(topRepo), `Enter should copy the top-ranked ${topRepo}, got ${copied8}`);
  log('step 8: a resting pointer takes neither the menu item nor the picker row ✓');

  // ── 9. keyboard path (v1 row 60): the palette's "Open Detected Link…" ──────────────
  await backToTerminal();
  await typeLine(page, sid, process.platform === 'win32' ? 'cls' : 'clear');
  await typeLine(
    page,
    sid,
    process.platform === 'win32' ? `echo ${LINE_ELIDED}` : bashEcho(LINE_ELIDED),
  );
  await waitForOutput(page, sid, LINE_ELIDED, 4);
  await waitQuiet();
  const tabs9 = (await tabInfo(page)).length;
  await openPalette(page, '>Terminal: Open Detected Link');
  await paletteRow(page, 'Terminal: Open Detected Link…').waitFor({ timeout: 5000 });
  await page.keyboard.press('Enter');
  await page.locator('.pathpick').first().waitFor({ state: 'visible', timeout: 10000 });
  const rows9 = await pickerRowsText();
  log('detected links:', JSON.stringify(rows9));
  const elidedIdx = rows9.findIndex((t) => t.startsWith(LINE_ELIDED));
  assert(elidedIdx >= 0, `the picker should list ${LINE_ELIDED}, got ${JSON.stringify(rows9)}`);
  for (let i = 0; i < elidedIdx; i++) await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await page.locator('.pathpick').first().waitFor({ state: 'detached', timeout: 5000 });
  // The terminal tab was active; the pick makes repoB's index.ts the active tab.
  await page.waitForFunction(
    () =>
      document.querySelector('.tabbar [role="tab"].tab--active span')?.textContent === 'index.ts',
    null,
    { timeout: 15000 },
  );
  const active9 = (await tabInfo(page)).find((t) => t.active) ?? null;
  assert(
    active9?.title === 'index.ts',
    `index.ts should be the active tab, got ${JSON.stringify(active9)}`,
  );
  assert(
    norm(await activeDocPath()).endsWith('/repob/src/index.ts'),
    `repoB's index.ts should be the active doc, got ${await activeDocPath()}`,
  );
  assert((await tabInfo(page)).length >= tabs9, 'the picked link should open in a tab');
  log('step 9: Open Detected Link → picker → Enter opened repoB/src/index.ts ✓');

  // ── 9b. Shift+F10 with the cursor on no link → the terminal menu, keyboard-highlighted ─
  await backToTerminal();
  await page.evaluate((id) => window.__terms[id].focus(), sid);
  await page.keyboard.press('Shift+F10');
  await page.locator('.ctxmenu').first().waitFor({ state: 'visible', timeout: 5000 });
  const kb = await page.evaluate(() => ({
    active: document.querySelector('.ctxmenu .ctxmenu__item--active .ctxmenu__label')?.textContent,
    labels: Array.from(document.querySelectorAll('.ctxmenu .ctxmenu__label')).map(
      (el) => el.textContent,
    ),
  }));
  assert(
    kb.labels.includes('Find') && !kb.labels.includes('Copy path') && !!kb.active,
    `Shift+F10 should open the terminal menu with a highlighted item, got ${JSON.stringify(kb)}`,
  );
  await page.keyboard.press('Escape');
  log('step 9b: Shift+F10 opens the keyboard-highlighted terminal menu ✓');
});
