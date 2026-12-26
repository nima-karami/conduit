/**
 * Go navigation through a host-owned gopls, end to end against the real binary
 * (docs/specs/archive/2026-09-22-language-server-go.md §7.2).
 *
 * Host level: definition over the bridge, and no gopls (or descendant) outlives the app — after a
 * normal quit AND after only the Electron main process is force-killed. The force-kill case is
 * the one that decides whether a Windows Job object is needed (spec §2.4); it is not a flake to
 * retry past.
 *
 * Editor level, through the app's own gestures: F12, a real Ctrl+click, Shift+F12, an agent
 * rewriting an unopened file, the palette restart, and a machine with no gopls at all.
 *
 * Needs gopls installed: `go install golang.org/x/tools/gopls@latest`.
 * Run: node test/e2e/run-smoke.mjs go-lsp   (needs `npm run build` first)
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import {
  clearTransients,
  observe,
  openDoc,
  placeCursor,
  pointOn,
  trigger,
} from '../../goto-matrix.mjs';
import {
  assert,
  closeApp,
  evaluateMain,
  installUriPathKey,
  launchApp,
  openSession,
  runScenario,
} from '../../harness.mjs';
import { enginePid } from '../../helpers/engine-process.mjs';
import {
  probeServer,
  recordTree,
  survivorsAfter,
  waitServerIdle,
} from '../../helpers/lsp-fixture.mjs';

const READY_CEILING_MS = 120_000;
const INSTALL_CODE = 'go install golang.org/x/tools/gopls@latest';
/** The `.toast__msg` text: the message, then the command's `.toast__code` element. */
const INSTALL_TOAST = `Go navigation needs gopls — install with ${INSTALL_CODE}`;

function writeGoFixture(dir) {
  mkdirSync(join(dir, 'pkg', 'util'), { recursive: true });
  writeFileSync(join(dir, 'go.mod'), 'module example.com/fix\n\ngo 1.22\n');
  writeFileSync(
    join(dir, 'main.go'),
    'package main\n\nimport "example.com/fix/pkg/util"\n\nfunc main() {\n\thelper()\n\t_ = util.Greet()\n}\n',
  );
  writeFileSync(join(dir, 'helper.go'), 'package main\n\nfunc helper() {}\n');
  writeFileSync(
    join(dir, 'pkg', 'util', 'util.go'),
    'package util\n\n// Greet says hi.\nfunc Greet() string { return "hi" }\n',
  );
}

/** The host's own lookup is richer (spec §3.4); this only has to tell "installed" from "not". */
function goplsInstalled() {
  if (process.platform !== 'win32') {
    return (
      probeServer('gopls', ['version']).ok || existsSync(join(homedir(), 'go', 'bin', 'gopls'))
    );
  }
  if (spawnSync('where', ['gopls'], { stdio: 'ignore' }).status === 0) return true;
  return existsSync(join(homedir(), 'go', 'bin', 'gopls.exe'));
}

const lsp = (page, msg) => page.evaluate((m) => window.agentDeck.lsp(m), msg);

async function waitLsp(page, request, match, ms) {
  await page.evaluate(() => {
    window.__goLspPoll = { pending: false, value: null, error: null };
  });
  const handle = await page.waitForFunction(
    ({ request, match }) => {
      const state = window.__goLspPoll;
      if (state.error) throw new Error(state.error);
      const value =
        match === 'prompt'
          ? state.value?.prompt
          : state.value?.servers?.find((s) =>
              match === 'readyOrBad'
                ? ['ready', 'absent', 'crashed'].includes(s.state)
                : s.state === match,
            );
      if (value) return value;
      if (!state.pending) {
        state.pending = true;
        window.agentDeck.lsp(request).then(
          (value) => {
            state.value = value;
            state.pending = false;
          },
          (error) => {
            state.error = String(error);
          },
        );
      }
      return false;
    },
    { request, match },
    { timeout: ms },
  );
  return handle.jsonValue();
}

