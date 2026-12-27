/**
 * Whether a built app opens as a person would find it: its start screen, a terminal that answers, and no
 * error nobody handled. Every Preview has to pass it on each system before it is published
 * (docs/specs/2026-12-26-preview-and-stable.md §4). Scenarios run the unpackaged app, so they can't tell.
 *   CONDUIT_E2E=1 CONDUIT_E2E_PACKAGED_APP=<installed app> node test/e2e/packaged-opens.mjs <version>
 */
import { existsSync, mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  assert,
  captureFailure,
  evaluateMain,
  finishScenario,
  launchApp,
  makeLog,
  openSession,
  typeLine,
  waitForOutput,
  waitForShellPrompt,
} from './harness.mjs';

const LIMIT_MS = 60_000;
const log = makeLog('packaged-opens');
const expected = process.argv[2];

/** Under CONDUIT_E2E every app on the machine logs here, so only what this one wrote since `from` counts. */
function unhandled(from, errors) {
  const dir = join(tmpdir(), 'conduit-e2e-logs');
  const lines = existsSync(dir)
    ? readdirSync(dir).flatMap((file) => readFileSync(join(dir, file), 'utf8').split('\n'))
    : [];
  const logged = lines.filter((line) => {
    if (!/unhandled rejection|uncaught/i.test(line)) return false;
    try {
      return JSON.parse(line).ts >= from;
    } catch {
      return true;
    }
  });
  return [...logged, ...errors];
}

async function opens() {
  assert(process.env.CONDUIT_E2E_PACKAGED_APP, 'Set CONDUIT_E2E_PACKAGED_APP to the installed app');
  assert(expected, 'Give the version that the app must have');
  const from = Date.now();
  const { app, page, cleanup } = await launchApp();
  const errors = [];
  page.on('pageerror', (error) => errors.push(String(error)));
  try {
    const version = await evaluateMain(app, ({ app: running }) =>
      running.isPackaged ? running.getVersion() : 'not packaged',
    );
    assert(version === expected, `This is ${version}, not ${expected}`);
    await page.getByRole('button', { name: 'Start an agent' }).waitFor({ timeout: 30_000 });
    log('the start screen shows');
    const session = await openSession(page, { path: mkdtempSync(join(tmpdir(), 'opens-')) });
    await waitForShellPrompt(page, session);
    await typeLine(page, session, 'echo conduit-answers');
    await waitForOutput(page, session, 'conduit-answers', 1);
    log('a terminal answers');
    const found = unhandled(from, errors);
    assert(found.length === 0, `Errors nobody handled:\n${found.join('\n')}`);
    const took = Date.now() - from;
    assert(took < LIMIT_MS, `It took ${Math.round(took / 1000)} s`);
    log(`PASS ✓ ${version} in ${(took / 1000).toFixed(1)} s`);
  } catch (error) {
    await captureFailure();
    throw error;
  } finally {
    await cleanup();
  }
}

let code = 0;
try {
  await opens();
} catch (error) {
  log('FAIL ✗', error.message);
  code = 1;
}
await finishScenario(code);
