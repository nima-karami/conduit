/**
 * Shared driver for the Go to Definition flow-map matrix
 * (docs/specs/archive/2026-08-21-goto-definition-flows.md).
 *
 * NOT a scenario — the runner only picks up `*.e2e.mjs`. The matrix is split across several
 * scenarios (first-party / config / packages / feedback / cap) because one app launch driving
 * all 45 rows runs past the runner's per-scenario guard.
 *
 * Two things make the matrix readable as evidence rather than as a pass/fail bit:
 *   - every row records what it OBSERVED (landed path + line text, peek, toast, Monaco's own
 *     inline message), not just whether it matched; and
 *   - a failing row does not abort the scenario. Rows are collected, printed as a table, and
 *     the scenario exits non-zero at the end. Asserting the SPEC'S TARGET means most rows are
 *     expected to fail against the pre-fix build — the table is the deliverable.
 */

import { realpathSync } from 'node:fs';
import { assert, evaluateMain, installUriPathKey, pollUntil, showRightView } from './harness.mjs';
import { uriPathKey } from './platform.mjs';

export { uriPathKey };

/** Bounded wait for one navigation. The wrapper's own deadline is 6 s. */
const NAV_SETTLE_MS = 7000;
/** How long the post-change observation may keep moving before it is read anyway. */
const NAV_QUIESCE_MS = 4000;

/** How long to wait for the streamed index to report its final chunk. */
const INDEX_READY_MS = 120000;

// ──────────────────────────────────────────────────────────────────────────────
// Index observation
// ──────────────────────────────────────────────────────────────────────────────

/**
 * Record the `projectFiles` stream the same way `ts-index-state` does, so a scenario can
 * wait for "indexed" rather than guessing at a sleep. Install BEFORE opening the session.
 */
export async function tapIndex(page) {
  await page.evaluate(() => {
    if (window.__idxTapped) return;
    window.__idxTapped = true;
    window.__idx = {
      chunks: 0,
      total: 0,
      done: false,
      root: null,
      skipped: 0,
      capped: 0,
      supplemental: 0,
      roots: {},
    };
    window.agentDeck.subscribe((m) => {
      if (m.type !== 'projectFiles') return;
      // MORE THAN ONE ROOT streams into a scenario: the harness's own session indexes the app's
      // repo alongside the fixture. `skipped`/`capped` are per-root, so the tap has to sum them
      // exactly like `ts-index-state` does — keeping the last chunk's numbers reads whichever
      // root happened to finish last.
      const prev = window.__idx.roots[m.root] ?? {};
      const roots = {
        ...window.__idx.roots,
        [m.root]: {
          total: m.supplemental ? (prev.total ?? 0) + m.total : m.total,
          skipped: m.skipped ?? 0,
          capped: m.capped ?? 0,
          done: m.supplemental ? (prev.done ?? false) : m.done,
          first: prev.first ?? m.files[0]?.path,
          last: (m.supplemental ? null : m.files.at(-1)?.path) ?? prev.last,
        },
      };
      const sum = (key) => Object.values(roots).reduce((n, r) => n + (r[key] ?? 0), 0);
      window.__idx = {
        chunks: window.__idx.chunks + 1,
        total: m.total,
        done: m.done,
        root: m.root,
        skipped: sum('skipped'),
        capped: sum('capped'),
        supplemental: window.__idx.supplemental + (m.supplemental ? 1 : 0),
        roots,
      };
    });
  });
}

/**
 * Wait until `root` and every other project that has started streaming are fully indexed. The app's
 * repo joins whenever a slow launch leaves the harness's own session active for 1.5 s, and until it
 * is done "index complete" is false: the worker is still taking in files and rebuilding.
 * `root` is named because the last chunk's `done` says nothing about it (goto-matrix-config row 18
 * timed out on a fixture that had not been indexed at all).
 */