async function waitReady(page, log) {
  const t0 = Date.now();
  const ready = await waitLsp(page, { type: 'lsp:statusSnapshot' }, 'readyOrBad', READY_CEILING_MS);
  assert(ready.state === 'ready', `gopls server went ${ready.state}`);
  assert(ready, `gopls never reached ready within ${READY_CEILING_MS / 1000}s`);
  log(`gopls ready in ${((Date.now() - t0) / 1000).toFixed(1)}s (pid ${ready.pid})`);
  return ready;
}

async function waitState(page, state, log) {
  const hit = await waitLsp(page, { type: 'lsp:statusSnapshot' }, state, 30_000);
  assert(hit, `server never reached ${state}`);
  log(`server ${state} (pid ${hit.pid})`);
  return hit;
}

/** Trust the fixture folder through the host's own prompt flow — the path the prompt's Trust
 *  button takes: the host raises the prompt, the answer names only its id. */
async function trustViaHost(page, path, log) {
  const asked = await lsp(page, { type: 'lsp:trustRequest', path, languageId: 'go' });
  assert(asked.ok, `trust request refused for ${path}`);
  const state = { prompt: await waitLsp(page, { type: 'lsp:trustState' }, 'prompt', 10_000) };
  assert(state.prompt, 'the host raised no trust prompt');
  const answered = await lsp(page, {
    type: 'lsp:trustAnswer',
    promptId: state.prompt.id,
    choice: 'trust',
  });
  assert(answered.ok, 'the host refused the trust answer');
  log(`trusted ${state.prompt.folder} through the host prompt`);
}

/** A raw open with no tab is a doc nobody is looking at, which launches nothing (spec
 *  2026-10-08-language-coverage §2.6) — the request that follows is what wakes the server. */
async function openGoDoc(page, path) {
  const opened = await lsp(page, {
    type: 'lsp:open',
    path,
    languageId: 'go',
    version: 1,
    text: readFileSync(path, 'utf8'),
  });
  await wakeGoDoc(page, path);
  return opened;
}

/** A navigation op on purpose: it keeps the launch wanted for the 90 s nav budget, where a
 *  documentSymbol gives up after 3 s — a cold `go env` resolve on a runner can take longer, and
 *  a launch nobody wants any more is dropped before it spawns. */
function wakeGoDoc(page, path) {
  return lsp(page, {
    type: 'lsp:request',
    requestId: `wake-${Date.now()}`,
    path,
    version: 1,
    op: 'definition',
    line: 0,
    character: 0,
  });
}

const endsWith = (p, suffix) => (p ?? '').toLowerCase().endsWith(suffix.toLowerCase());

async function waitFor(page, want, ms) {
  try {
    const hit = await page.waitForFunction(
      (expected) => {
        const eds = window.monaco?.editor.getEditors() ?? [];
        const outer = eds.filter((e) => e.getDomNode() && !e.getDomNode().closest('.zone-widget'));
        const ed = outer[outer.length - 1] ?? eds[eds.length - 1] ?? null;
        const model = ed?.getModel() ?? null;
        const pos = ed?.getPosition() ?? null;
        const value = {
          path: model ? model.uri.path.replace(/^\/+/, '') : null,
          line: pos?.lineNumber ?? null,
          column: pos?.column ?? null,
          lineText: model && pos ? model.getLineContent(pos.lineNumber).trim() : '',
          editors: eds.length,
          peek: !!document.querySelector('.monaco-editor .zone-widget'),
          toasts: Array.from(document.querySelectorAll('.toast__msg'), (e) =>
            (e.textContent ?? '').trim(),
          ),
          toastCodes: Array.from(
            document.querySelectorAll('.toast__msg .toast__code'),
            (e) => e.textContent ?? '',
          ),
        };
        return (expected.peek && value.peek) ||
          (expected.pathSuffix &&
            value.path?.toLowerCase().endsWith(expected.pathSuffix.toLowerCase())) ||
          (expected.toast && value.toasts.includes(expected.toast))
          ? value
          : null;
      },
      want,
      { polling: 'raf', timeout: ms },
    );
    return await hit.jsonValue();
  } catch (error) {
    if (error.name !== 'TimeoutError') throw error;
    return observe(page);
  }
}

