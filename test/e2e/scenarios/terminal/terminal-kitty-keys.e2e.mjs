/**
 * Kitty keyboard protocol: after a program pushes `\x1b[>1u`, modified keys must reach the PTY as
 * CSI u sequences (Ctrl+Enter → `\x1b[13;5u`), not plain `\r`.
 */
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  assert,
  evaluateMain,
  openSession,
  runScenario,
  tapBridge,
  typeLine,
  waitForShellPrompt,
  writeToTerminal,
} from '../../harness.mjs';

const work = mkdtempSync(join(tmpdir(), 'conduit-kitty-keys-'));
const probeScript = join(work, 'probe.mjs');
writeFileSync(
  probeScript,
  `process.stdin.setRawMode(true);
process.stdout.write('\\x1b[>1u');
process.stdin.resume();
process.stdin.on('data', (d) => {
  process.stdout.write('RX:' + d.toString('hex') + '\\n');
});
`,
);

await runScenario('terminal-kitty-keys', async ({ app, page, log }) => {
  await page.evaluate(() => {
    window.__terms = {};
  });
  await tapBridge(page);

  const sid = await openSession(page, { path: work.replace(/\\/g, '/') });
  await page.locator(`.session[data-sessionid="${sid}"]`).click();
  await page
    .locator(`.session--active[data-sessionid="${sid}"]`)
    .first()
    .waitFor({ timeout: 5000 });
  await page.waitForFunction((id) => !!window.__terms?.[id], sid, { timeout: 20000 });
  await page.waitForFunction((id) => (window.__terms?.[id]?.element?.offsetWidth ?? 0) > 0, sid, {
    timeout: 20000,
  });

  await page.evaluate((id) => {
    window.__ptyIn = [];
    window.__terms[id].onData((d) => window.__ptyIn.push(d));
  }, sid);

  await waitForShellPrompt(page, sid);

  const pane = page.locator(`.termhost[data-sessionid="${sid}"] .termpane`);
  const input = pane.locator('.xterm-helper-textarea');
  await pane.click();
  await typeLine(page, sid, `node "${probeScript.replace(/\\/g, '/')}"`);

  await page.waitForFunction((id) => (window.__capBy?.[id] ?? '').includes('\x1b[>1u'), sid, {
    timeout: 20000,
  });
  log('probe pushed kitty keyboard and entered raw mode');

  const drainPtyIn = () => page.evaluate(() => window.__ptyIn.splice(0).join(''));
  const pressCtrlEnter = async () => {
    await evaluateMain(app, ({ BrowserWindow }) => {
      const contents = BrowserWindow.getAllWindows()[0].webContents;
      contents.sendInputEvent({ type: 'keyDown', keyCode: 'Enter', modifiers: ['control'] });
      contents.sendInputEvent({ type: 'keyUp', keyCode: 'Enter', modifiers: ['control'] });
    });
    await page.waitForFunction(() => window.__ptyIn.length > 0);
  };

  const checkKey = async (key, expected) => {
    const bytes = Buffer.from(expected).toString('hex');
    const start = await page.evaluate((id) => window.__capBy[id].length, sid);
    await drainPtyIn();
    await page.keyboard.press(key);
    assert((await drainPtyIn()) === expected, `${key} must send ${bytes} exactly once`);
    await page.waitForFunction(
      ({ id, start, bytes }) => (window.__capBy[id] ?? '').slice(start).includes(`RX:${bytes}`),
      { id: sid, start, bytes },
    );
    assert(
      await input.evaluate((el) => document.activeElement === el),
      `${key} must leave focus inside the terminal`,
    );
  };

  await checkKey('Tab', '\t');
  await checkKey('Shift+Tab', '\x1b[9;2u');
  await checkKey('Shift+Tab', '\x1b[9;2u');
  await checkKey('Control+Tab', '\x1b[9;5u');
  await checkKey('Control+Shift+Tab', '\x1b[9;6u');
  await checkKey('Control+PageUp', '\x1b[5;5~');
  await checkKey('Control+PageDown', '\x1b[6;5~');
  for (const digit of '0123456789') {
    await checkKey(`Control+${digit}`, `\x1b[${digit.codePointAt(0)};5u`);
  }
  await checkKey('Control+Minus', '\x1b[45;5u');
  await checkKey('Control+F', '\x1b[102;5u');
  await checkKey('Control+Shift+F', '\x1b[102;6u');
  await checkKey('Shift+Enter', '\x1b[13;2u');
  await checkKey('Alt+Enter', '\x1b[13;3u');
  await checkKey('Escape', '\x1b[27u');
  await checkKey('Escape', '\x1b[27u');

  await drainPtyIn();
  await pressCtrlEnter();
  const kittyBytes = await drainPtyIn();
  assert(
    kittyBytes === '\x1b[13;5u',
    `Ctrl+Enter with kitty mode should send \\x1b[13;5u, got ${JSON.stringify(kittyBytes)}`,
  );
  log('PASS: Ctrl+Enter encoded as kitty sequence ✓');

  await writeToTerminal(page, sid, '\x1b[<u');
  await drainPtyIn();
  await pressCtrlEnter();
  const legacyBytes = await drainPtyIn();
  assert(
    legacyBytes === '\r',
    `Ctrl+Enter after pop should send legacy CR, got ${JSON.stringify(legacyBytes)}`,
  );
  await checkKey('Tab', '\t');
  await checkKey('Shift+Tab', '\x1b[Z');
  await checkKey('Control+Tab', '\t');
  await checkKey('Control+Shift+Tab', '\x1b[Z');
  await checkKey('Control+PageUp', '\x1b[5;5~');
  await checkKey('Control+PageDown', '\x1b[6;5~');
  await checkKey('Control+3', '\x1b');
  await checkKey('Control+F', '\x06');
  await checkKey('Shift+Enter', '\r');
  await checkKey('Control+J', '\n');
  await page.evaluate((id) => {
    window.__terms[id].options.screenReaderMode = true;
  }, sid);
  await checkKey('Tab', '\t');
  await checkKey('Shift+Tab', '\x1b[Z');
  log('PASS: after pop, Ctrl+Enter sends legacy \\r ✓');
});