export async function waitForIndexReady(page, log, root) {
  const keys = [...new Set([root, realpathSync.native(root)])].map((p) =>
    p.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase(),
  );
  try {
    await page.waitForFunction(
      (want) => {
        const roots = Object.entries(window.__idx?.roots ?? {});
        return (
          roots.every(([, v]) => v.done) &&
          roots.some(([r]) =>
            want.includes(r.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()),
          )
        );
      },
      keys,
      { timeout: INDEX_READY_MS },
    );
  } catch (e) {
    if (e?.name !== 'TimeoutError') throw e;
    const roots = await page.evaluate(() => window.__idx?.roots);
    assert(
      false,
      `index of ${root} and every project beside it never finished (streamed roots ${JSON.stringify(roots)})`,
    );
  }
  await page.evaluate((active) => {
    window.__idxReadyFor = active;
  }, keys);
  const idx = await page.evaluate(() => window.__idx);
  log?.(
    `index complete: ${idx.total} files in ${idx.chunks} chunk(s) · skipped ${idx.skipped} · capped ${idx.capped} · roots ${JSON.stringify(idx.roots)}`,
  );
  return idx;
}

/**
 * Wait until the TS worker holds what was streamed and has built the project from it. `done` only
 * means the window received the files: the app hands them on at most once a second, and the first
 * build of a few thousand took over 6 s on a slow runner, the app's own limit for a navigation.
 * These scenarios check where a navigation lands and what it says, not how fast the first one is.
 * Needs an open TS file: Monaco has no TypeScript worker before that.
 */
async function waitForWorkerCaughtUp(page) {
  const caughtUp = () =>
    page.evaluate(async () => {
      const getWorker = await window.monaco.typescript.getTypeScriptWorker().catch((error) => {
        // Monaco sets TypeScript up on its own time after the first TS file opens.
        if (error === 'TypeScript not registered!') return null;
        throw error;
      });
      if (!getWorker) return false;
      const worker = await getWorker();
      const holds = async (path) => {
        const uri = window.monaco.Uri.file(path.replace(/\\/g, '/')).toString();
        return (await worker.getScriptText(uri)) !== undefined;
      };
      for (const [r, { first, last }] of Object.entries(window.__idx.roots)) {
        if (!last || (await holds(last))) continue;
        // Over its memory budget the app drops a background project whole, never the active one.
        const active = window.__idxReadyFor.includes(
          r.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase(),
        );
        if (active || (await holds(first))) return false;
      }
      // Answered only once the project is built.
      await worker.getCompilerOptionsDiagnostics('');
      return true;
    });
  assert(
    await pollUntil(caughtUp, INDEX_READY_MS),
    'the TypeScript worker never caught up with the index',
  );
}

/**
 * Wait for a top-up chunk beyond the ones already seen — the `fsChanged` → incremental index
 * path (row 35). Deterministic on purpose: the round trip is watcher debounce + renderer
 * debounce + a `git ls-files` on the host, and a fixed sleep long enough to cover that on a
 * loaded machine would be long enough to hide a regression on a quiet one.
 */
export async function waitForSupplementalIndex(page, seenBefore, timeout = 30000) {
  await page.waitForFunction((n) => (window.__idx?.supplemental ?? 0) > n, seenBefore, { timeout });
  return page.evaluate(() => window.__idx);
}

/** How many top-up chunks the tap has recorded so far. */
export function supplementalCount(page) {
  return page.evaluate(() => window.__idx?.supplemental ?? 0);
}

/** Wait until the stream has STARTED but not finished — the window row 45 lives in. */
export async function waitForIndexStarted(page) {
  await page.waitForFunction(() => (window.__idx?.chunks ?? 0) > 0, null, { timeout: 60000 });
  return page.evaluate(() => window.__idx);
}

// ──────────────────────────────────────────────────────────────────────────────
// Opening files
// ──────────────────────────────────────────────────────────────────────────────

/**
 * Open a file as a doc tab through the host's own `openFileInEditor` route — the same
 * `openFile(path, …)` the explorer click calls, with the path spelled exactly as given (which
 * is what row 42 is about). Driving the tree instead costs one expand per directory level and
 * the matrix opens ~40 files.
 */
