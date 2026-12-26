/**
 * W2 — Quit / close / update-relaunch guard (smoke)
 *
 * Exercises the main-process `close` event interception and the update-relaunch
 * confirm flow. A running session must trigger a `confirmQuit` message to the
 * renderer before the app closes. Cancelling keeps the window open; proceeding
 * allows the close.
 *
 * Windows only.
 */

import {
  assert,
  evaluateMain,
  finishScenario,
  launchApp,
  makeLog,
  openSession,
  REPO,
  tapBridge,
  windowsOnlyScenario,
} from '../../harness.mjs';
import { readyUpdate, UPDATER_ENV } from '../../helpers/ready-update.mjs';
import { pauseOverlaySpinners } from '../../hidden-window-frames.mjs';
import { patchMain } from '../../main-process-patch.mjs';

await windowsOnlyScenario('quit-guard', 'cmd.exe shell sessions');

const log = makeLog('quit-guard');
const CONFIRM_TIMEOUT_MS = 5000; // max wait for confirmQuit to arrive

/** Main-side flag that flips if the first window ever finishes closing after this call. */
const watchWindowClosed = (app) =>
  patchMain(app, (electron) => {
    globalThis.__qgClosed = false;
    electron.BrowserWindow.getAllWindows()[0]?.once('closed', () => {
      globalThis.__qgClosed = true;
    });
  });
const windowEverClosed = (app) => evaluateMain(app, () => globalThis.__qgClosed === true);

