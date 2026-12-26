/**
 * New session dialog, starting guards and prefill (mf-new-session spec §7, §4): Enter held while
 * the host answers at once starts one session.
 *
 * exit 0 pass/SKIP · 1 assertion failed · 2 infra error
 */

import { assert, phase, pollUntil } from '../../harness.mjs';
import {
  browseAdd,
  clearFolders,
  hostMsgs,
  launchTapped,
  openDialog,
  pick,
  runNewSession,
  waitPreview,
} from '../../helpers/new-session-folders-helpers.mjs';

await runNewSession('new-session-folders-enter', async ({ fx, log, launch }) => {
  const { A } = fx;
  const { app, page } = await launchTapped(launch);

  phase('Enter held');
  // The reply lands before the dialog unmounts; a repeat in that gap started a second session
  // (Re-QA F1). The earlier double-start check held the reply, so it could not see this.
  await openDialog(page);
  await clearFolders(page);
  await browseAdd(app, page, [A]);
  await pick(page, 'Claude Code');
  await waitPreview(page, `${A}> claude`);
  const heldSessions = await page.evaluate(() => window.__sessions.length);
  const heldOpens = (await hostMsgs(app)).filter((t) => t === 'openRepo').length;
  await page.focus('.modal.ns');
  for (let i = 0; i < 6; i++) await page.keyboard.press('Enter');
  await page.locator('.modal.ns').first().waitFor({ state: 'detached', timeout: 10000 });
  assert(
    await pollUntil(
      async () =>
        (await hostMsgs(app)).filter((t) => t === 'openRepo').length >= heldOpens + 1 &&
        (await page.evaluate(() => window.__sessions.length)) >= heldSessions + 1,
      5000,
    ),
    'the requested session must appear',
  );
  assert(
    !(await pollUntil(
      async () =>
        (await hostMsgs(app)).filter((t) => t === 'openRepo').length > heldOpens + 1 ||
        (await page.evaluate(() => window.__sessions.length)) > heldSessions + 1,
      1500,
    )),
    'held Enter must not start another session',
  );
  const heldOpensAfter = (await hostMsgs(app)).filter((t) => t === 'openRepo').length;
  assert(
    heldOpensAfter - heldOpens === 1,
    `six Enters post exactly one openRepo (got ${heldOpensAfter - heldOpens})`,
  );
  const heldSessionsAfter = await page.evaluate(() => window.__sessions.length);
  assert(
    heldSessionsAfter - heldSessions === 1,
    `and create exactly one session (got ${heldSessionsAfter - heldSessions})`,
  );
  log('Enter held with an immediate reply: one openRepo, one session ✓ (spec §4)');
});