export async function openDoc(app, page, sessionId, absPath) {
  const p = absPath.replace(/\\/g, '/');
  await evaluateMain(
    app,
    (electron, { path, sid }) => {
      const w = electron.BrowserWindow.getAllWindows()[0];
      w?.webContents.send('to-webview', {
        type: 'openFileInEditor',
        source: 'os',
        path,
        sessionId: sid,
      });
    },
    { path: p, sid: sessionId },
  );
  await installUriPathKey(page);
  await page.waitForFunction(
    (want) =>
      (window.monaco?.editor.getEditors() ?? []).some(
        (e) => window.__uriPathKey(e.getModel()?.uri.path) === window.__uriPathKey(want),
      ),
    p,
    { timeout: 20000 },
  );
  await page.waitForFunction(
    (want) =>
      Array.from(document.querySelectorAll('.tabbar [role="tab"][aria-selected="true"]')).some(
        (tab) =>
          (tab.getAttribute('data-tabid') ?? '').replace(/\\/g, '/').toLowerCase() ===
          `file:${want.toLowerCase()}`,
      ),
    p,
    { timeout: 20000 },
  );
  if (/\.[cm]?tsx?$/i.test(p) && (await page.evaluate(() => !!window.__idxReadyFor))) {
    await waitForWorkerCaughtUp(page);
  }
}

/**
 * Expand the explorer down to `absPath` and click the leaf — the REAL tree open path, which is
 * what row 42 compares the navigation's path key against.
 *
 * Rows are matched on `data-path`, not on the row's label: the tree is virtualized and its
 * labels carry decoration, so a text selector is both fragile and ambiguous. The click itself
 * is a real mouse click (a synthesized `el.click()` would skip exactly the overlay bugs this suite
 * exists to catch), and on the row, never at a measured point: a deleted file's row can leave the
 * tree in between, and the click then opens the file below.
 */
export async function openViaTree(page, rootPath, relParts) {
  await showRightView(page, 'files');
  await page.locator('.filerow__name').first().waitFor({ timeout: 20000 });
  const root = rootPath.replace(/\\/g, '/');
  const levels = relParts.map((_, i) => `${root}/${relParts.slice(0, i + 1).join('/')}`);
  const leaf = levels[levels.length - 1];
  for (const level of levels) {
    // Opening a file reveals it, so the tree is often ALREADY expanded past this level from an
    // earlier row. Clicking an expanded directory would collapse it — skip ahead to the leaf.
    if (level !== leaf && (await findRow(page, leaf, 1))) break;
    const at = await findRow(page, level);
    if (!at) {
      const seen = await page.evaluate(() =>
        Array.from(document.querySelectorAll('.filerow'))
          .slice(0, 8)
          .map((r) => r.dataset.path ?? '(no data-path)'),
      );
      throw new Error(`openViaTree: no row for ${level}; visible rows: ${seen.join(', ')}`);
    }
    // A reveal can leave a directory expanded with the leaf still unmounted below the window;
    // clicking it then would collapse it.
    if (level !== leaf && at.expanded) continue;
    await rowOf(page, at.path).click({ position: ROW_POINT });
    if (level !== leaf) {
      await page.waitForFunction(
        (want) =>
          Array.from(document.querySelectorAll('.filerow')).some(
            (row) =>
              (row.dataset.path ?? '').replace(/\\/g, '/').toLowerCase() === want.toLowerCase() &&
              row.getAttribute('aria-expanded') === 'true',
          ),
        level,
      );
    }
  }
  const at = await findRow(page, leaf);
  if (!at) throw new Error(`openViaTree: leaf row ${leaf} never appeared`);
  // Double-click, i.e. PIN the tab. A single click opens a preview tab, which the next open
  // replaces in place — that alone would hide a duplicate-tab bug from row 42.
  await rowOf(page, at.path).dblclick({ position: ROW_POINT });
  await page.waitForFunction(
    (want) =>
      Array.from(document.querySelectorAll('.tabbar [role="tab"]')).some(
        (tab) =>
          (tab.getAttribute('data-tabid') ?? '').replace(/\\/g, '/').toLowerCase() ===
            `file:${want.toLowerCase()}` &&
          tab.getAttribute('aria-selected') === 'true' &&
          !tab.classList.contains('tab--preview'),
      ),
    leaf,
  );
  return leaf;
}

