// End-to-end regression test for terminal paste (Windows / ConPTY).
//
// Guards the fix in webview/components/terminal-pane.tsx: because the app removes
// the native Edit menu (Menu.setApplicationMenu(null)), Ctrl+V has no accelerator,
// so the terminal handles it itself and routes through xterm's paste() — which
// applies BRACKETED-paste mode. Without that, a multi-line paste reaches a TUI
// (e.g. Claude Code) as N separate lines and gets garbled.
//
// This launches the REAL built app, runs a bracketed-paste-aware reader in a real
// shell (it enables ESC[?2004h so xterm brackets, and ENABLE_VIRTUAL_TERMINAL_INPUT
// so ConPTY forwards the markers), presses a real Ctrl+V, and asserts the child
// received the paste wrapped in ESC[200~ … ESC[201~.
//
// NOT part of `npm run verify` (needs a real Electron GUI; CI is headless Linux).
// Windows only. Run locally:  npm run build && node test/e2e/scenarios/terminal/paste.e2e.mjs
// Requires Playwright (a devDependency, or present in the npx cache).

import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  assert,
  evaluateMain,
  finishScenario,
  launchApp,
  loadPlaywright,
  makeLog,
  openSession,
  pollUntil,
  REPO,
  tapBridge,
  waitForShellPrompt,
  windowsOnlyScenario,
} from '../../harness.mjs';
import { autoResumeProfile, workFolder } from '../../helpers/auto-resume-helpers.mjs';
import { bracketedPastes } from '../../paste-input.mjs';

await windowsOnlyScenario('paste', 'ConPTY bracketed paste');

// A PowerShell reader: enables ENABLE_VIRTUAL_TERMINAL_INPUT (so ConPTY forwards the
// bracketed-paste markers) + ESC[?2004h (so xterm brackets the paste), reads stdin,
// and captures raw bytes through the end of the first complete paste frame.
const READER_BODY = `$h = [K]::GetStdHandle(-10)
[uint32]$m = 0
[void][K]::GetConsoleMode($h, [ref]$m)
$new = ($m -bor 0x0200) -band (-bnot 0x0002) -band (-bnot 0x0004) -band (-bnot 0x0001)
[void][K]::SetConsoleMode($h, $new)
$esc = [char]27
[Console]::Out.Write("$esc[?2004h")
[Console]::Out.WriteLine("READY")
$in  = [Console]::OpenStandardInput()
$buf = New-Object byte[] 8192
$acc = New-Object System.Collections.Generic.List[byte]
$latin1 = [Text.Encoding]::GetEncoding(28591)
while ($true) {
  $n = $in.Read($buf, 0, $buf.Length)
  if ($n -le 0) { break }
  for ($i = 0; $i -lt $n; $i++) { $acc.Add($buf[$i]) }
  $s = $latin1.GetString($acc.ToArray())
  $start = $s.IndexOf("$esc[200~", [StringComparison]::Ordinal)
  if ($start -ge 0 -and $s.IndexOf("$esc[201~", $start + 6, [StringComparison]::Ordinal) -ge 0) { break }
}
[Convert]::ToBase64String($acc.ToArray()) | Out-File $env:DUMP -Encoding ascii`;

const READER_SCRIPT = `$ErrorActionPreference = 'Stop'
Add-Type @"
using System;
using System.Runtime.InteropServices;
public static class K {
  [DllImport("kernel32.dll", SetLastError=true)] public static extern IntPtr GetStdHandle(int n);
  [DllImport("kernel32.dll", SetLastError=true)] public static extern bool GetConsoleMode(IntPtr h, out uint m);
  [DllImport("kernel32.dll", SetLastError=true)] public static extern bool SetConsoleMode(IntPtr h, uint m);
}
"@
${READER_BODY}
`;

const DUMP = join(mkdtempSync(join(tmpdir(), 'conduit-dump-')), 'd.txt');
writeFileSync(DUMP, '');
// 250 lines / ~12 KB. The old 704-byte payload passed against a delivery path nobody had
// measured above 1 KB; the bytes-received assertion below is the part that can actually fail.
const LINES = 250;
const payload = `${Array.from({ length: LINES }, (_, i) => `line-${i}-${'x'.repeat(40)}`).join('\n')}\nZZEND`;
// xterm wraps the paste in ESC[200~ … ESC[201~ — six bytes each side.
const BRACKET_BYTES = 12;
const log = makeLog('paste');
const PNG_1X1 =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
const profile = autoResumeProfile('paste');

