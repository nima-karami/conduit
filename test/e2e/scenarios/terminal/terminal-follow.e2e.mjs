/**
 * Scrolling up in a terminal must leave a way back to the newest output.
 *
 * Regression guard for the runaway-scroll bug: while an agent streams, a reader who scrolls
 * up cannot get back to the bottom with the wheel. Once xterm's scrollback ring is full it
 * keeps the reader's text stationary by decrementing ydisp on every trimmed line while ybase
 * stays pinned, so the gap to the bottom grows at the OUTPUT rate — which outruns any wheel.
 * The only reliable way back is a direct scrollToBottom, which also clears xterm's
 * `isUserScrolling` flag and so re-arms follow-mode.
 *
 * Both halves below are load-bearing:
 *   - the scroll is driven by a REAL wheel, because xterm reports a wheel scroll with
 *     suppressScrollEvent and so never fires onScroll for it. A scrollLines() call takes a
 *     different code path and passes against a build where no user could ever see the control.
 *   - it scrolls while the terminal is IDLE, because a running producer fires onScroll on
 *     every line of output and hides whether the wheel path reports anything at all.
 */
import {
  assert,
  closeApp,
  e2ePlatformSupported,
  finishScenario,
  launchApp,
  makeLog,
  openSession,
} from '../../harness.mjs';
import { sampleProject } from '../../helpers/sample-project.mjs';

const project = sampleProject();

if (!e2ePlatformSupported()) {
  console.log('[terminal-follow] SKIP — suite does not run on this platform (macOS)');
  await finishScenario(0);
}

const log = makeLog('terminal-follow');

let launched;
try {
  launched = await launchApp();
  const { app, page } = launched;

  // Opt into the terminal observability hook BEFORE any terminal mounts — the assertions are
  // about the xterm buffer's scroll position, not the term:data byte stream.
  await page.evaluate(() => {
    window.__terms = {};
  });

  const sid = await openSession(page, { path: project });
  log(`session ${sid}`);

  const baseY = () => page.evaluate((id) => window.__terms[id]?.buffer.active.baseY ?? 0, sid);
  const atBottom = () =>
    page.evaluate((id) => {
      const buf = window.__terms[id].buffer.active;
      return buf.viewportY >= buf.baseY;
    }, sid);

  // The marker is matched against the tail of the buffer: the command's echo carries `%i`, never a
  // finished number, so only real output can match.
  const waitPrinted = (marker) =>
    page.waitForFunction(
      ([id, m]) => {
        const b = window.__terms[id].buffer.active;
        for (let i = b.length - 1; i >= Math.max(0, b.length - 60); i--)
          if (b.getLine(i)?.translateToString(true).includes(m)) return true;
        return false;
      },
      [sid, marker],
      { timeout: 60000 },
    );

  // A bounded producer: enough scrollback to scroll through, then it stops on its own.
  const producer =
    process.platform === 'win32'
      ? 'for /L %i in (1,1,3000) do @echo conduit-follow-line %i\r'
      : 'for i in $(seq 1 3000); do echo conduit-follow-line $i; done\r';
  await page.evaluate(
    ({ id, data }) =>
      window.agentDeck.post({
        type: 'term:input',
        sessionId: id,
        data,
      }),
    { id: sid, data: producer },
  );
  await page.waitForFunction((id) => (window.__terms?.[id]?.buffer.active.baseY ?? 0) > 200, sid, {
    timeout: 30000,
  });

  // The producer's last line is on screen once it has gone quiet, so only the wheel can report a
  // scroll from here on.
  await waitPrinted('conduit-follow-line 3000');
  log(`producer idle at baseY=${await baseY()} ✓`);
  assert(await atBottom(), 'the viewport should be following before the user scrolls');

  const box = await page.evaluate(() => {
    const vp = [...document.querySelectorAll('.xterm-viewport')].find(
      (e) => e.offsetParent !== null,
    );
    const r = vp.getBoundingClientRect();
    return { cx: r.x + r.width / 2, cy: r.y + r.height / 2 };
  });
  await page.mouse.move(box.cx, box.cy);
  for (let i = 0; i < 10; i++) {
    const was = await page.evaluate((id) => window.__terms[id].buffer.active.viewportY, sid);
    await page.mouse.wheel(0, -120);
    await page.waitForFunction(
      ([id, y]) => window.__terms[id].buffer.active.viewportY < y,
      [sid, was],
      { timeout: 8000 },
    );
  }
  assert(!(await atBottom()), 'a real wheel scroll should leave the viewport off the bottom');

  const pill = page.locator('.term-follow');
  await pill.waitFor({ state: 'attached', timeout: 8000 });
  log('PASS: "Jump to latest" appears after a real wheel scroll on an idle terminal ✓');

  const seeThrough = await pill.evaluate((el) => {
    const [, , , alpha = 1] = getComputedStyle(el)
      .backgroundColor.match(/[\d.]+/g)
      .map(Number);
    return alpha < 1 || Number(getComputedStyle(el).opacity) < 1;
  });
  assert(!seeThrough, 'terminal output should not show through "Jump to latest"');
  log('PASS: its background is opaque ✓');

  await pill.click({ force: true });
  const pinned = await page
    .waitForFunction(
      (id) => {
        const buf = window.__terms[id].buffer.active;
        return buf.viewportY >= buf.baseY;
      },
      sid,
      { timeout: 8000 },
    )
    .then(() => true)
    .catch(() => false);
  assert(pinned, '"Jump to latest" should pin the viewport to the newest output');
  await pill.waitFor({ state: 'detached', timeout: 8000 });
  log('PASS: clicking it returns to the bottom and the control hides itself ✓');

  // The fix is re-arming follow-mode, not a one-shot jump: it must STAY at the bottom while
  // new output arrives.
  const againLoop =
    process.platform === 'win32'
      ? 'for /L %i in (1,1,2000) do @echo conduit-follow-again %i\r'
      : 'for i in $(seq 1 2000); do echo conduit-follow-again $i; done\r';
  await page.evaluate(
    ({ id, data }) => window.agentDeck.post({ type: 'term:input', sessionId: id, data }),
    { id: sid, data: againLoop },
  );
  await waitPrinted('conduit-follow-again 2000');
  assert(await atBottom(), 'follow-mode should stay armed as more output arrives');
  log('PASS: follow-mode stays armed ✓');

  log('all assertions passed ✓');
  await closeApp(app, page);
  await finishScenario(0);
} catch (err) {
  console.error('[terminal-follow] FAIL', err);
  if (launched) await closeApp(launched.app, launched.page).catch(() => {});
  await finishScenario(1);
}