/** Left of the buttons a row shows under the pointer. */
const ROW_POINT = { x: 24, y: 10 };

const rowOf = (page, path) => page.locator(`.filerow[data-path=${JSON.stringify(path)}]`).first();

/**
 * Locate one tree row by `data-path`, scanning the virtualized list: only rows intersecting the
 * viewport are mounted, so a row above or below the current scroll simply does not exist in the
 * DOM until the scroller is moved.
 */
async function findRow(page, wantPath, passes = 3) {
  const probe = () =>
    page.evaluate((want) => {
      const row = Array.from(document.querySelectorAll('.filerow')).find(
        (r) => (r.dataset.path ?? '').replace(/\\/g, '/').toLowerCase() === want.toLowerCase(),
      );
      if (!row) return null;
      row.scrollIntoView({ block: 'nearest' });
      const b = row.getBoundingClientRect();
      return b.height > 0
        ? {
            path: row.dataset.path,
            expanded: row.getAttribute('aria-expanded') === 'true',
          }
        : null;
    }, wantPath);

  for (let pass = 0; pass < passes; pass++) {
    const at = await probe();
    if (at) return at;
    // Mounting is driven by a React state update from the scroll event, so each step has to
    // give the renderer a turn before the next probe — a scroll sweep inside one evaluate
    // would run entirely before a single new row exists.
    const geom = await page.evaluate(() => {
      const first = document.querySelector('.filerow');
      const scroller = first?.closest('[class*="scroll"]') ?? first?.parentElement;
      return scroller
        ? { height: scroller.clientHeight, total: scroller.scrollHeight, top: scroller.scrollTop }
        : null;
    });
    if (!geom) return null;
    const step = Math.max(60, geom.height - 40);
    for (let top = 0; top <= geom.total; top += step) {
      const moved = await page.evaluate((t) => {
        const rows = () =>
          Array.from(document.querySelectorAll('.filerow'), (r) => r.dataset.path).join('|');
        const first = document.querySelector('.filerow');
        const scroller = first?.closest('[class*="scroll"]') ?? first?.parentElement;
        if (!scroller) return null;
        const mounted = rows();
        const from = scroller.scrollTop;
        scroller.scrollTop = t;
        window.__rowsBeforeScroll = mounted;
        return scroller.scrollTop !== from;
      }, top);
      // The scroll event drives a React state update that mounts the new rows, so wait for the
      // mounted set to change — unless the scroller did not move, when nothing will.
      if (moved) {
        await page
          .waitForFunction(
            () =>
              Array.from(document.querySelectorAll('.filerow'), (r) => r.dataset.path).join('|') !==
              window.__rowsBeforeScroll,
            null,
            { timeout: NAV_QUIESCE_MS },
          )
          .catch((error) => {
            if (!isTimeout(error)) throw error;
          });
      }
      const hit = await probe();
      if (hit) return hit;
    }
  }
  return null;
}

/**
 * Close every doc tab. A dirty tab raises the app's own save/discard alertdialog — whose
 * backdrop then swallows every later click — so the discard is answered here rather than
 * leaving the scenario wedged behind an invisible modal.
 */
export async function closeAllDocs(page) {
  for (let i = 0; i < 60; i++) {
    const id = await page.evaluate(() => {
      const btn = document.querySelector('.tabbar [role="tab"] .tab__close');
      if (!btn) return null;
      const tab = btn.closest('[role="tab"]');
      const id = tab.getAttribute('data-tabid');
      btn.click();
      return id;
    });
    if (!id) break;
    await page.waitForFunction(
      (id) =>
        !!document.querySelector('[role="alertdialog"]') ||
        !Array.from(document.querySelectorAll('.tabbar [role="tab"]')).some(
          (tab) => tab.getAttribute('data-tabid') === id,
        ),
      id,
    );
    await page.evaluate(() => {
      const dlg = document.querySelector('[role="alertdialog"]');
      if (!dlg) return;
      const buttons = Array.from(dlg.querySelectorAll('button'));
      const discard = buttons.find((b) => /discard/i.test(b.textContent ?? ''));
      (discard ?? buttons[buttons.length - 1])?.click();
    });
    await page.waitForFunction(
      (id) =>
        !Array.from(document.querySelectorAll('.tabbar [role="tab"]')).some(
          (tab) => tab.getAttribute('data-tabid') === id,
        ),
      id,
    );
  }
}

