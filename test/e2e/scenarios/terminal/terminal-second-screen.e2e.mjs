/**
 * A full-screen program keeps every row when the window is made smaller and larger, without its
 * terminal being made anew. And a terminal in which drawing failed comes back with its text.
 */
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  assert,
  closeApp,
  evaluateMain,
  finishScenario,
  fixtureMkdtemp,
  launchApp,
  makeLog,
  openSession,
  typeLine,
  waitForShellPrompt,
} from '../../harness.mjs';

const log = makeLog('terminal-second-screen');
const WIDTH = 1320;
const TALL = 900;
const SHORT = 560;

const folder = fixtureMkdtemp('conduit-second-screen-');
writeFileSync(
  join(folder, 'editor.mjs'),
  `const draw = () => {
  const { rows } = process.stdout;
  let out = '';
  for (let i = 0; i < 30; i++) out += \`\\x1b[1;\${rows - 1}r\\x1b[\${rows - 1};1H\\r\\ntext \${i}\\x1b[r\`;
  process.stdout.write(out + \`\\x1b[\${rows};1HSTATUS \${rows}\`);
};
process.stdin.setRawMode(true);
process.stdin.once('data', () => {
  process.stdout.write('\\x1b[?1049l');
  process.stdin.setRawMode(false);
  process.stdin.pause();
});
process.stdout.on('resize', draw);
process.stdout.write('\\x1b[?1049h');
draw();
`,
);
writeFileSync(join(folder, 'fault.mjs'), `process.stdout.write('kept text\\n\\x1b[1y');\n`);

let launched;
let code = 1;
try {
  launched = await launchApp();
  const { app, page } = launched;
  const resizeWindow = (height) =>
    evaluateMain(
      app,
      ({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0].setContentSize(...size),
      [WIDTH, height],
    );
  await resizeWindow(TALL);
  await page.addInitScript(() => {
    window.__terms = {};
  });
  await page.reload();
  await page.waitForFunction(() => !!window.agentDeck);
  const sid = await openSession(page, { path: folder });
  await waitForShellPrompt(page, sid);

  const rows = () => page.evaluate((id) => window.__terms[id].rows, sid);
  const resizeTerminal = async (height) => {
    const before = await rows();
    await resizeWindow(height);
    await page.waitForFunction(([id, was]) => window.__terms[id].rows !== was, [sid, before]);
  };
  const screen = () =>
    page.evaluate((id) => {
      const term = window.__terms[id];
      const { active } = term.buffer;
      return {
        rows: term.rows,
        type: active.type,
        lines: active.length,
        baseY: active.baseY,
        same: term.marked === true,
      };
    }, sid);
  const status = () =>
    page.waitForFunction((id) => {
      const term = window.__terms[id];
      const last = term.buffer.active.getLine(term.buffer.active.baseY + term.rows - 1);
      return last?.translateToString(true) === `STATUS ${term.rows}`;
    }, sid);

  await page.evaluate((id) => {
    window.__terms[id].marked = true;
  }, sid);
  await resizeTerminal(SHORT);
  await typeLine(page, sid, 'node editor.mjs');
  // Outside Windows the first larger size takes stray lines back in, so the first look comes before it.
  for (const height of [null, TALL, SHORT, TALL]) {
    if (height) await resizeTerminal(height);
    await status();
    const shown = await screen();
    log(JSON.stringify(shown));
    assert(shown.type === 'alternate', 'the editor should be on the second screen');
    assert(shown.lines === shown.rows, `rows are missing: ${JSON.stringify(shown)}`);
    assert(shown.baseY === 0, `the editor has a history: ${JSON.stringify(shown)}`);
    assert(shown.same, 'the terminal was made anew');
  }
  await page.evaluate(
    (id) => window.agentDeck.post({ type: 'term:input', sessionId: id, data: 'q' }),
    sid,
  );
  await page.waitForFunction((id) => window.__terms[id].buffer.active.type === 'normal', sid);

  await page.evaluate((id) => {
    window.__terms[id].parser.registerCsiHandler({ final: 'y' }, () => {
      throw new Error('fault');
    });
    window.__terms[id].focus();
  }, sid);
  await typeLine(page, sid, 'node fault.mjs');
  await page.waitForFunction((id) => window.__terms[id] && !window.__terms[id].marked, sid);
  await page.waitForFunction((id) => {
    const { active } = window.__terms[id].buffer;
    for (let i = 0; i < active.length; i++)
      if (active.getLine(i)?.translateToString(true) === 'kept text') return true;
    return false;
  }, sid);
  assert(
    await page.evaluate((id) => window.__terms[id].element.contains(document.activeElement), sid),
    'the terminal made anew lost the keyboard',
  );
  await page.keyboard.type('echo still-here');
  await page.keyboard.press('Enter');
  await page.waitForFunction((id) => {
    const { active } = window.__terms[id].buffer;
    for (let i = 0; i < active.length; i++)
      if (active.getLine(i)?.translateToString(true) === 'still-here') return true;
    return false;
  }, sid);
  log('PASS ✓ every row stays, and a broken terminal comes back');
  code = 0;
} catch (error) {
  log(`FAIL ${error?.stack ?? error}`);
} finally {
  if (launched) {
    await closeApp(launched.app, launched.page);
    await launched.cleanup();
  }
  rmSync(folder, { recursive: true, force: true });
}
await finishScenario(code);
