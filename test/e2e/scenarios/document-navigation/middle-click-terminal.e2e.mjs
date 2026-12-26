/**
 * Middle-click on terminal links (docs/specs/archive/2026-09-22-middle-click-new-tab.md §3 "Terminal
 * path", §9 S13; AC-4, AC-7b). xterm calls a link's `activate` on mouseup with the real event, so
 * the scenario drives the pane's own link provider (`window.__termLinkProviders`) and hands
 * `activate` a `MouseEvent` carrying the button — clicking xterm's canvas in the hidden harness is
 * unreliable (see terminal-pane.tsx where the provider is exposed).
 *
 *   - FILE link `src/b.ts:12:3`, button 1 → b.ts is a pinned tab that is NOT active; the active
 *     tab, focus, selection and scroll are unchanged; the status region announces it.
 *   - URL link, button 1 → exactly one shell.openExternal with that URL, no tab (AC-7b).
 *   - Activating the b.ts tab lands the cursor on line 12 (AC-4: the staged reveal).
 *   - Left-click regression guard: button 0 on `src/c.ts:7` still opens c.ts ACTIVE.
 *
 * exit 0 pass/SKIP · 1 assertion failed · 2 infra error
 */
import { openViaTree } from '../../goto-matrix.mjs';
import {
  assert,
  clearSpyCalls,
  closeApp,
  evaluateMain,
  getSpyCalls,
  openSession,
  pollUntil,
  runScenario,
  spyMain,
} from '../../harness.mjs';
import {
  sameSnapshot,
  snapshotUnchanged,
  tabInfo,
  waitStatus,
  waitTab,
  writeFixtureRepo,
} from '../../helpers/middle-click-fixture.mjs';
import { waitActive, waitCursor } from '../../helpers/nav-history-fixture.mjs';

const PATH_LINE = 'src/b.ts:12:3';
const LINK_URL = 'https://127.0.0.1:9/x';
const LEFT_LINE = 'src/c.ts:7';

const lines = (stem, n) =>
  `${Array.from({ length: n }, (_, i) => `export const ${stem}${i + 1} = ${i + 1};`).join('\n')}\n`;

/**
 * Finds the buffer row that reads exactly `lineText` (the echo's OUTPUT row, not the prompt row
 * that also contains it), asks the provider for that row's links and activates the one whose
 * text contains `linkText` with a `mouseup` of `button`. The first provideLinks for a path can
 * race the host's resolvePathToken reply and come back empty, so the link is awaited as a
 * condition (re-asked until it exists) before a single activation.
 */
async function activateLink(page, sid, lineText, linkText, button) {
  await page.evaluate(() => {
    window.__findLink = ({ s, want, needle }) =>
      new Promise((resolve) => {
        const buf = window.__terms?.[s]?.buffer.active;
        if (!buf) return resolve({ error: 'no terminal' });
        let row = -1;
        for (let y = buf.length - 1; y >= 0; y--) {
          if (buf.getLine(y)?.translateToString(true).trim() === want) {
            row = y;
            break;
          }
        }
        if (row < 0) return resolve({ error: `"${want}" not in buffer` });
        const provider = window.__termLinkProviders?.[s];
        if (!provider) return resolve({ error: 'no link provider' });
        provider.provideLinks(row + 1, (links) => {
          const link = (links || []).find((l) => l.text.includes(needle));
          resolve(link ? { link } : { error: 'no link', texts: (links || []).map((l) => l.text) });
        });
      });
  });
  const q = { s: sid, want: lineText, needle: linkText };
  // A miss falls through: the activation below returns the provider's own error for the caller.
  await pollUntil(
    () => page.evaluate(async (query) => !!(await window.__findLink(query)).link, q),
    20000,
  );
  return page.evaluate(
    async ({ query, btn }) => {
      const r = await window.__findLink(query);
      if (!r.link) return r;
      r.link.activate(new MouseEvent('mouseup', { button: btn }), r.link.text);
      return { ok: true, text: r.link.text };
    },
    { query: q, btn: button },
  );
}