// ──────────────────────────────────────────────────────────────────────────────
// Observation
// ──────────────────────────────────────────────────────────────────────────────

/** Everything a row needs to judge an outcome, read in one page round-trip. */
export function observe(page) {
  return page.evaluate(() => {
    const eds = window.monaco?.editor.getEditors() ?? [];
    const outer = eds.filter((e) => {
      const n = e.getDomNode();
      return n && !n.closest('.zone-widget');
    });
    const ed = outer[outer.length - 1] ?? eds[eds.length - 1] ?? null;
    const model = ed?.getModel() ?? null;
    const pos = ed?.getPosition() ?? null;
    return {
      path: model ? model.uri.path.replace(/^\/+/, '') : null,
      line: pos?.lineNumber ?? null,
      column: pos?.column ?? null,
      lineText: model && pos ? model.getLineContent(pos.lineNumber).trim() : '',
      editors: eds.length,
      tabs: Array.from(document.querySelectorAll('.tabbar [role="tab"]')).map((el) => ({
        title: el.querySelector('span')?.textContent ?? '',
        active: el.getAttribute('aria-selected') === 'true',
      })),
      peek: !!document.querySelector('.monaco-editor .zone-widget'),
      overlay: document.querySelector('.monaco-editor-overlaymessage')?.textContent?.trim() ?? '',
      toasts: Array.from(document.querySelectorAll('.toast__msg')).map((e) =>
        (e.textContent ?? '').trim(),
      ),
      toastCodes: Array.from(document.querySelectorAll('.toast__msg .toast__code')).map(
        (e) => e.textContent ?? '',
      ),
    };
  });
}

// ──────────────────────────────────────────────────────────────────────────────
// Triggering a navigation
// ──────────────────────────────────────────────────────────────────────────────

/** Put the cursor on the `nth` occurrence of `token` in the file that is open as `absPath`. */
export async function placeCursor(page, absPath, token, nth = 0) {
  const p = absPath.replace(/\\/g, '/');
  await installUriPathKey(page);
  const ok = await page.evaluate(
    ({ path, tok, n }) => {
      const ed = (window.monaco?.editor.getEditors() ?? []).find(
        (e) => window.__uriPathKey(e.getModel()?.uri.path) === window.__uriPathKey(path),
      );
      const model = ed?.getModel();
      if (!ed || !model) return false;
      const text = model.getValue();
      let off = -1;
      for (let i = 0; i <= n; i++) off = text.indexOf(tok, off + 1);
      if (off < 0) return false;
      ed.setPosition(model.getPositionAt(off + 1));
      ed.focus();
      return true;
    },
    { path: p, tok: token, n: nth },
  );
  if (!ok) throw new Error(`placeCursor: "${token}" (#${nth}) not found in ${absPath}`);
}

/**
 * Where a character is PAINTED in the editor showing `absPath`: the rect of the glyph at
 * `position`, read from the rendered `.view-line` with a DOM Range. Never derive x from
 * `getScrolledVisiblePosition` — that is Monaco's model of the layout, and it drifts from the
 * paint whenever its font reading does (see editor-far-column.e2e.mjs).
 *
 * `hit` is the position Monaco's own mouse hit-test resolves at the glyph's centre, so a caller
 * can tell a mis-aimed pointer from a product failure before it clicks.
 */