// Ensure Playwright is loadable before we do anything expensive.
loadPlaywright();

const { createRequire } = await import('node:module');
const _require = createRequire(import.meta.url);

// Pre-compile the Add-Type C# assembly in a separate PowerShell process running
// in PARALLEL with the Electron launch.  The reader script then uses
// -ReferencedAssemblies to load the pre-compiled DLL — no inline compilation.
// This avoids the 30-90s csc.exe cold-start under in-suite load.
const preCompileDir = mkdtempSync(join(tmpdir(), 'conduit-ktype-'));
const kDll = join(preCompileDir, 'K.dll');
const preCompileScript = `
Add-Type -OutputAssembly "${kDll.replace(/\\/g, '\\\\')}" @"
using System;
using System.Runtime.InteropServices;
public static class K {
  [DllImport("kernel32.dll", SetLastError=true)] public static extern IntPtr GetStdHandle(int n);
  [DllImport("kernel32.dll", SetLastError=true)] public static extern bool GetConsoleMode(IntPtr h, out uint m);
  [DllImport("kernel32.dll", SetLastError=true)] public static extern bool SetConsoleMode(IntPtr h, uint m);
}
"@
Write-Output "COMPILED"
`;
const preCompilePath = join(preCompileDir, 'compile.ps1');
writeFileSync(preCompilePath, preCompileScript);

// Kick off compilation now (runs in background while Electron launches).
log('pre-compiling K.dll in background...');
const compileProc = spawn(
  'powershell.exe',
  ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', preCompilePath],
  { stdio: 'pipe' },
);

// Wait for compilation to finish (with generous timeout; runs in parallel with
// Electron launch so the wall-clock cost is near zero on a warm machine).
const compileDone = new Promise((resolve) => {
  compileProc.on('close', (code) => resolve(code));
});

// Update reader to load the pre-compiled assembly instead of compiling inline.
const READER_SCRIPT_PRECOMPILED = (dll) => `$ErrorActionPreference = 'Stop'
Add-Type -Path "${dll.replace(/\\/g, '\\\\')}"
${READER_BODY}
`;

// The one recorded failure (OpenClipboard ERROR_ACCESS_DENIED, 40/40) was an unattended 03:00
// sweep; the same agent shell opens the clipboard 40/40 with the machine in use. A locked
// session is the likely cause, so a failure measures the input desktop and names what it saw.
function clipboardDiagnosis() {
  const probe = `Add-Type @"
using System;
using System.Text;
using System.Runtime.InteropServices;
public static class C {
  [DllImport("user32.dll", SetLastError=true)] public static extern bool OpenClipboard(IntPtr h);
  [DllImport("user32.dll")] public static extern bool CloseClipboard();
  [DllImport("user32.dll")] public static extern IntPtr GetOpenClipboardWindow();
  [DllImport("user32.dll", SetLastError=true)] public static extern IntPtr OpenInputDesktop(uint f, bool inh, uint acc);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern bool GetUserObjectInformation(IntPtr h, int i, StringBuilder b, int n, out int need);
}
"@
$ok = [C]::OpenClipboard([IntPtr]::Zero); $err = [Runtime.InteropServices.Marshal]::GetLastWin32Error()
if ($ok) { [void][C]::CloseClipboard() }
$holder = [C]::GetOpenClipboardWindow()
$d = [C]::OpenInputDesktop(0, $false, 0x0100)
$name = if ($d -ne [IntPtr]::Zero) { $sb = New-Object Text.StringBuilder 256; $n = 0; [void][C]::GetUserObjectInformation($d, 2, $sb, 512, [ref]$n); $sb.ToString() } else { "unreadable(err $([Runtime.InteropServices.Marshal]::GetLastWin32Error()))" }
"open=$ok err=$err holder=$holder input=$name"`;
  const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', probe], {
    encoding: 'utf8',
  });
  const out = (r.stdout || '').trim();
  const m = /open=(\w+) err=(\d+) holder=(\d+) input=(.*)$/m.exec(out);
  if (!m) return `Clipboard probe failed: ${out || r.stderr || r.error}`;
  const [, open, err, holder, input] = m;
  const facts = `OpenClipboard=${open}${open === 'True' ? '' : ` (error ${err})`}, open-clipboard window=${holder}, input desktop=${input}`;
  if (open === 'True')
    return `${facts}: the clipboard opens on a re-probe, so the refusal was transient.`;
  if (input !== 'Default')
    return `${facts}: the session is LOCKED (or on a secure desktop), and Windows refuses the clipboard until it is unlocked. Re-run with the session unlocked.`;
  if (holder !== '0')
    return `${facts}: another window is holding the clipboard open. Re-run once it releases it.`;
  return `${facts}: the clipboard is refused for a reason this probe does not recognise.`;
}