/** Set the buffer of the editor showing `absPath`; returns the previous text. */
async function setBuffer(page, absPath, edit) {
  await installUriPathKey(page);
  return page.evaluate(
    ({ path, e }) => {
      const ed = window.monaco.editor
        .getEditors()
        .find((x) => window.__uriPathKey(x.getModel()?.uri.path) === window.__uriPathKey(path));
      const model = ed.getModel();
      const before = model.getValue();
      model.setValue(e.whole ?? before.replace(e.from, e.to));
      return before;
    },
    { path: absPath.replace(/\\/g, '/'), e: edit },
  );
}

async function editorScenarios(app, page, sid, dir, log) {
  const main = join(dir, 'main.go');
  const helper = join(dir, 'helper.go');
  await page.evaluate(() => {
    window.__lspStates = [];
    window.agentDeck.subscribe((m) => {
      if (m.type === 'lsp:status')
        window.__lspStates.push({ state: m.status.state, pid: m.status.pid });
    });
  });
  await openDoc(app, page, sid, main);
  await waitReady(page, log);

  // ── definition across files in one package (F12) ──
  await placeCursor(page, main, 'helper');
  const f12 = (await trigger(page, 'f12')).after;
  log(
    `F12 helper → ${f12.path}:${f12.line} "${f12.lineText}" toasts=${JSON.stringify(f12.toasts)}`,
  );
  assert(endsWith(f12.path, 'helper.go'), `F12 landed in ${f12.path}`);
  assert(f12.lineText.includes('func helper'), `caret line is "${f12.lineText}"`);

  // ── definition across packages (real Ctrl+click; also proves finding #9) ──
  await openDoc(app, page, sid, main);
  const at = await pointOn(page, main, 'Greet');
  await page.keyboard.down('Control');
  await page.mouse.click(at.x, at.y);
  await page.keyboard.up('Control');
  const click = await waitFor(page, { pathSuffix: 'util.go' }, 10_000);
  log(`Ctrl+click Greet → ${click.path}:${click.line} "${click.lineText}"`);
  assert(endsWith(click.path, 'util.go'), `Ctrl+click landed in ${click.path}`);
  assert(click.lineText.includes('func Greet'), `caret line is "${click.lineText}"`);

  // ── references (Shift+F12) ──
  await openDoc(app, page, sid, helper);
  await placeCursor(page, helper, 'helper');
  await clearTransients(page);
  await page.keyboard.press('Shift+F12');
  const peek = await waitFor(page, { peek: true }, 10_000);
  await page.waitForFunction(
    () => {
      const files = [...document.querySelectorAll('.zone-widget .reference-file')].map(
        (e) => e.textContent ?? '',
      );
      return files.some((f) => f.includes('helper.go')) && files.some((f) => f.includes('main.go'));
    },
    null,
    { timeout: 10_000 },
  );
  const refs = await page.evaluate(() => ({
    files: Array.from(document.querySelectorAll('.zone-widget .reference-file')).map((e) =>
      (e.textContent ?? '').trim(),
    ),
    rows: document.querySelectorAll('.zone-widget .monaco-list-row').length,
    title: document.querySelector('.zone-widget .peekview-title')?.textContent?.trim() ?? '',
  }));
  log(`Shift+F12 helper → peek=${peek.peek} ${JSON.stringify(refs)}`);
  assert(peek.peek, 'references did not open the peek widget');
  assert(
    refs.files.length === 2 &&
      refs.files.some((f) => f.includes('helper.go')) &&
      refs.files.some((f) => f.includes('main.go')),
    `references peek should list helper.go and main.go, got ${JSON.stringify(refs.files)}`,
  );
  await clearTransients(page);

  // ── hover (real mouse) ──
  await openDoc(app, page, sid, main);
  const hp = await pointOn(page, main, 'Greet');
  await page.mouse.move(hp.x - 60, hp.y + 60);
  await page.mouse.move(hp.x, hp.y, { steps: 4 });
  const hoverText = await page
    .waitForFunction(
      () =>
        [...document.querySelectorAll('.monaco-hover')]
          .map((e) => e.textContent ?? '')
          .find((t) => t.includes('Greet says hi.')) ?? null,
      null,
      { timeout: 10_000 },
    )
    .then((h) => h.jsonValue())
    .catch(() => null);
  log(`hover Greet → ${JSON.stringify(hoverText)}`);
  assert(
    hoverText?.includes('Greet() string') && hoverText.includes('Greet says hi.'),
    `hover did not show gopls's signature and doc: ${JSON.stringify(hoverText)}`,
  );
  await page.mouse.move(5, 5);

  // ── E10: breadcrumbs end with the enclosing function ──
  await placeCursor(page, main, 'helper()');
  const crumbs = await page
    .waitForFunction(
      () => {
        const segs = [...document.querySelectorAll('.breadcrumb-bar__seg--symbol')].map(
          (b) => b.lastChild?.textContent ?? '',
        );
        return segs.at(-1) === 'main' ? segs : null;
      },
      null,
      { timeout: 10_000 },
    )
    .then((h) => h.jsonValue())
    .catch(() => null);
  log(`breadcrumb symbols → ${JSON.stringify(crumbs)}`);
  assert(crumbs, 'the breadcrumb bar never ended with the symbol "main"');

  // ── E11: an agent edits a file no tab has open ──
  await page.evaluate(() => {
    for (const b of document.querySelectorAll('.tabbar [role="tab"]')) {
      if (/helper\.go|util\.go/.test(b.textContent ?? '')) b.querySelector('.tab__close')?.click();
    }
  });
  await page.waitForFunction(
    () =>
      ![...document.querySelectorAll('.tabbar [role="tab"]')].some((b) =>
        /helper\.go|util\.go/.test(b.textContent ?? ''),
      ),
    null,
    { timeout: 10_000 },
  );
  writeFileSync(helper, 'package main\n\nfunc helper2() {}\n');
  await openDoc(app, page, sid, main);
  const original = await setBuffer(page, main, { from: 'helper()', to: 'helper2()' });
  const t0 = Date.now();
  let landed = null;
  while (!landed && Date.now() - t0 < 5_000) {
    await openDoc(app, page, sid, main);
    await clearTransients(page);
    await placeCursor(page, main, 'helper2');
    const r = (await trigger(page, 'f12')).after;
    if (endsWith(r.path, 'helper.go') && r.lineText.includes('func helper2')) landed = r;
  }
  log(`E11 helper2 → ${landed ? `${landed.path} "${landed.lineText}"` : 'never landed'}`);
  assert(landed, 'F12 on helper2 never reached the rewritten, unopened helper.go within 5 s');
  await openDoc(app, page, sid, main);
  await setBuffer(page, main, { whole: original });
  writeFileSync(helper, 'package main\n\nfunc helper() {}\n');

  // ── #7: palette restart ──
  const { pid: oldPid } = await waitReady(page, log);
  await page.evaluate(() => {
    window.__lspStates.length = 0;
  });
  await page.keyboard.press('Control+Shift+P');
  await page.locator('.palette__input').waitFor({ state: 'visible', timeout: 5000 });
  await page.locator('.palette__input').fill('>Restart Go language server');
  const row = page.locator('.palette__title', { hasText: /^Restart Go language server$/ });
  await row.first().waitFor({ state: 'visible', timeout: 5000 });
  await row.first().click();
  // The old gopls went: it reports 'stopped', or, when an editor request lands mid-stop, a new one
  // is ready first and the stop never reports (packages/node-support/workbench/lsp-manager.ts stopRecord).
  await page.waitForFunction(
    (old) =>
      window.__lspStates.some(
        (s) => s.state === 'stopped' || (s.state === 'ready' && s.pid !== null && s.pid !== old),
      ),
    oldPid,
    { timeout: 10_000 },
  );
  log(`palette restart → states ${JSON.stringify(await page.evaluate(() => window.__lspStates))}`);
  await openDoc(app, page, sid, main);
  await clearTransients(page);
  await placeCursor(page, main, 'helper');
  // ONE F12, given the nav budget: a retry would hide a first navigation lost to the restart.
  await page.keyboard.press('F12');
  const after = await waitFor(page, { pathSuffix: 'helper.go' }, 90_000);
  log(
    `F12 after restart → ${after.path} "${after.lineText}" toasts=${JSON.stringify(after.toasts)}`,
  );
  assert(endsWith(after.path, 'helper.go'), `F12 after a palette restart landed in ${after.path}`);
}

