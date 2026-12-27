/**
 * html-viewer — an .html file renders as a page, and toggles back to source.
 *
 * The user-facing half of the html-preview work. `preview-transport.e2e.mjs` proves the
 * scheme carries bytes and enforces its origin boundary; this proves the VIEWER: that
 * opening an .html file from the Explorer lands you on the rendered page with its own CSS
 * and JS applied, that the source toggle round-trips, and that the states that are supposed
 * to protect you actually render.
 *
 * Page assertions go THROUGH THE MAIN PROCESS into the guest
 * (`webContents.getAllWebContents()` -> `executeJavaScript`). Asserting from the host DOM
 * would pass against a guest that rendered nothing — which is the exact failure this whole
 * run exists to catch.
 *
 * Windows-only, matching the suite.
 */

import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  assert,
  e2ePlatformSupported,
  evaluateMain,
  finishScenario,
  openSession,
  pollUntil,
  runScenario,
  showRightView,
} from '../../harness.mjs';
import { assertMenuGroups, REVEAL } from '../../menu-groups.mjs';

if (!e2ePlatformSupported()) {
  console.log('[html-viewer] SKIP — suite does not run on this platform (macOS)');
  await finishScenario(0);
}

const PAGE = `<!doctype html>
<html><head><meta charset="utf-8"><title>Agent Report</title>
<link rel="stylesheet" href="./assets/style.css"></head>
<body><h1 id="h">Quarterly agent report</h1>
<script src="./assets/app.js"></script>
<script>
window.__net = 'pending';
fetch('https://cdn.example.invalid/chart.js')
  .then(() => { window.__net = 'REACHED'; })
  .catch(() => { window.__net = 'blocked'; });
</script>
</body></html>
`;

/** Read the guest's own DOM through the main process. */
const inGuest = (app, expr) =>
  evaluateMain(
    app,
    async ({ webContents }, src) => {
      const guest = webContents.getAllWebContents().find((c) => c.getType() === 'webview');
      if (!guest) return { error: 'no guest webContents' };
      try {
        return await guest.executeJavaScript(src);
      } catch (e) {
        return { error: String(e) };
      }
    },
    expr,
  );