runScenario('middle-click-terminal', async ({ app, page, log }) => {
  const root = writeFixtureRepo({
    files: {
      'a.ts': lines('a', 20),
      'src/b.ts': lines('b', 40),
      'src/c.ts': lines('c', 20),
    },
  });
  log('fixture', root);

  await page.evaluate(() => {
    window.__terms = {};
    window.__termLinkProviders = {};
  });
  const sid = await openSession(page, { path: root });

  // Echo while the terminal is still the visible center view, so the PTY is certainly attached.
  await page.evaluate(
    ({ s, cmds }) => {
      for (const c of cmds) window.agentDeck.post({ type: 'term:input', sessionId: s, data: c });
    },
    { s: sid, cmds: [`echo ${PATH_LINE}\r`, `echo ${LINK_URL}\r`, `echo ${LEFT_LINE}\r`] },
  );
  await page.waitForFunction(
    ({ s, want }) => {
      const buf = window.__terms?.[s]?.buffer.active;
      if (!buf) return false;
      const rows = [];
      for (let y = 0; y < buf.length; y++)
        rows.push(buf.getLine(y)?.translateToString(true).trim());
      return want.every((w) => rows.includes(w));
    },
    { s: sid, want: [PATH_LINE, LINK_URL, LEFT_LINE] },
    { timeout: 20000 },
  );
  log('echoed link lines ✓');

  await openViaTree(page, root, ['a.ts']);
  assert(await waitActive(page, 'a.ts', 15000), 'a.ts should open as the active tab');
  // The tree double-click's late focus/scroll must land before the snapshot is taken: the editor
  // for a.ts is mounted and the tree has selected its row.
  await page.waitForFunction(
    () =>
      (window.monaco?.editor.getEditors() ?? []).some(
        (e) => e.getDomNode()?.isConnected && e.getModel()?.uri.path.endsWith('/a.ts'),
      ) && !!document.querySelector('.filerow--selected[data-path$="a.ts"]'),
    null,
    { timeout: 10000 },
  );
  const tabsBefore = await tabInfo(page);
  const before = await snapshotUnchanged(page);
  log('before', JSON.stringify(before));

  const bg = await activateLink(page, sid, PATH_LINE, 'b.ts', 1);
  log('middle path activate', JSON.stringify(bg));
  assert(bg.ok === true, `path link should activate, got ${JSON.stringify(bg)}`);
  // Polls the host spy until `n` openExternal calls exist or `ms` pass; returns the count.
  const openExternalCount = (n, ms) =>
    evaluateMain(
      app,
      (_, { n, ms }) =>
        new Promise((resolve) => {
          const t0 = Date.now();
          const tick = () => {
            const count = (global.__spyCalls || []).filter((c) => c.api === 'openExternal').length;
            if (count >= n || Date.now() - t0 >= ms) return resolve(count);
            setTimeout(tick, 25);
          };
          tick();
        }),
      { n, ms },
    );
  if (process.platform === 'win32') {
    const b = await waitTab(page, 'b.ts').catch(() => null);
    assert(b, 'middle-click on the file link should create a b.ts tab');
    assert(!b.active, 'b.ts must open in the BACKGROUND (not active)');
    assert(!b.preview, 'b.ts must be a pinned tab, not a preview');
    const bgDiff = sameSnapshot(before, await snapshotUnchanged(page));
    assert(bgDiff === null, `background open must leave the view unchanged: ${bgDiff}`);
    const announced = await waitStatus(page, 'Opened b.ts in a background tab')
      .then(() => true)
      .catch(() => false);
    assert(announced, 'status region should announce "Opened b.ts in a background tab"');
    log('file link → background tab ✓');
  } else {
    // Linux: middle is primary-selection paste, so xterm's link activation ignores it (see
    // webview/middle-click.ts). The bounded wait only has to outlast the tab that would have landed.
    const opened = await waitTab(page, 'b.ts', 3000).then(
      () => true,
      () => false,
    );
    assert(!opened, 'middle-click on a file link must open no tab on Linux (paste, not open)');
    log('file link on Linux → no tab (middle is paste) ✓');
  }

  await spyMain(app, [{ api: 'openExternal' }]);
  await clearSpyCalls(app);
  const tabCount = (await tabInfo(page)).length;
  if (process.platform === 'win32') {
    assert(tabCount === tabsBefore.length + 1, `expected one new tab, got ${tabCount}`);
  } else {
    assert(
      tabCount === tabsBefore.length,
      `middle-click on Linux must open no tab, got ${tabCount}`,
    );
  }
  const ext = await activateLink(page, sid, LINK_URL, LINK_URL, 1);
  log('middle url activate', JSON.stringify(ext));
  assert(ext.ok === true, `URL link should activate, got ${JSON.stringify(ext)}`);
  if (process.platform === 'win32') {
    assert(
      (await openExternalCount(1, 5000)) >= 1,
      'the URL middle-click never reached openExternal',
    );
    // A second, duplicate open would land shortly after the first: observe a bounded window for it.
    await openExternalCount(2, 500);
    const calls = (await getSpyCalls(app)).filter((c) => c.api === 'openExternal');
    log('openExternal calls', JSON.stringify(calls.map((c) => c.args)));
    assert(calls.length === 1, `URL middle-click → exactly one openExternal, got ${calls.length}`);
    assert(
      calls[0].args[0] === LINK_URL,
      `openExternal should get ${LINK_URL}, got ${calls[0].args[0]}`,
    );
    const afterUrl = await tabInfo(page);
    assert(
      afterUrl.length === tabCount,
      `URL middle-click must not open a tab (${tabCount} → ${afterUrl.length})`,
    );
    log('URL link → one external open, no tab ✓');
  } else {
    await openExternalCount(1, 3000);
    const calls = (await getSpyCalls(app)).filter((c) => c.api === 'openExternal');
    assert(
      calls.length === 0,
      `URL middle-click on Linux must not open externally, got ${calls.length}`,
    );
    log('URL link on Linux → no external open (middle is paste) ✓');
  }

  // Only Windows opens b.ts from the middle-click; on Linux the middle-click is a paste, so no
  // such tab exists to click.
  if (process.platform === 'win32') {
    await page
      .locator('.tabbar [role="tab"]', { has: page.locator('span', { hasText: /^b\.ts$/ }) })
      .first()
      .click();
    assert(await waitActive(page, 'b.ts'), 'clicking the b.ts tab should activate it');
    assert(await waitCursor(page, 12), 'activated b.ts should land on line 12 (the link :line)');
    log('activated background tab lands on :12 ✓');
  }

  const left = await activateLink(page, sid, LEFT_LINE, 'c.ts', 0);
  log('left path activate', JSON.stringify(left));
  assert(left.ok === true, `left path link should activate, got ${JSON.stringify(left)}`);
  assert(await waitActive(page, 'c.ts'), 'left-click on a file link must still open it ACTIVE');
  log('left-click still opens in the foreground ✓');

  await closeApp(app, page);
});