/** E5: no gopls anywhere the host looks. `go` itself stays findable in Program Files; its
 *  GOPATH and the home dir point at an empty directory (plan "Missing-gopls e2e mechanism"). */
async function missingScenario(dir, log) {
  const empty = mkdtempSync(join(tmpdir(), 'conduit-nogopls-'));
  const sys = process.env.SystemRoot ?? 'C:\\Windows';
  const path = `${sys}\\System32;${sys}`;
  const env = {
    PATH: path,
    Path: path,
    GOPATH: empty,
    GOBIN: '',
    USERPROFILE: empty,
    HOME: empty,
  };
  const third = await launchApp({ env });
  try {
    const { app, page } = third;
    const sid = await openSession(page, { path: dir });
    const main = join(dir, 'main.go');
    await openDoc(app, page, sid, main);
    await waitLsp(page, { type: 'lsp:statusSnapshot' }, 'absent', 20_000);
    const snap = await lsp(page, { type: 'lsp:statusSnapshot' });
    log(`missing gopls → servers ${JSON.stringify(snap.servers)}`);
    assert(
      snap.servers.some((x) => x.state === 'absent'),
      'the host found a gopls it should not have',
    );
    // Twice inside one toast lifetime (5 s): the second F12 must not stack another toast.
    await placeCursor(page, main, 'helper');
    await page.keyboard.press('F12');
    await waitFor(page, { toast: INSTALL_TOAST }, 8_000);
    await page.keyboard.press('F12');
    try {
      await page.waitForFunction(
        (expected) =>
          [...document.querySelectorAll('.toast__msg')].filter(
            (e) => e.textContent?.trim() === expected,
          ).length > 1,
        INSTALL_TOAST,
        { polling: 'raf', timeout: 1_000 },
      );
    } catch (error) {
      if (error.name !== 'TimeoutError') throw error;
    }
    const r = await observe(page);
    const errors = await page.evaluate(() =>
      Array.from(document.querySelectorAll('.toast--error .toast__msg, .toast.error')).map(
        (e) => e.textContent,
      ),
    );
    log(`missing gopls → toasts ${JSON.stringify(r.toasts)} errors ${JSON.stringify(errors)}`);
    assert(
      r.toasts.filter((t) => t === INSTALL_TOAST).length === 1,
      `expected exactly one install toast, got ${JSON.stringify(r.toasts)}`,
    );
    assert(r.toasts.length === 1, `unexpected extra toasts: ${JSON.stringify(r.toasts)}`);
    assert(
      r.toastCodes.length === 1 && r.toastCodes[0] === INSTALL_CODE,
      `expected the command as code, got ${JSON.stringify(r.toastCodes)}`,
    );
    assert(!r.toasts[0].includes('`'), `literal backticks in ${JSON.stringify(r.toasts[0])}`);
    await placeCursor(page, main, 'package');
    await page.keyboard.type('x');
    const edited = await page.evaluate(() =>
      window.monaco.editor
        .getEditors()
        .some((e) => e.getModel()?.getValue().startsWith('pxackage')),
    );
    assert(edited, 'main.go was not editable with gopls missing');
    await page.keyboard.press('Control+Z');
    log('gopls missing: one install toast, no error, still editable ✓');
  } finally {
    await third.cleanup();
  }
}

