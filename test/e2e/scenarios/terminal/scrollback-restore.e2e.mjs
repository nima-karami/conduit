/**
 * Scrollback restore survives the PTY spawn (regression).
 *
 * The sibling `scrollback.e2e.mjs` only asserts the restored bytes are re-sent over
 * IPC (`__cap`). That blind spot let a real bug ship: on Windows, ConPTY's spawn emits
 * `ESC[2J ESC[H` and repaints the viewport absolutely, erasing the just-replayed history
 * — the user saw it flash, then a fresh shell. This scenario asserts on the RENDERED
 * xterm buffer (via the opt-in `window.__terms` hook), which is what the user actually
 * sees: after relaunch the restored sentinel must be present AND in scrollback (baseY>0),
 * not wiped by the ConPTY clear.
 *
 * Pre-seeds sessions.json + scrollback-<id>.json directly (deterministic — no live shell
 * echo to race), then relaunches the restored session the way the UI does.
 */
import { writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import {
  assert,
  defaultShellAgent,
  finishScenario,
  launchElectron,
  leaveLostSessionsStopped,
  makeLog,
  profileDir,
  REPO,
  revealSessionRow,
  shutdownApp,
  tapBridge,
  waitForShellPrompt,
} from '../../harness.mjs';
import { holdReplies } from '../../helpers/hold-replies.mjs';
import { sampleProject } from '../../helpers/sample-project.mjs';

const project = sampleProject();

const log = makeLog('scrollback-restore');
const require = createRequire(import.meta.url);
const electronPath = require('electron');

const userDataDir = profileDir('sbr');
leaveLostSessionsStopped(userDataDir);
const SID = 'restoreseed1';
const SENTINEL = `SBR-${Date.now()}`;
// More than a screen: what the new terminal erases is the last screen, not the first line.
const OLD = Array.from({ length: 60 }, (_, i) => `history-line-${i}`);

writeFileSync(
  join(userDataDir, 'sessions.json'),
  JSON.stringify({
    version: 1,
    sessions: [
      {
        id: SID,
        name: 'seed',
        agentId: defaultShellAgent(),
        projectPath: project,
        status: 'running',
        createdAt: Date.now(),
        lastActiveAt: Date.now(),
      },
    ],
  }),
);
writeFileSync(
  join(userDataDir, `scrollback-${SID}.json`),
  JSON.stringify({
    version: 1,
    sessionId: SID,
    data: [SENTINEL, ...OLD, ''].join('\r\n'),
  }),
);

let app;
let page;
try {
  app = await launchElectron({
    executablePath: electronPath,
    // `.` opens no folder, so the restored agent is the only one and the one on screen.
    args: [`--user-data-dir=${userDataDir}`, '.'],
    cwd: REPO,
  });
  page = await app.firstWindow();
  await page.waitForLoadState('domcontentloaded');
  await page.waitForFunction(() => !!window.agentDeck, null, { timeout: 20000 });
  await tapBridge(page);

  await page.waitForFunction(
    (id) => (window.__sessions || []).some((s) => s.id === id && s.status === 'stale'),
    SID,
    {
      timeout: 20000,
    },
  );

  // Opt in to the terminal-exposure hook, then relaunch (mounts a real pane → term:start).
  await page.evaluate(() => {
    window.__terms = {};
  });
  await revealSessionRow(page, SID);
  const releaseOutput = await holdReplies(app, 'term:data', 'term:attach-complete');
  // Freeze just the reveal so the driver can deliver native input even on a loaded runner.
  await page.evaluate(() => {
    const observer = new MutationObserver(() => {
      const layer = document.querySelector('.terminal-water[data-phase="output"]');
      const reveal = layer?.getAnimations()[0];
      if (!reveal) return;
      reveal.pause();
      reveal.currentTime = 70;
      layer.dataset.revealHeld = 'true';
      observer.disconnect();
    });
    observer.observe(document.body, {
      subtree: true,
      attributes: true,
      attributeFilter: ['data-phase'],
    });
  });
  await page.click(`[data-sessionid="${SID}"]`);
  await page.evaluate((id) => window.agentDeck.post({ type: 'relaunch', id }), SID);

  const layer = page.locator('.terminal-water').filter({ visible: true });
  await layer.locator('canvas').waitFor();
  await page.waitForFunction(() =>
    [...document.querySelectorAll('.terminal-water canvas')].some(
      (canvas) => canvas.checkVisibility() && Number(canvas.style.opacity) >= 0.1,
    ),
  );
  await releaseOutput();
  await layer.and(page.locator('[data-reveal-held="true"]')).waitFor();

  // This session's own prompt arrives after the ConPTY clear that used to wipe the replay.
  await waitForShellPrompt(page, SID);
  await page.locator('.termpane').filter({ visible: true }).locator('textarea').focus();
  await page.keyboard.type('echo __SBR_SYNC__');
  await page.keyboard.press('Enter');
  await layer.waitFor({ state: 'detached' });
  await page.waitForFunction((id) => {
    const buf = window.__terms?.[id]?.buffer.active;
    if (!buf) return false;
    for (let y = 0; y < buf.length; y++) {
      if (buf.getLine(y)?.translateToString(true).trim() === '__SBR_SYNC__') return true;
    }
    return false;
  }, SID);

  const buf = await page.evaluate((id) => {
    const t = window.__terms?.[id];
    if (!t) return { error: 'terminal not exposed' };
    const b = t.buffer.active;
    const lines = [];
    for (let i = 0; i < b.length; i++) lines.push(b.getLine(i)?.translateToString(true) ?? '');
    return { baseY: b.baseY, text: lines.join('\n') };
  }, SID);

  assert(!buf.error, `Could not read terminal buffer: ${buf.error}`);
  assert(
    buf.text.includes(SENTINEL),
    `Restored sentinel "${SENTINEL}" missing from rendered buffer after PTY spawn (ConPTY clear wiped it). Buffer:\n${buf.text}`,
  );
  const lost = OLD.filter((line) => !buf.text.split('\n').includes(line));
  assert(lost.length === 0, `Restored lines were erased: ${lost.join(', ')}`);
  assert(buf.baseY > 0, `Restored history was not pushed into scrollback (baseY=${buf.baseY})`);
  log(`PASS ✓ restored history survives the PTY spawn (in scrollback, baseY=${buf.baseY})`);

  // shutdownApp, not app.close(): this session is RUNNING, so a bare close waits on the quit
  // guard forever — every assertion above passed and the runner still called it a 210s TIMEOUT.
  await shutdownApp(app, page);
  await finishScenario(0);
} catch (e) {
  const isAssertion = e?.name === 'AssertionError';
  if (isAssertion) console.log('[scrollback-restore] FAIL ✗', e.message);
  else console.error('[scrollback-restore] ERROR:', e?.message || e, e?.stack ?? '');
  await shutdownApp(app, page).catch(() => {});
  await finishScenario(isAssertion ? 1 : 2);
}