async function assertImagePaste({ app, page }) {
  const sid = await openSession(page, {
    path: workFolder('conduit-image-paste-'),
    agentId: profile.agentId,
  });
  await profile.fake.ready();
  await page.locator(`.session[data-sessionid="${sid}"]`).click();
  await page.click(`.termhost[data-sessionid="${sid}"] .termpane`);
  await page.waitForFunction(
    (id) => !!document.activeElement?.closest(`.termhost[data-sessionid="${id}"] .xterm`),
    sid,
    { timeout: 5000 },
  );
  const imageOnly = await evaluateMain(
    app,
    ({ clipboard, nativeImage }, url) => {
      clipboard.clear();
      clipboard.writeImage(nativeImage.createFromDataURL(url));
      const image = clipboard.readImage();
      return clipboard.readText() === '' && !image.isEmpty()
        ? image.toPNG().toString('base64')
        : '';
    },
    PNG_1X1,
  );
  assert(
    imageOnly,
    `PRECONDITION (clipboard): could not set image-only clipboard. ${clipboardDiagnosis()}`,
  );

  await page.waitForFunction(
    (id) => window.__terms?.[id]?.modes?.bracketedPasteMode === true,
    sid,
    { timeout: 20_000 },
  );
  const before = profile.fake.raw().length;
  const received = () => profile.fake.raw().slice(before);
  const pasteFrame = () => bracketedPastes(received())[0];
  await page.keyboard.press('Control+V');
  assert(
    await pollUntil(() => !!pasteFrame(), 10_000),
    `image-only Ctrl+V should paste a complete frame, got ${JSON.stringify(received())}`,
  );
  const pasted = pasteFrame();
  const path = pasted.text.trim().replace(/^"(.*)"$/, '$1');
  assert(
    path.endsWith('.png'),
    `image paste should insert a PNG path, got ${JSON.stringify(path)}`,
  );
  assert(readFileSync(path).toString('base64') === imageOnly, 'the staged PNG bytes differ');
  // The fake TUI requests focus reports alongside its paste frames.
  const afterPaste = () =>
    received().slice(pasted.end).replaceAll('\x1b[I', '').replaceAll('\x1b[O', '');
  await page.keyboard.press('Alt+V');
  assert(
    await pollUntil(() => afterPaste() === '\x1bv', 10_000),
    `Alt+V should still reach the program as Alt+V, got ${JSON.stringify(afterPaste())}`,
  );
  log('PASS ✓ image-only Ctrl+V stages a PNG and Alt+V reaches the program');
}