export async function glyphAt(page, absPath, position) {
  const p = absPath.replace(/\\/g, '/');
  await installUriPathKey(page);
  await page.evaluate(
    ({ path, pos }) => {
      const ed = window.monaco.editor
        .getEditors()
        .find((e) => window.__uriPathKey(e.getModel()?.uri.path) === window.__uriPathKey(path));
      ed.revealPositionInCenterIfOutsideViewport(pos);
    },
    { path: p, pos: position },
  );
  await installUriPathKey(page);
  const painted = await page.waitForFunction(
    ({ path, pos }) => {
      const ed = window.monaco.editor
        .getEditors()
        .find((e) => window.__uriPathKey(e.getModel()?.uri.path) === window.__uriPathKey(path));
      const model = ed.getModel();
      const tabSize = model.getOptions().tabSize;
      const text = model.getLineContent(pos.lineNumber);
      // Monaco paints a tab as the spaces up to the next tab stop, so a rendered offset is a
      // visible column, not a string index.
      let rendered = 0;
      for (let i = 0; i < pos.column - 1; i++) {
        rendered += text[i] === '\t' ? tabSize - (rendered % tabSize) : 1;
      }
      const vp = ed.getScrolledVisiblePosition(pos);
      if (!vp) return null;
      const top = ed.getDomNode().getBoundingClientRect().top + vp.top;
      const line = Array.from(ed.getDomNode().querySelectorAll('.view-lines .view-line')).find(
        (el) => Math.abs(el.getBoundingClientRect().top - top) < 2,
      );
      if (!line) return null;
      const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        if (rendered < n.length) {
          const range = document.createRange();
          range.setStart(n, rendered);
          range.setEnd(n, rendered + 1);
          const r = range.getBoundingClientRect();
          const x = r.left + r.width / 2;
          const y = r.top + r.height / 2;
          const hit = ed.getTargetAtClientPoint(x, y)?.position ?? null;
          return { x, y, left: r.left, width: r.width, hit };
        }
        rendered -= n.length;
      }
      return null;
    },
    { path: p, pos: position },
  );
  const at = await painted.jsonValue();
  if (!at) {
    throw new Error(`glyphAt: ${absPath}:${position.lineNumber}:${position.column} is not painted`);
  }
  return at;
}

/**
 * A pointer position on the middle of the `nth` occurrence of `token` in the editor showing
 * `absPath`, taken from the painted glyph. Fails (FAIL) if Monaco's hit-test at that point resolves
 * outside the token, so a click it drives can only fail on the product.
 */
export async function pointOn(page, absPath, token, nth = 0) {
  const p = absPath.replace(/\\/g, '/');
  await installUriPathKey(page);
  const pos = await page.evaluate(
    ({ path, tok, n }) => {
      const ed = window.monaco.editor
        .getEditors()
        .find((e) => window.__uriPathKey(e.getModel()?.uri.path) === window.__uriPathKey(path));
      const model = ed?.getModel();
      if (!model) return null;
      const text = model.getValue();
      let off = -1;
      for (let i = 0; i <= n; i++) off = text.indexOf(tok, off + 1);
      return off < 0 ? null : model.getPositionAt(off + Math.floor(tok.length / 2));
    },
    { path: p, tok: token, n: nth },
  );
  if (!pos) throw new Error(`pointOn: "${token}" (#${nth}) not found in ${absPath}`);
  const at = await glyphAt(page, absPath, pos);
  const start = pos.column - Math.floor(token.length / 2);
  assert(
    at.hit?.lineNumber === pos.lineNumber &&
      at.hit.column >= start &&
      at.hit.column <= start + token.length,
    `pointOn: the painted "${token}" at ${pos.lineNumber}:${pos.column} hit-tests to ${JSON.stringify(at.hit)}`,
  );
  return { x: at.x, y: at.y, lineNumber: pos.lineNumber, column: pos.column };
}

/** Dismiss any visible toasts + peek so a row observes only what IT produced. */
export async function clearTransients(page) {
  await page.keyboard.press('Escape').catch(() => {});
  await page.evaluate(() => {
    for (const b of document.querySelectorAll('.toast__close')) b.click();
  });
  await page.waitForFunction(
    () => !document.querySelector('.toast__msg, .monaco-editor .zone-widget'),
  );
}

/**
 * Run one navigation and wait for it to settle.
 *
 * @param {'f12'|'menu'} trigger  Both paths are covered across the matrix: F12 goes through the
 *   editor's own keybinding, `menu` through the app's ContextMenu → `runNavCommand`.
 * @param {string} [label] Context-menu row label (defaults to Go to Definition).
 */