let launched = null;
try {
  launched = await launchApp();
  const { app, page } = launched;
  await pauseOverlaySpinners(page);

  // ── Setup: tap the bridge and capture confirmQuit messages ─────────────────
  await tapBridge(page);

  // Extend the bridge tap to also capture confirmQuit messages.
  await page.evaluate(() => {
    window.__confirmQuitMsgs = [];
    const _origSub = window.agentDeck.subscribe.bind(window.agentDeck);
    // We piggyback on the existing agentDeck.subscribe. The harness tapBridge
    // already wired a subscriber for state/term:data; add another subscriber
    // specifically for confirmQuit so we can capture it independently.
    window.agentDeck.subscribe((m) => {
      if (m.type === 'confirmQuit') {
        window.__confirmQuitMsgs.push(m);
        window.__lastQuitRequestId = m.requestId;
      }
    });
  });

  // ── Open a running session ──────────────────────────────────────────────────
  const sid = await openSession(page, { path: REPO.replace(/\\/g, '/'), agentId: 'shell:cmd' });
  log('running session opened, id =', sid);

  // Verify session is running in the renderer state.
  const isRunning = await page.evaluate(
    (id) => (window.__sessions || []).find((s) => s.id === id)?.status === 'running',
    sid,
  );
  assert(isRunning, 'Expected session to be running before close test');
  log('session status = running ✓');

  // ── Part 1: trigger close with running session — should be preventDefault'd ─

  // Trigger win.close() from the main process.
  await evaluateMain(app, (electron) => {
    const { BrowserWindow } = electron;
    const win = BrowserWindow.getAllWindows()[0];
    if (win) win.close();
  });

  log('win.close() triggered — waiting for confirmQuit...');

  // Wait for the confirmQuit message to arrive in the renderer.
  const confirmQuitArrived = await page
    .waitForFunction(() => window.__confirmQuitMsgs && window.__confirmQuitMsgs.length > 0, null, {
      timeout: CONFIRM_TIMEOUT_MS,
    })
    .then(() => true)
    .catch(() => false);

  assert(
    confirmQuitArrived,
    'Expected confirmQuit message from host when closing with running sessions',
  );
  log('confirmQuit arrived in renderer ✓');

  // Verify the window is still open (close was preventDefault'd).
  const windowStillOpen = await evaluateMain(app, (electron) => {
    const { BrowserWindow } = electron;
    return BrowserWindow.getAllWindows().length > 0;
  });
  assert(windowStillOpen, 'Window should still be open after confirmQuit (before user replies)');
  log('window still open after confirmQuit ✓');

  // Read the confirmQuit message details.
  const confirmMsg = await page.evaluate(() => window.__confirmQuitMsgs[0]);
  assert(confirmMsg.reason === 'quit', `Expected reason='quit', got '${confirmMsg.reason}'`);
  assert(
    typeof confirmMsg.running === 'number' && confirmMsg.running > 0,
    `Expected running > 0, got ${confirmMsg.running}`,
  );
  log('confirmQuit reason=quit, running=', confirmMsg.running, '✓');

  // ── Part 1b: dialog must NOT auto-dismiss past the old 3000ms timeout ───────
  // Regression guard: the host used to settle(true) after a blanket 3000ms
  // timeout, silently quitting while the user was still reading the dialog. The
  // renderer now ACKs `quitDialogShown`, disarming that fallback. Wait well past
  // 3000ms and assert nothing auto-resolved: the dialog is still up and the app
  // is still alive. We post NO quitDecision here — only the passage of time.
  const AUTO_DISMISS_WAIT_MS = 3800;
  // A bounded negative: the dialog must not leave the DOM during the window (a quit would end the
  // page and reject with a non-timeout error, failing the scenario too).
  try {
    await page.waitForFunction(() => !document.querySelector('[role="alertdialog"]'), null, {
      timeout: AUTO_DISMISS_WAIT_MS,
    });
    assert(
      false,
      `The quit dialog was dismissed within ${AUTO_DISMISS_WAIT_MS}ms with no decision`,
    );
  } catch (error) {
    if (error.name !== 'TimeoutError') throw error;
  }

  const windowAliveAfterWait = await evaluateMain(app, (electron) => {
    const { BrowserWindow } = electron;
    return BrowserWindow.getAllWindows().length > 0;
  }).catch(() => false);
  assert(
    windowAliveAfterWait,
    `Window must still be alive after ${AUTO_DISMISS_WAIT_MS}ms with no decision (no auto-dismiss/auto-quit)`,
  );

  // The renderer's confirm dialog must still be on screen (not auto-closed).
  const dialogStillOpen = await page.evaluate(() =>
    Boolean(document.querySelector('[role="alertdialog"]')),
  );
  assert(
    dialogStillOpen,
    `Quit confirm dialog must still be displayed after ${AUTO_DISMISS_WAIT_MS}ms (no auto-dismiss)`,
  );
  log(`dialog still open + app alive after ${AUTO_DISMISS_WAIT_MS}ms (no auto-dismiss) ✓`);

  // ── Part 2: cancel — app stays open ────────────────────────────────────────

  // Clear captured messages for the next check.
  await page.evaluate(() => {
    window.__confirmQuitMsgs = [];
  });

  // Send cancel decision.
  await watchWindowClosed(app);
  await page.evaluate(() => {
    window.agentDeck.post({
      type: 'quitDecision',
      requestId: window.__lastQuitRequestId,
      proceed: false,
    });
  });

  const windowOpenAfterCancel = await evaluateMain(app, (electron) => {
    const { BrowserWindow } = electron;
    return BrowserWindow.getAllWindows().length > 0;
  });
  assert(windowOpenAfterCancel, 'Window should remain open after cancel quitDecision');
  log('window still open after cancel ✓');

  // ── Part 3: proceed — app quits ────────────────────────────────────────────

  // Trigger close again.
  await evaluateMain(app, (electron) => {
    const { BrowserWindow } = electron;
    const win = BrowserWindow.getAllWindows()[0];
    if (win) win.close();
  });

  // Wait for confirmQuit again.
  const confirmQuitArrived2 = await page
    .waitForFunction(() => window.__confirmQuitMsgs && window.__confirmQuitMsgs.length > 0, null, {
      timeout: CONFIRM_TIMEOUT_MS,
    })
    .then(() => true)
    .catch(() => false);
  assert(confirmQuitArrived2, 'Expected confirmQuit on second close attempt');
  // The guard was released by the cancel (it asked again) and the window never finished closing.
  assert(!(await windowEverClosed(app)), 'The cancelled close must not have closed the window');
  log('confirmQuit arrived again ✓');

  // Send proceed decision — the app should quit.
  await page.evaluate(() => {
    window.agentDeck.post({
      type: 'quitDecision',
      requestId: window.__lastQuitRequestId,
      proceed: true,
    });
  });

  // Wait for the app to actually close (window gone).
  // Use a plain setTimeout (not page.waitForTimeout) because the page closes
  // when the app quits — calling page.waitForTimeout after close throws.
  let closedAfterProceed = false;
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    const windowCount = await evaluateMain(app, (electron) => {
      const { BrowserWindow } = electron;
      return BrowserWindow.getAllWindows().length;
    }).catch(() => 0);
    if (windowCount === 0) {
      closedAfterProceed = true;
      break;
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  assert(closedAfterProceed, 'App should have closed after proceed quitDecision');
  log('app closed after proceed ✓');

  // ── Part 4: updateRelaunch with running session — update-flavored confirm ──
  // Re-launch the app for this part.
  try {
    await launched.cleanup();
  } catch {
    /* already closed */
  }

  launched = await launchApp({ env: UPDATER_ENV });
  const { app: app2, page: page2 } = launched;
  await pauseOverlaySpinners(page2);
  await tapBridge(page2);

  await page2.evaluate(() => {
    window.__confirmQuitMsgs = [];
    window.agentDeck.subscribe((m) => {
      if (m.type === 'confirmQuit') {
        window.__confirmQuitMsgs.push(m);
        window.__lastQuitRequestId = m.requestId;
      }
    });
  });

  const sid2 = await openSession(page2, { path: REPO.replace(/\\/g, '/'), agentId: 'shell:cmd' });
  log('second session opened, id =', sid2);

  // Send updateRelaunch — since app.isPackaged=false, quitAndInstall is a no-op, but the close
  // guard asks first.
  await readyUpdate(app2);
  await page2.evaluate(() => {
    window.agentDeck.post({ type: 'updateRelaunch' });
  });

  // Wait for confirmQuit with reason='update'.
  const updateConfirmArrived = await page2
    .waitForFunction(() => window.__confirmQuitMsgs && window.__confirmQuitMsgs.length > 0, null, {
      timeout: CONFIRM_TIMEOUT_MS,
    })
    .then(() => true)
    .catch(() => false);

  assert(
    updateConfirmArrived,
    'Expected confirmQuit with reason=update when updateRelaunch fired with running sessions',
  );
  const updateConfirmMsg = await page2.evaluate(() => window.__confirmQuitMsgs[0]);
  assert(
    updateConfirmMsg.reason === 'update',
    `Expected reason='update', got '${updateConfirmMsg.reason}'`,
  );
  log('update confirmQuit arrived with reason=update ✓');

  // Cancel — app stays open, update pending.
  await watchWindowClosed(app2);
  await page2.evaluate(() => {
    window.agentDeck.post({
      type: 'quitDecision',
      requestId: window.__lastQuitRequestId,
      proceed: false,
    });
  });

  const windowOpenAfterUpdateCancel = await evaluateMain(app2, (electron) => {
    const { BrowserWindow } = electron;
    return BrowserWindow.getAllWindows().length > 0;
  });
  assert(windowOpenAfterUpdateCancel, 'Window should remain open after cancelling update relaunch');
  log('app stayed open after update cancel ✓');

  // ── Part 5: no prompt when no running sessions ──────────────────────────────
  // The app auto-opens a session from the REPO launch arg on top of the ones this
  // test opened, so kill every running session — not just sid2 — to reach zero.
  await page2.evaluate(() => {
    for (const s of window.__sessions || []) {
      if (s.status === 'running') window.agentDeck.post({ type: 'kill', id: s.id });
    }
  });

  await page2.waitForFunction(
    () => !(window.__sessions || []).some((s) => s.status === 'running'),
    null,
    { timeout: 10000 },
  );
  log('all sessions killed / none running ✓');
  assert(
    !(await windowEverClosed(app2)),
    'The cancelled update relaunch must not close the window',
  );

  // Clear captured messages.
  await page2.evaluate(() => {
    window.__confirmQuitMsgs = [];
  });

  // Every close is asked now (dirty-quit-guard spec), but with nothing running and nothing dirty
  // the renderer answers proceed without showing a dialog. Both facts are reported over the console
  // so they survive the page closing.
  let askedWithoutDialog = false;
  let dialogShown = false;
  page2.on('console', (m) => {
    if (m.text() === '__qg:ask') askedWithoutDialog = true;
    if (m.text() === '__qg:dialog') dialogShown = true;
  });
  await page2.evaluate(() => {
    window.agentDeck.subscribe((m) => {
      if (m.type === 'confirmQuit') console.log('__qg:ask');
    });
    new MutationObserver(() => {
      if (document.querySelector('[role="alertdialog"]')) console.log('__qg:dialog');
    }).observe(document.body, { childList: true, subtree: true });
  });
  // The window count below comes over another connection than the page's console, and can get here
  // first. The page's own close event follows its console messages.
  const pageClosed = page2.waitForEvent('close', { timeout: 10000 }).then(
    () => true,
    () => false,
  );
  await evaluateMain(app2, (electron) => {
    const { BrowserWindow } = electron;
    const win = BrowserWindow.getAllWindows()[0];
    if (win) win.close();
  });

  let appClosed = false;
  const noPromptDeadline = Date.now() + 10000;
  while (Date.now() < noPromptDeadline) {
    const windowCount = await evaluateMain(
      app2,
      (electron) => electron.BrowserWindow.getAllWindows().length,
    ).catch(() => 0);
    if (windowCount === 0) {
      appClosed = true;
      break;
    }
    // Plain setTimeout — the page closes mid-loop once the app quits.
    await new Promise((r) => setTimeout(r, 100));
  }
  assert(await pageClosed, 'The page should close within 10 s when nothing is running or dirty');
  assert(!dialogShown, 'No dialog may show when nothing is running or dirty on close');
  assert(askedWithoutDialog, 'The close guard must still ask the renderer (confirmQuit)');
  assert(appClosed, 'App should close within 10 s when nothing is running or dirty');
  log('asked, no dialog, app closed cleanly ✓');

  log('PASS ✓ W2 quit-guard: all assertions passed');
  await finishScenario(0);
} catch (e) {
  const isAssertion = e?.name === 'AssertionError';
  if (isAssertion) {
    console.log('[quit-guard] FAIL ✗', e.message);
  } else {
    console.error('[quit-guard] ERROR:', e?.message || e);
  }
  try {
    await launched?.cleanup();
  } catch {
    /* ignore */
  }
  await finishScenario(isAssertion ? 1 : 2);
}
