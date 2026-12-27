/**
 * open-with — Explorer "Open externally" / "Open with…" (LITE)
 *
 * "Open externally" → assert shell.openPath(file) was called (default-app open).
 * This proves the shared menu → IPC → host wiring via the recordable openPath spy.
 *
 * The "Open with…" win32 chooser spawns rundll32 OpenAs_RunDLL — a NATIVE dialog the
 * smoke harness can't drive — so it is needs-human-smoke (see the spec). The pure
 * command builder is unit-tested in apps/desktop/main/workbench/open-with.test.ts.
 *
 * Uses main-process spy so no OS window actually opens. Windows only.
 */

import { join } from 'node:path';
import {
  assert,
  assertCall,
  clearSpyCalls,
  finishScenario,
  getSpyCalls,
  launchApp,
  makeLog,
  openSession,
  pollUntil,
  spyMain,
  tapBridge,
  windowsOnlyScenario,
} from '../../harness.mjs';
import { sampleProject } from '../../helpers/sample-project.mjs';

const project = sampleProject();

await windowsOnlyScenario('open-with', 'Windows OpenAs chooser (rundll32)');

const log = makeLog('open-with');

const DIR_PATH = project.replace(/\\/g, '/');
const FILE_PATH = join(project, 'package.json').replace(/\\/g, '/');

let launched;
try {
  launched = await launchApp();
  const { app, page } = launched;

  await spyMain(app, [{ api: 'openPath' }]);
  await tapBridge(page);
  await openSession(page, { path: DIR_PATH, agentId: 'shell:cmd' });

  // "Open externally" → shell.openPath(file) (default app).
  await clearSpyCalls(app);
  await page.evaluate(
    (p) => window.agentDeck.post({ type: 'openExternalPath', path: p }),
    FILE_PATH,
  );
  assert(
    await pollUntil(
      async () =>
        (await getSpyCalls(app)).some((c) => c.api === 'openPath' && c.args[0] === FILE_PATH),
      5000,
    ),
    'openPath was not called',
  );
  assert(
    !(await pollUntil(
      async () => (await getSpyCalls(app)).filter((c) => c.api === 'openPath').length > 1,
      500,
    )),
    'duplicate openPath call',
  );
  const calls = await getSpyCalls(app);
  log(
    'calls after openExternalPath:',
    JSON.stringify(calls.map((c) => ({ api: c.api, args: c.args }))),
  );

  assertCall(calls, 'openPath', (c) => c.args[0] === FILE_PATH);
  assert(calls.filter((c) => c.api === 'openPath').length === 1, 'exactly one openPath call');
  log('PASS: shell.openPath called for "Open externally" ✓');

  await launched.cleanup();
  log('PASS ✓ open-with: all driveable assertions passed (chooser dialog = needs-human-smoke)');
  await finishScenario(0);
} catch (e) {
  const isAssertion = e?.name === 'AssertionError';
  if (isAssertion) {
    console.log('[open-with] FAIL ✗', e.message);
    await finishScenario(1);
  }
  console.error('[open-with] ERROR:', e?.message || e);
  try {
    await launched?.cleanup();
  } catch {
    /* ignore */
  }
  await finishScenario(2);
}