runScenario('go-lsp', async ({ app, page, userDataDir, log }) => {
  assert(goplsInstalled(), 'go-lsp e2e needs gopls: go install golang.org/x/tools/gopls@latest');
  const dir = mkdtempSync(join(tmpdir(), 'conduit-go-'));
  writeGoFixture(dir);
  const main = join(dir, 'main.go');
  const sid = await openSession(page, { path: dir });

  // ── Workspace Trust T1: an untrusted folder is Restricted — no gopls process at all ──
  const engine = await enginePid(userDataDir);
  const opened = await openGoDoc(page, main);
  log(`lsp:open → ${JSON.stringify(opened)}`);
  assert(
    opened.serverKey?.startsWith('go:'),
    `main.go got no server key: ${JSON.stringify(opened)}`,
  );
  const restricted = await waitState(page, 'restricted', log);
  assert(restricted.pid === null, `a Restricted server has a pid: ${JSON.stringify(restricted)}`);
  assert(
    !recordTree(engine).some((p) => /gopls/i.test(p.name)),
    'gopls was spawned for an untrusted folder',
  );
  const refused = await lsp(page, {
    type: 'lsp:request',
    requestId: 'def-restricted',
    path: main,
    version: 1,
    op: 'definition',
    line: 5,
    character: 2,
  });
  assert(
    refused.kind === 'unavailable' && refused.reason === 'restricted',
    `untrusted definition reply: ${JSON.stringify(refused)}`,
  );
  const promptBox = page.locator('.trust-prompt');
  await promptBox.waitFor({ state: 'visible', timeout: 10_000 });
  const promptText = (await promptBox.textContent()) ?? '';
  log(`trust prompt → ${promptText}`);
  assert(
    promptText.includes('Do you trust the authors of the files in this folder?') &&
      promptText.includes('gopls, go list'),
    `prompt copy: ${promptText}`,
  );
  log('untrusted folder: Restricted, no gopls process, prompt shown ✓');

  // ── T2: Trust from the prompt starts gopls (and F12 lands, in editorScenarios below) ──
  await promptBox.getByRole('button', { name: 'Trust', exact: true }).click();
  await promptBox.waitFor({ state: 'detached', timeout: 10_000 });
  // Trust only launches for a shown doc; main.go is a raw, tab-less open here.
  await wakeGoDoc(page, main);
  const server = await waitReady(page, log);
  await waitServerIdle(page, 'go', log, READY_CEILING_MS);
  const def = await lsp(page, {
    type: 'lsp:request',
    requestId: 'def-1',
    path: main,
    version: 1,
    op: 'definition',
    line: 5,
    character: 2,
  });
  log(`definition → ${JSON.stringify(def).slice(0, 300)}`);
  assert(def.kind === 'locations', `definition reply was ${def.kind}`);
  assert(def.locations[0]?.path.endsWith('helper.go'), `landed in ${def.locations[0]?.path}`);
  assert(
    def.locations[0]?.range.start.line === 2,
    `wrong line ${def.locations[0]?.range.start.line}`,
  );
  assert(
    def.targets.some((t) => t.path.endsWith('helper.go')),
    'helper.go text not in targets',
  );
  await lsp(page, { type: 'lsp:close', path: main });
  log(`server ${server.serverKey} answered over the bridge ✓`);

  await editorScenarios(app, page, sid, dir, log);

  // ── T3: revoking trust (palette) stops that root's gopls ──
  const running = await waitReady(page, log);
  const revokedTree = recordTree(running.pid);
  await page.keyboard.press('Control+Shift+P');
  await page.locator('.palette__input').waitFor({ state: 'visible', timeout: 5000 });
  await page.locator('.palette__input').fill('>Workspace Trust: Remove');
  const removeRow = page.locator('.palette__title', {
    hasText: new RegExp(`Workspace Trust: Remove .*${basename(dir)}$`),
  });
  await removeRow.first().waitFor({ state: 'visible', timeout: 5000 });
  await removeRow.first().click();
  const revokedLeft = await survivorsAfter(revokedTree, 10_000);
  assert(revokedLeft.length === 0, `gopls alive after revoke: ${JSON.stringify(revokedLeft)}`);
  await waitState(page, 'restricted', log);
  log('revoked: gopls tree gone, folder Restricted again ✓');
  await trustViaHost(page, main, log);
  await wakeGoDoc(page, main);

  // ── E7: no orphans after a normal quit ──
  const live = await waitReady(page, log);
  const profile = await evaluateMain(app, ({ app: electronApp }) =>
    electronApp.getPath('userData'),
  );
  const quitTree = recordTree(live.pid);
  log(`recorded gopls tree before quit: ${quitTree.map((p) => `${p.name}:${p.pid}`).join(', ')}`);
  assert(/gopls/i.test(quitTree[0].name), `snapshot pid ${live.pid} is not gopls`);
  await closeApp(app, page);
  const quitLeft = await survivorsAfter(quitTree, 5_000);
  assert(quitLeft.length === 0, `alive 5 s after quit: ${JSON.stringify(quitLeft)}`);
  log('no gopls orphans after a normal quit ✓');

  // ── #6 / E7: no orphans after the main process is force-killed ──
  // Same profile: T4, the trust decision survives a relaunch — gopls starts with no prompt.
  const second = await launchApp({ userDataDir: profile });
  try {
    await openSession(second.page, { path: dir });
    await openGoDoc(second.page, main);
    const s2 = await waitReady(second.page, log);
    const persisted = await lsp(second.page, { type: 'lsp:trustState' });
    assert(
      persisted.prompt === null && persisted.trusted.length === 1,
      `trust did not survive the relaunch: ${JSON.stringify(persisted)}`,
    );
    log(`trust survived the relaunch: ${persisted.trusted[0]} ✓`);
    const killTree = recordTree(s2.pid);
    log(
      `recorded gopls tree before force-kill: ${killTree.map((p) => `${p.name}:${p.pid}`).join(', ')}`,
    );
    // Asked of the main process itself: Playwright's app.process() is a launcher PARENT of the
    // real Electron main on Windows, and killing it leaves the app (and gopls) running.
    const mainPid = await evaluateMain(second.app, () => process.pid);
    const engineTree = recordTree(await enginePid(profile));
    assert(
      killTree.some((p) => p.pid === s2.pid) && engineTree.some((p) => p.pid === s2.pid),
      `gopls ${s2.pid} does not run below the engine`,
    );
    // No /T: only the Electron main process, as an updater or a crash would take it down.
    spawnSync('taskkill', ['/PID', String(mainPid), '/F'], { stdio: 'ignore' });
    const mainLeft = await survivorsAfter([{ pid: mainPid, name: 'electron main' }], 5_000);
    assert(mainLeft.length === 0, `the Electron main process ${mainPid} survived taskkill`);
    const killLeft = await survivorsAfter(killTree, 5_000);
    assert(
      killLeft.length === 0,
      `alive 5 s after the main process was force-killed: ${JSON.stringify(killLeft)}`,
    );
    log('no gopls orphans after a main-process force-kill ✓');
  } finally {
    await second.cleanup();
  }

  await missingScenario(dir, log);
});