export async function trigger(page, kind, label = 'Go to Definition') {
  const before = await observe(page);
  const seq = await readNavSeq(page);
  if (kind === 'f12') {
    await page.keyboard.press('F12');
  } else {
    const at = await page.evaluate(() => {
      const eds = window.monaco.editor.getEditors();
      const ed = eds[eds.length - 1];
      const pos = ed.getPosition();
      const vp = ed.getScrolledVisiblePosition(pos);
      const r = ed.getDomNode().getBoundingClientRect();
      window.__gotoPos = { lineNumber: pos.lineNumber, column: pos.column };
      return { x: r.left + vp.left + 2, y: r.top + vp.top + vp.height / 2 };
    });
    await page.mouse.click(at.x, at.y, { button: 'right' });
    await page.locator('.ctxmenu').first().waitFor({ timeout: 8000 });
    // A real right-click also moves the caret, and the synthesized coordinate lands a pixel
    // or two off inside proportional glyphs — which would silently change WHICH symbol the
    // row is asking about. Restore the position the row chose; the menu dispatch (the thing
    // under test) is untouched.
    await page.evaluate(() => {
      const eds = window.monaco.editor.getEditors();
      const ed = eds[eds.length - 1];
      if (ed && window.__gotoPos) ed.setPosition(window.__gotoPos);
    });
    const item = page
      .locator('.ctxmenu__item')
      .filter({ has: page.getByText(label, { exact: true }) });
    await item.first().click();
  }
  return { before, after: await awaitNav(page, seq) };
}

/** The app's navigation counter (`webview/nav-signal.ts`); read BEFORE the nav is triggered. */
export const readNavSeq = (page) =>
  page.evaluate(() => Number(document.documentElement.dataset.navSeq ?? 0));

const isTimeout = (error) => error?.name === 'TimeoutError';

/**
 * Wait for the navigation that began after `seqBefore` to finish, then for what it reported to
 * be on screen: the landed file at its line, the peek widget, or the toast / inline message.
 * Both waits are bounded; a timeout falls through to the observation, which then fails its row
 * with what was actually seen.
 */
export async function awaitNav(page, seqBefore) {
  await page
    .waitForFunction(
      (n) => {
        const d = document.documentElement.dataset;
        return Number(d.navSeq ?? 0) > n && d.navState !== 'running';
      },
      seqBefore,
      { timeout: NAV_SETTLE_MS },
    )
    .catch((error) => {
      if (!isTimeout(error)) throw error;
    });
  const done = await page.evaluate(() => {
    const d = document.documentElement.dataset;
    return { state: d.navState ?? '', target: d.navTarget ?? '' };
  });
  await installUriPathKey(page);
  await page
    .waitForFunction(
      ({ state, target }) => {
        if (target) {
          const eds = window.monaco?.editor.getEditors() ?? [];
          const outer = eds.filter((e) => !e.getDomNode()?.closest('.zone-widget'));
          const ed = outer[outer.length - 1];
          const at = ed?.getModel()?.uri.path ?? '';
          const [, path, line] = /^(.*):(\d+):\d+$/.exec(target) ?? [];
          return (
            window.__uriPathKey(at) === window.__uriPathKey(path) &&
            ed?.getPosition()?.lineNumber === Number(line)
          );
        }
        if (state === 'peeked') return !!document.querySelector('.monaco-editor .zone-widget');
        if (state === 'navigated' || state === 'cancelled' || state === '') return true;
        return !!document.querySelector('.toast__msg, .monaco-editor-overlaymessage');
      },
      done,
      { timeout: NAV_QUIESCE_MS },
    )
    .catch((error) => {
      if (!isTimeout(error)) throw error;
    });
  return observe(page);
}