runScenario('html-viewer', async ({ app, page, log }) => {
  const root = mkdtempSync(join(tmpdir(), 'conduit-hv-'));
  mkdirSync(join(root, 'assets'));
  writeFileSync(join(root, 'assets', 'style.css'), '#h{color:rgb(9,8,7)}\n');
  writeFileSync(join(root, 'assets', 'app.js'), "document.body.dataset.ran='yes';\n");
  writeFileSync(join(root, 'report.html'), PAGE);
  writeFileSync(join(root, 'blank.html'), '   \n  \n');
  writeFileSync(join(root, 'notes.md'), '# not html\n');

  await openSession(page, { path: root.replace(/\\/g, '/') });
  await showRightView(page, 'files');
  await page.locator('.filerow__name').first().waitFor({ timeout: 20000 });
  const row = (name) => page.locator('.filerow', { hasText: name }).first();

  // ── An .html file opens RENDERED, not in the editor ──────────────────────
  await row('report.html').click();
  await page.locator('.htmlview__frame').first().waitFor({ state: 'attached', timeout: 20000 });
  const src = await page.getAttribute('.htmlview__frame', 'src');
  assert(
    src?.startsWith('conduit-preview://'),
    `guest src must be a conduit-preview URL, got ${src}`,
  );
  assert(!src.includes(root.replace(/\\/g, '/')), `URL must not leak the absolute path: ${src}`);
  log('opening an .html file mounts the preview guest, token-shaped src ✓');

  assert(
    (await page.locator('.docpanel.docpage').count()) > 0,
    'a rendered HTML tab takes the .docpage document treatment, as Markdown does',
  );
  log('.docpage document treatment applied (it was absent before this work) ✓');

  // The guest's own state is the readiness signal (its CSS/JS ran, the fetch settled). The
  // webview tag's executeJavaScript rejects before dom-ready, which just means "not yet".
  const guestReady = await pollUntil(
    () =>
      page.evaluate(async () => {
        const frame = document.querySelector('.htmlview__frame');
        try {
          return await frame.executeJavaScript(
            `!!document.querySelector('#h') && document.body.dataset.ran === 'yes' && window.__net !== 'pending'`,
          );
        } catch {
          return false;
        }
      }),
    20000,
  );
  assert(guestReady, 'the HTML guest never became ready (CSS/JS ran, fetch settled) within 20s');
  const probe = await inGuest(
    app,
    `({
       title: document.title,
       heading: document.querySelector('#h') ? document.querySelector('#h').textContent : null,
       color: document.querySelector('#h') ? getComputedStyle(document.querySelector('#h')).color : null,
       ran: document.body.dataset.ran || null,
       net: window.__net || null,
     })`,
  );
  log(`guest probe: ${JSON.stringify(probe)}`);
  assert(!probe.error, `guest must be reachable: ${probe.error}`);
  assert(probe.title === 'Agent Report', `page loaded, got title ${probe.title}`);
  assert(probe.heading === 'Quarterly agent report', `body rendered, got ${probe.heading}`);
  assert(probe.color === 'rgb(9, 8, 7)', `relative ./assets/style.css applied, got ${probe.color}`);
  assert(probe.ran === 'yes', `relative ./assets/app.js ran, got ${probe.ran}`);
  log('the page renders with its own CSS and JS — measured inside the guest ✓');

  // ── The network is blocked, and the user is told by whom ─────────────────
  assert(probe.net === 'blocked', `a remote resource load must be cancelled, got ${probe.net}`);
  await page.locator('.htmlview__bar').first().waitFor({ timeout: 10000 });
  const barText = await page.locator('.htmlview__bar-text').first().textContent();
  assert(
    /cdn\.example\.invalid/.test(barText ?? ''),
    `the allow bar must name the host it blocked, got "${barText}"`,
  );
  assert(
    (await page.locator('.htmlview__bar button', { hasText: 'Allow' }).count()) > 0,
    'the allow bar offers Allow',
  );
  log(`remote load blocked and surfaced: "${barText?.trim()}" ✓`);

  // ── The tab's menu offers the page's own entries, after the path ones ────
  const htmlTab = page.locator('.tabbar [role="tab"]', { hasText: 'report.html' });
  await htmlTab.dblclick(); // a preview tab's menu has an extra Keep Open
  await page
    .locator('.tabbar [role="tab"][aria-selected="true"]:not(.tab--preview)')
    .first()
    .waitFor();
  await htmlTab.click({ button: 'right' });
  await assertMenuGroups(page, 'HTML editor tab', [
    [
      'Close',
      'Close others',
      'Close to the right',
      'Close to the left',
      'Close all',
      'Reopen closed tab',
    ],
    ['Copy path', 'Copy name', REVEAL, 'View source', 'Open externally'],
    ['Split Right', 'Move to Other Group'],
  ]);
  await page.keyboard.press('Escape');
  await page.locator('.ctxmenu').first().waitFor({ state: 'detached' });
  log('the HTML tab menu adds View source and Open externally to the path group ✓');

  // ── Source toggle round-trips ────────────────────────────────────────────
  await page.locator('.viewer__toggle[title="View source"]').first().click();
  await page.locator('.docpanel .monaco-editor').first().waitFor({ timeout: 20000 });
  assert(
    (await page.locator('.htmlview__frame').count()) === 0,
    'the guest is gone in source view',
  );
  assert(
    (await page.locator('.viewer__toggle[title="View rendered"]').count()) > 0,
    'source view offers View rendered',
  );
  log('View source shows the HTML in Monaco ✓');

  await page.locator('.viewer__toggle[title="View rendered"]').first().click();
  await page.locator('.htmlview__frame').first().waitFor({ state: 'attached', timeout: 20000 });
  log('View rendered brings the page back ✓');

  // ── A non-HTML file is untouched by any of this ──────────────────────────
  await row('notes.md').click();
  await page.locator('.docpanel', { hasText: 'not html' }).first().waitFor({ timeout: 10000 });
  assert(
    (await page.locator('.htmlview__frame').count()) === 0,
    'a markdown file must not mount a preview guest',
  );
  log('a .md file still renders as Markdown, no preview guest ✓');

  // ── An empty .html says so rather than showing a blank pane ──────────────
  await row('blank.html').click();
  await page
    .locator('.docpanel', { hasText: 'This file is empty.' })
    .first()
    .waitFor({ timeout: 10000 });
  const emptyShown = await page.locator('.docpanel', { hasText: 'This file is empty.' }).count();
  assert(emptyShown > 0, 'an empty .html renders the empty-document state, not a blank pane');
  assert(
    (await page.locator('.htmlview__frame').count()) === 0,
    'an empty document never creates a guest',
  );
  log('empty document state renders, and no guest is created for it ✓');

  // ── The same project opened through a linked folder ──────────────────────
  const linked = join(mkdtempSync(join(tmpdir(), 'conduit-hv-link-')), 'linked-project');
  symlinkSync(root, linked, 'junction');
  await openSession(page, { path: linked });
  await showRightView(page, 'files');
  await row('report.html').click();
  const linkedReady = await pollUntil(async () => {
    const guest = await inGuest(
      app,
      `({ ran: document.body.dataset.ran, color: getComputedStyle(document.querySelector('#h')).color })`,
    );
    return guest.ran === 'yes' && guest.color === 'rgb(9, 8, 7)';
  }, 20000);
  assert(linkedReady, 'a page in a project opened through a linked folder never rendered');
  log('a project opened through a linked folder renders its page, CSS and JS ✓');

  log('PASS — renders with its own assets, blocks the network and says so, toggles to source');
});
