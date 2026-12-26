/**
 * Files live in the engine, so an open file has to survive it. The engine is killed while a file is
 * open and the file changes meanwhile, when nothing watches it. Once the engine is back:
 *   - the tab shows the text from disk, which only reading it again can do;
 *   - a later change shows up too, so the file is watched again;
 *   - typing and saving works.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { c2Auth } from '../../c2-auth.mjs';
import { C2 } from '../../c2-peer.mjs';
import {
  assert,
  fixtureMkdtemp,
  openSession,
  phase,
  pollUntil,
  runScenario,
  showRightView,
} from '../../harness.mjs';
import { SERVER_PROTOCOL_GENERATION, teardownNames } from '../../harness-server-teardown.mjs';
import { APP_VERSION } from '../../helpers/auto-resume-helpers.mjs';
import { openFile, typeAtStart, waitForModel } from '../../helpers/auto-save-helpers.mjs';

/** Null while no engine answers. */
async function enginePid(userDataDir) {
  let c2 = null;
  try {
    c2 = await C2.open(teardownNames(userDataDir, process.platform, tmpdir()).serverEndpoint);
    const hello = await c2.call('hello', {
      appVersion: APP_VERSION,
      generation: SERVER_PROTOCOL_GENERATION,
      auth: c2Auth(userDataDir),
    });
    return hello.pid;
  } catch {
    return null;
  } finally {
    c2?.close();
  }
}

await runScenario('engine-restart-files', async ({ page, userDataDir, log }) => {
  const root = fixtureMkdtemp('conduit-engine-files-');
  const file = join(root, 'open.ts');
  writeFileSync(file, 'one\n');
  await openSession(page, { path: root });
  await showRightView(page, 'files');
  await openFile(page, 'open.ts');
  await waitForModel(page, 'open.ts', 'one\n');

  phase('the engine dies');
  const first = await enginePid(userDataDir);
  assert(first, 'no engine answered');
  process.kill(first, 'SIGKILL');
  writeFileSync(file, 'two\n');
  let second = null;
  const back = await pollUntil(async () => {
    second = await enginePid(userDataDir);
    return second !== null && second !== first;
  }, 60_000);
  assert(back, 'the engine did not come back');
  log(`engine ${first} was replaced by ${second}`);

  phase('the open file');
  await waitForModel(page, 'open.ts', 'two\n');
  log('the change nobody watched is shown ✓');
  writeFileSync(file, 'three\n');
  await waitForModel(page, 'open.ts', 'three\n');
  log('the file is watched again ✓');
  await typeAtStart(page, 'x');
  await page.keyboard.press('Control+S');
  assert(
    await pollUntil(() => readFileSync(file, 'utf8') === 'xthree\n', 10_000),
    `the save did not land: ${JSON.stringify(readFileSync(file, 'utf8'))}`,
  );
  log('typing and saving works ✓');
});