/** Read the context menu's navigation rows without running one (row 41). */
export async function readNavMenu(page) {
  const at = await page.evaluate(() => {
    const eds = window.monaco?.editor.getEditors() ?? [];
    const ed = eds[eds.length - 1];
    if (ed) {
      const vp = ed.getScrolledVisiblePosition(ed.getPosition() ?? { lineNumber: 1, column: 1 });
      const r = ed.getDomNode().getBoundingClientRect();
      return { x: r.left + vp.left + 2, y: r.top + vp.top + vp.height / 2, editor: true };
    }
    const host = document.querySelector('.centerpane') ?? document.body;
    const r = host.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2, editor: false };
  });
  await page.mouse.click(at.x, at.y, { button: 'right' });
  const opened = await page
    .locator('.ctxmenu')
    .first()
    .waitFor({ timeout: 4000 })
    .then(() => true)
    .catch(() => false);
  if (!opened) return { opened: false, rows: [] };
  const rows = await page.evaluate(() =>
    Array.from(document.querySelectorAll('.ctxmenu__item')).map((el) => ({
      label: el.querySelector('span:not(.ctxmenu__icon):not(.ctxmenu__hint)')?.textContent ?? '',
      disabled: !!el.disabled,
    })),
  );
  await page.keyboard.press('Escape').catch(() => {});
  return { opened: true, rows };
}

// ──────────────────────────────────────────────────────────────────────────────
// Row bookkeeping / reporting
// ──────────────────────────────────────────────────────────────────────────────

export function createMatrix(name, log) {
  const rows = [];
  return {
    /**
     * Run one row. `fn` returns `{ pass, observed, note }` — or throws, which is recorded as a
     * failure with the message. Nothing here aborts the scenario.
     */
    async row(id, { flow, trigger: trig, current, target }, fn) {
      let entry;
      try {
        const r = await fn();
        entry = {
          id,
          flow,
          trigger: trig,
          current,
          target,
          status: r.inconclusive ? 'INCONCLUSIVE' : r.pass ? 'PASS' : 'FAIL',
          observed: r.observed ?? '',
        };
      } catch (e) {
        entry = {
          id,
          flow,
          trigger: trig,
          current,
          target,
          status: 'ERROR',
          observed: `harness: ${e?.message ?? e}`,
        };
      }
      rows.push(entry);
      log(`row ${id.padEnd(4)} ${entry.status.padEnd(12)} ${entry.observed}`);
      return entry;
    },
    rows,
    /** Print the table, then fail the scenario if any row failed. */
    finish() {
      const width = { id: 5, trig: 7, status: 12 };
      log('');
      log(`── ${name} — flow matrix ───────────────────────────────────────`);
      log(
        `${'ROW'.padEnd(width.id)}${'TRIG'.padEnd(width.trig)}${'RESULT'.padEnd(width.status)}SPEC(cur→tgt)  OBSERVED`,
      );
      for (const r of rows) {
        log(
          `${r.id.padEnd(width.id)}${r.trigger.padEnd(width.trig)}${r.status.padEnd(width.status)}${`${r.current}→${r.target}`.padEnd(15)}${r.observed}`,
        );
      }
      const bad = rows.filter((r) => r.status === 'FAIL' || r.status === 'ERROR');
      log(
        `── ${rows.length} rows · ${rows.filter((r) => r.status === 'PASS').length} pass · ${bad.length} fail/error · ${rows.filter((r) => r.status === 'INCONCLUSIVE').length} inconclusive`,
      );
      assert(bad.length === 0, `${bad.length} row(s) do not meet the spec's target behaviour`);
    },
  };
}

/** Did the navigation land in `pathSuffix` with `marker` on the cursor's line? */
export function landed(after, pathSuffix, marker) {
  return (
    uriPathKey(after.path ?? '').endsWith(uriPathKey(pathSuffix)) && after.lineText.includes(marker)
  );
}

/** One-line rendering of what a row saw, for the evidence table. */
export function describe(after) {
  const bits = [`at ${short(after.path)}:${after.line} «${clip(after.lineText, 44)}»`];
  if (after.peek) bits.push('peek');
  if (after.overlay) bits.push(`msg«${clip(after.overlay, 60)}»`);
  if (after.toasts.length) bits.push(`toast«${clip(after.toasts.join(' / '), 70)}»`);
  return bits.join(' ');
}

function short(p) {
  if (!p) return '(none)';
  const parts = p.split('/');
  return parts.slice(-3).join('/');
}

function clip(s, n) {
  return s.length > n ? `${s.slice(0, n)}…` : s;
}