let launched;
try {
  // Launch Electron in parallel with the Add-Type compilation.
  launched = await launchApp({ userDataDir: profile.userDataDir, env: profile.env });
  const { app, page } = launched;

  await page.evaluate(() => {
    window.__terms = {};
  });
  await tapBridge(page);

  // Wait for initial terminal output before launching the reader.
  const sid = await openSession(page, { path: REPO.replace(/\\/g, '/'), agentId: 'shell:cmd' });
  await waitForShellPrompt(page, sid);
  // The app may auto-open a second session for the launch folder; make the scenario's own
  // session the active one so the paste cannot land in a sibling terminal.
  await page.locator(`.session[data-sessionid="${sid}"]`).click();
  await page
    .locator(`.session--active[data-sessionid="${sid}"]`)
    .first()
    .waitFor({ timeout: 5000 });
  await page.waitForFunction((id) => (window.__terms?.[id]?.element?.offsetWidth ?? 0) > 0, sid, {
    timeout: 20000,
  });

  // Wait for the pre-compilation to finish (it started above, in parallel).
  log('waiting for K.dll compilation to complete...');
  const compileExit = await compileDone;
  log(`K.dll compilation exited with code ${compileExit}`);

  // Choose the reader script: use the pre-compiled DLL if available, otherwise
  // fall back to the inline Add-Type version (for solo runs on a cold machine).
  const usePrecompiled = compileExit === 0 && existsSync(kDll);
  const readerContent = usePrecompiled ? READER_SCRIPT_PRECOMPILED(kDll) : READER_SCRIPT;
  log(usePrecompiled ? 'using pre-compiled K.dll' : 'falling back to inline Add-Type');

  // Launch the bracketed-paste reader.
  const readerDir = mkdtempSync(join(tmpdir(), 'conduit-paste-'));
  const readerPath = join(readerDir, 'reader.ps1');
  writeFileSync(readerPath, readerContent);

  await page.evaluate(
    ({ sid: s, reader, dump }) => {
      window.__cap = '';
      window.agentDeck.post({
        type: 'term:input',
        sessionId: s,
        data: `set "DUMP=${dump}" && powershell -NoProfile -ExecutionPolicy Bypass -File "${reader}"\r`,
      });
    },
    { sid, reader: readerPath.replace(/\\/g, '/'), dump: DUMP.replace(/\\/g, '/') },
  );
  // READY arrives once the reader starts (after DLL load + ESC[?2004h).
  // When the pre-compiled DLL is used, this is near-instant (<1s).
  // If we fell back to inline Add-Type, allow up to 120s for csc.exe under load.
  await page.waitForFunction(() => window.__cap.includes('READY'), null, { timeout: 120000 });
  // ConPTY re-enables focus reporting after a reset, so only wait for the paste mode here.
  // The reader handles any focus reports outside the complete frame.
  await page.waitForFunction(
    (id) => window.__terms?.[id]?.modes?.bracketedPasteMode === true,
    sid,
    {
      timeout: 20000,
    },
  );

  // Real Ctrl+V — exercises the terminal-pane handler → xterm.paste() (bracketed).
  // Electron's clipboard.writeText fails SILENTLY when Windows refuses OpenClipboard, and the
  // paste then reaches the child as nothing at all —
  // which reads exactly like a paste regression. Read it back so that case names itself.
  const roundTrip = await evaluateMain(
    app,
    ({ clipboard }, t) => {
      clipboard.writeText(t);
      return clipboard.readText();
    },
    payload,
  );
  if (roundTrip !== payload) {
    assert(
      false,
      `PRECONDITION (machine, not product): the system clipboard is not usable — wrote ${payload.length} bytes, read back ${roundTrip.length}. ${clipboardDiagnosis()}`,
    );
  }
  await page.click(`.termhost[data-sessionid="${sid}"] .termpane`);
  await page.waitForFunction(
    (id) => !!document.activeElement?.closest(`.termhost[data-sessionid="${id}"] .xterm`),
    sid,
    { timeout: 5000 },
  );
  await page.keyboard.press('Control+V');
  log(`pressed Ctrl+V (${LINES}-line paste, ${payload.length} bytes)`);
  // ConPTY may send focus reports around the paste. Check only the completed frame,
  // including every byte inside it, so interleaved input and truncation still fail.
  let dump = '';
  assert(
    await pollUntil(() => {
      dump = readFileSync(DUMP, 'ascii');
      return dump.endsWith('\n');
    }, 60_000),
    'the console reader did not capture a complete bracketed paste',
  );
  const raw = Buffer.from(dump.trim(), 'base64').toString('latin1');
  const [frame] = bracketedPastes(raw);
  assert(frame, 'multiline paste arrived without a complete bracketed frame');
  const got = frame.text.length + BRACKET_BYTES;
  const want = payload.length + BRACKET_BYTES;
  assert(
    got === want,
    `child received ${got} bytes, expected ${want} (${LINES} lines + brackets) — the paste was truncated in delivery`,
  );
  assert(
    frame.text.replaceAll('\r', '\n') === payload,
    'multiline paste contents changed in delivery',
  );
  log(`PASS ✓ bracketed AND byte-exact: ${got} bytes for a ${LINES}-line paste`);
  await assertImagePaste(launched);
  await launched.cleanup();
  await finishScenario(0);
} catch (e) {
  const isAssertion = e?.name === 'AssertionError';
  if (isAssertion) {
    log('FAIL ✗', e.message);
    await finishScenario(1);
  }
  console.error('[paste] ERROR:', e?.message || e);
  try {
    await launched?.cleanup();
  } catch {
    /* ignore */
  }
  await finishScenario(2);
}
