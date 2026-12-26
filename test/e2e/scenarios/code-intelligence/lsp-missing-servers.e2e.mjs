/**
 * AC-B1 (docs/specs/archive/2026-10-08-language-coverage.md §7): with no Python, Rust or C/C++ server
 * anywhere the host looks, F12 in each shows exactly one install toast naming the server and its
 * hint, no error toast, and the files stay editable. A `.h` beside the `.cpp` is the same clangd
 * server, so it adds no second toast.
 *
 * PATH is System32 only, and every home and %ProgramFiles% point at one empty dir — the go-lsp E5
 * mechanism. clangd's win32 search dir derives from %ProgramFiles%, so the runner's own LLVM is
 * hidden with no test hook. Needs no server installed; runs in core smoke.
 */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { clearTransients, observe, openDoc, placeCursor } from '../../goto-matrix.mjs';
import { assert, installUriPathKey, openSession, runScenario } from '../../harness.mjs';
import { writeClangdFixture } from '../../helpers/clangd-fixture.mjs';
import { errorToasts, lsp, waitServerState } from '../../helpers/lsp-fixture.mjs';
import { writePythonFixture } from '../../helpers/python-fixture.mjs';
import { writeRustFixture } from '../../helpers/rust-fixture.mjs';

/** `text` is the message, `code` the command its `.toast__code` element shows after it. */
/** The product's clangd install hint per platform (packages/workspace/lsp/lsp-registry.ts `installHint`). */
const CLANGD_INSTALL_HINT = {
  linux: 'sudo apt install clangd',
  darwin: 'brew install llvm',
  win32: 'winget install LLVM.LLVM',
};
const TOASTS = {
  python: {
    text: 'Python navigation needs basedpyright-langserver — install with',
    code: 'pip install basedpyright',
  },
  rust: {
    text: 'Rust navigation needs rust-analyzer — install with',
    code: 'rustup component add rust-analyzer',
  },
  cpp: {
    text: 'C/C++ navigation needs clangd — install with',
    code: CLANGD_INSTALL_HINT[process.platform],
  },
};
/** The toast's whole `.toast__msg` text: message, then the code element. */
const shown = ({ text, code }) => `${text} ${code}`;

async function waitToast(page, expected) {
  await page.waitForFunction(
    (message) =>
      [...document.querySelectorAll('.toast__msg')].some((e) => e.textContent?.trim() === message),
    expected,
    { polling: 'raf', timeout: 8_000 },
  );
}

const empty = mkdtempSync(join(tmpdir(), 'conduit-noservers-'));
const sys = process.env.SystemRoot ?? 'C:\\Windows';
// POSIX has no System32: /usr/bin:/bin is the closest "no language servers installed" PATH.
const path = process.platform === 'win32' ? `${sys}\\System32;${sys}` : '/usr/bin:/bin';
const env = {
  PATH: path,
  Path: path,
  HOME: empty,
  USERPROFILE: empty,
  APPDATA: empty,
  CARGO_HOME: empty,
  ProgramFiles: empty,
  // Windows rewrites a 64-bit child's ProgramFiles from ProgramW6432 at process creation, so
  // overriding ProgramFiles alone reaches Electron as C:\Program Files again.
  ProgramW6432: empty,
};

/** F12 twice inside one toast lifetime; exactly the one install toast may show. */
async function f12Toast(page, file, token, want, log) {
  await placeCursor(page, file, token);
  await page.keyboard.press('F12');
  await waitToast(page, shown(want));
  await page.keyboard.press('F12');
  try {
    await page.waitForFunction(
      (expected) =>
        [...document.querySelectorAll('.toast__msg')].filter(
          (e) => e.textContent?.trim() === expected,
        ).length > 1,
      shown(want),
      { polling: 'raf', timeout: 1_000 },
    );
  } catch (error) {
    if (error.name !== 'TimeoutError') throw error;
  }
  const { toasts, toastCodes } = await observe(page);
  const errors = await errorToasts(page);
  log(`F12 in ${file} → toasts ${JSON.stringify(toasts)} errors ${JSON.stringify(errors)}`);
  assert(
    toasts.length === 1 && toasts[0] === shown(want),
    `expected exactly one install toast ${JSON.stringify(shown(want))}, got ${JSON.stringify(toasts)}`,
  );
  assert(
    toastCodes.length === 1 && toastCodes[0] === want.code,
    `expected the command ${JSON.stringify(want.code)} as code, got ${JSON.stringify(toastCodes)}`,
  );
  assert(!toasts[0].includes('`'), `literal backticks in ${JSON.stringify(toasts[0])}`);
  assert(errors.length === 0, `error toasts: ${JSON.stringify(errors)}`);
}

async function assertEditable(page, file, token, typed) {
  await placeCursor(page, file, token);
  await page.keyboard.type('x');
  await installUriPathKey(page);
  const edited = await page.evaluate(
    ({ p, t }) =>
      window.monaco.editor
        .getEditors()
        .some(
          (e) =>
            window.__uriPathKey(e.getModel()?.uri.path) === window.__uriPathKey(p) &&
            e.getModel()?.getValue().includes(t),
        ),
    { p: file.replace(/\\/g, '/'), t: typed },
  );
  assert(edited, `${file} was not editable with its server missing`);
  await page.keyboard.press('Control+Z');
}

runScenario(
  'lsp-missing-servers',
  async ({ app, page, log }) => {
    const dir = mkdtempSync(join(tmpdir(), 'conduit-missing-'));
    const py = writePythonFixture(join(dir, 'py'));
    const rs = writeRustFixture(join(dir, 'rs'));
    const cpp = writeClangdFixture(join(dir, 'cpp'));
    const sid = await openSession(page, { path: dir });

    await openDoc(app, page, sid, py.main);
    await waitServerState(page, 'python', 'absent', log, 20_000);
    await f12Toast(page, py.main, 'greet(', TOASTS.python, log);
    await assertEditable(page, py.main, 'from', 'fxrom');
    await clearTransients(page);

    await openDoc(app, page, sid, rs.main);
    await waitServerState(page, 'rust', 'absent', log, 20_000);
    await f12Toast(page, rs.main, 'greet(', TOASTS.rust, log);
    await assertEditable(page, rs.main, 'fn main', 'fxn main');
    await clearTransients(page);

    await openDoc(app, page, sid, cpp.main);
    await waitServerState(page, 'cpp', 'absent', log, 20_000);
    await placeCursor(page, cpp.main, 'greet(');
    await page.keyboard.press('F12');
    await waitToast(page, shown(TOASTS.cpp));
    await openDoc(app, page, sid, cpp.header);
    await f12Toast(page, cpp.header, 'twice', TOASTS.cpp, log);
    const snap = await lsp(page, { type: 'lsp:statusSnapshot' });
    const clangd = snap.servers.filter((s) => s.languageId === 'cpp');
    assert(
      clangd.length === 1 && clangd[0].state === 'absent',
      `.h + .cpp should share one absent clangd record: ${JSON.stringify(clangd)}`,
    );
    await assertEditable(page, cpp.header, 'static', 'sxtatic');
    log('B1 every server missing: one install toast each, .h + .cpp one clangd, still editable ✓');
  },
  { env },
);
