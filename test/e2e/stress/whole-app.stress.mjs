/**
 * Whole-app stress — two parts:
 *   1. Probe self-check: an idle window reads smooth frames; a deliberately main-thread-blocking
 *      window reads inflated gaps + long tasks. Proves the probe actually detects jank (otherwise
 *      every other scenario's green numbers would be meaningless).
 *   2. Combined contention: a terminal firehose over a file-heavy project, measuring frames under the
 *      flood.
 *
 * Invariants (fail the lane): the probe distinguishes busy from idle; the app stays functional
 * (the terminal still echoes a marker after the combined load).
 */

import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  assertInvariant,
  emitReport,
  makeManyFiles,
  openSession,
  runStress,
  startPerf,
  stopPerf,
  waitForShellReady,
} from './harness-stress.mjs';

runStress('whole-app', async ({ page, log }) => {
  // ── Part 1: probe self-check ────────────────────────────────────────────────
  await startPerf(page, 'idle');
  await page.waitForTimeout(1500);
  const idle = await stopPerf(page);

  await startPerf(page, 'busy');
  // Four ~250ms main-thread blocks (each a long task), with brief gaps so the rAF loop can record
  // the stalls between them.
  await page.evaluate(
    () =>
      new Promise((resolve) => {
        let bursts = 0;
        const burst = () => {
          const t = performance.now();
          while (performance.now() - t < 250) {
            /* block the main thread */
          }
          if (++bursts < 4) setTimeout(burst, 40);
          else resolve();
        };
        setTimeout(burst, 40);
      }),
  );
  const busy = await stopPerf(page);
  log(
    `self-check idle block=${idle.lag.totalMs}ms busy block=${busy.lag.totalMs}ms ` +
      `busy stalls=${busy.lag.stalls}`,
  );

  // INVARIANT: the probe's main-thread-lag metric detects the deliberate jank (this is what makes
  // every other scenario's block numbers trustworthy). ~1000ms of blocking should dwarf idle.
  assertInvariant(
    busy.lag.totalMs > idle.lag.totalMs + 400,
    `probe should detect jank: busy block ${busy.lag.totalMs}ms not clearly > idle ${idle.lag.totalMs}ms`,
  );
  assertInvariant(
    busy.lag.stalls >= 3,
    `busy window should register main-thread stalls, got ${busy.lag.stalls}`,
  );

  // ── Part 2: combined contention ─────────────────────────────────────────────
  // Open a file-heavy project first, then flood its terminal.
  const root = mkdtempSync(join(tmpdir(), 'conduit-whole-app-'));
  makeManyFiles(join(root, 'many'), 3000);
  const sid = await openSession(page, { path: root });
  await waitForShellReady(page, sid);

  // Flood the terminal in the background.
  await page.evaluate(
    (s) =>
      window.agentDeck.post({
        type: 'term:input',
        sessionId: s,
        data: 'for /L %i in (1,1,100000) do @echo WHOLEAPP_%i_AAAAAAAAAAAAAAAAAAAA\r',
      }),
    sid,
  );

  await startPerf(page, 'whole-app');
  await page.waitForTimeout(2000);
  const report = await stopPerf(page);

  // Stop the firehose and confirm the app is still functional.
  await page.evaluate(
    (s) => window.agentDeck.post({ type: 'term:input', sessionId: s, data: '\x03' }),
    sid,
  );
  await page.waitForTimeout(1000);
  await page.evaluate((s) => {
    window.__cap = '';
    window.agentDeck.post({ type: 'term:input', sessionId: s, data: 'echo WHOLEAPP_OK_5551\r' });
  }, sid);
  const alive = await page
    .waitForFunction(() => (window.__cap || '').includes('WHOLEAPP_OK_5551'), null, {
      timeout: 20000,
    })
    .then(() => true)
    .catch(() => false);
  log(`combined-load recovery marker seen=${alive}`);
  assertInvariant(alive, 'app should stay functional under combined load (terminal recovered)');

  emitReport('whole-app-idle', idle);
  emitReport('whole-app-busy', busy);
  emitReport('whole-app', report, { alive });
});
