/**
 * A real installed, signed Mac app takes a real update (mac-app spec, acceptance criteria 1 and 2).
 * .github/workflows/mac-update.yml builds "Conduit Test" three times with throwaway certificates:
 * the old version, the new one by the same identity, and the new one by another identity.
 *
 * It installs into /Applications and uses that app's normal profile, so it runs only on CI.
 *   node test/e2e/mac-signed-update.mjs --old <dir> --new <dir> --foreign <dir> --artifacts <dir>
 */
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { checkSignedApp, leafSha256, run } from '../../apps/desktop/packaging/mac-signature.mjs';
import {
  APP,
  appLog,
  attach,
  bundleVersion,
  isAlive,
  mainPids,
  openInstalledApp,
  PROFILE,
  serveFeed,
  waitFor,
} from './mac-installed-app.mjs';

const OLD = '1.0.0';
const NEW = '1.0.1';
const FEED_PORT = 8123;
// The download is a whole app, and macOS then unpacks it and checks every file in it.
const UPDATE_MS = 180_000;

const { values: dirs } = parseArgs({
  options: {
    old: { type: 'string' },
    new: { type: 'string' },
    foreign: { type: 'string' },
    artifacts: { type: 'string' },
  },
});

const started = Date.now();
const step = (text) =>
  console.log(`[${((Date.now() - started) / 1000).toFixed(1).padStart(6)}s] ${text}`);

const builtApp = (dir) => join(dir, 'mac-arm64/Conduit Test.app');
const signer = (app) => leafSha256(app, run);
const updaterEvents = (since) =>
  appLog().filter((record) => record.scope === 'updater' && Date.parse(record.time) >= since);
const has = (events, msg) => events.some((event) => event.message === msg);

function checkInputs() {
  assert.ok(process.env.CI, 'This test installs an app into /Applications, so it runs only on CI');
  assert.equal(process.platform, 'darwin', 'This test needs a Mac');
  for (const name of ['old', 'new', 'foreign', 'artifacts']) assert.ok(dirs[name], `--${name}`);
  assert.ok(!existsSync(APP), `${APP} is already installed`);
  assert.ok(!existsSync(PROFILE), `${PROFILE} already exists`);
  // `open` would only bring that copy forward.
  assert.deepEqual(mainPids(), [], `${APP} is already running`);
  const identity = signer(builtApp(dirs.old));
  // Without these two, the refusal or the update below would prove nothing.
  assert.equal(signer(builtApp(dirs.new)), identity, 'the new version has the old one’s identity');
  assert.notEqual(signer(builtApp(dirs.foreign)), identity, 'the foreign build has another one');
  return identity;
}

function install(dir) {
  const zip = readdirSync(dir).find((file) => file.endsWith('.zip'));
  execFileSync('ditto', ['-x', '-k', join(dir, zip), '/Applications']);
}

async function quit(app) {
  await app.inMain(({ app: electronApp }) => setImmediate(() => electronApp.quit()));
  await confirmQuit(app);
  await waitFor('the app to quit', () => mainPids().length === 0);
}

/** The shell is still running, so Conduit asks before a quit and before an update. */
async function confirmQuit(app) {
  const primary = '.confirm .confirm__actions .btn:last-child';
  await waitFor('Conduit to ask about the running session', () =>
    app.inPage((query) => Boolean(document.querySelector(query)), primary),
  );
  step(
    `it asks: ${JSON.stringify(await app.inPage(() => document.querySelector('.confirm').innerText))}`,
  );
  await app.click(primary);
  await app.detach();
}

async function refusesForeignUpdate({ feed, identity, folder }) {
  const since = Date.now();
  feed.dir = dirs.foreign;
  const app = await openInstalledApp();
  assert.equal(await app.version(), OLD);
  const sessionId = await app.openShell(folder);
  const shell = await app.shellPid(sessionId, 'FIRST');
  step(`${OLD} runs as ${app.pid}, with shell ${shell}`);

  await waitFor(
    'the update to be refused',
    async () => (await app.card())?.state === 'refused',
    UPDATE_MS,
  );
  const card = await app.card();
  step(`card: ${JSON.stringify(card.text)}`);
  assert.match(card.text, /macOS refused the update to v1\.0\.1/);
  await app.screenshot(join(dirs.artifacts, 'refused.png'));

  const events = updaterEvents(since);
  // Refused by macOS's signature check, not by a failed download.
  assert.ok(has(events, 'downloaded'), 'the foreign update was downloaded');
  assert.ok(has(events, 'refused'), 'macOS refused it');
  assert.ok(!has(events, 'accepted'), 'macOS never accepted it');
  assert.ok(!(await app.statuses()).includes('ready'), 'no window was told it is ready');
  assert.equal(await app.shellPid(sessionId, 'REFUSED'), shell, 'the old app still works');

  await quit(app);
  // A quit is what installs an accepted update, so the bundle says nothing before it.
  assert.equal(bundleVersion(), OLD);
  checkSignedApp({ app: APP, sha256: identity, run });
  assert.ok(isAlive(shell), 'the shell outlives the window');
  step('the old version is still installed, and intact');
  return { sessionId, shell };
}

async function installsOwnUpdate({ feed, identity, sessionId, shell }) {
  const since = Date.now();
  feed.dir = dirs.new;
  const before = await openInstalledApp();
  assert.equal(await before.version(), OLD, 'the old version starts again after a refusal');
  assert.equal(await before.shellPid(sessionId, 'REOPENED'), shell);

  await waitFor(
    'the update to be ready',
    async () => (await before.card())?.state === 'ready',
    UPDATE_MS,
  );
  await before.screenshot(join(dirs.artifacts, 'ready.png'));
  assert.ok(has(updaterEvents(since), 'accepted'), '"ready" means that macOS accepted it');
  step('ready; clicking Relaunch to update');
  const clicked = Date.now();
  await before.click('[data-update-toast] .update-card__action');
  await confirmQuit(before);

  // Nothing here starts the new version: macOS's updater has to.
  const newPid = await waitFor(
    'macOS to start the new version',
    () => mainPids().find((pid) => pid !== before.pid),
    UPDATE_MS,
  );
  const after = await attach(newPid, clicked);
  step(`the new version runs as ${newPid}`);
  assert.ok(!isAlive(before.pid), 'the old app is gone');
  assert.equal(await after.version(), NEW);
  assert.equal(bundleVersion(), NEW);
  checkSignedApp({ app: APP, sha256: identity, run });

  await waitFor('the session to come back', async () =>
    (await after.sessions()).includes(sessionId),
  );
  assert.equal(await after.windowCount(), 1);
  assert.equal(await after.shellPid(sessionId, 'UPDATED'), shell, 'the same shell still answers');
  await after.screenshot(join(dirs.artifacts, 'updated.png'));
  step(`shell ${shell} survived the update`);
  await quit(after);
}

function stopBackgroundService() {
  const runtime = join(APP, 'Contents/Resources/runtime');
  if (!existsSync(runtime) || !existsSync(PROFILE)) return;
  const args = [join(runtime, 'server/main.js'), '--stop-all', '--user-data', PROFILE];
  const { status, stderr } = spawnSync(join(runtime, 'node'), args, {
    encoding: 'utf8',
    timeout: 60_000,
  });
  step(`stopped the background service: exit ${status} ${stderr.trim()}`);
}

function signal(pid, name) {
  try {
    process.kill(pid, name);
  } catch (error) {
    if (error.code !== 'ESRCH') throw error;
  }
}

async function stopApp() {
  const gone = () => mainPids().length === 0;
  for (const pid of mainPids()) signal(pid, 'SIGTERM');
  try {
    await waitFor('the app to exit', gone, 10_000);
  } catch {
    // It asks before it quits while agents run, and nobody is left to answer.
    for (const pid of mainPids()) signal(pid, 'SIGKILL');
    await waitFor('the killed app to exit', gone, 10_000);
  }
}

function printUpdaterLog() {
  if (errors.length === 0) return;
  for (const event of updaterEvents(started)) console.log(JSON.stringify(event));
}

function keepLogs() {
  const logs = join(PROFILE, 'logs');
  if (existsSync(logs)) cpSync(logs, join(dirs.artifacts, 'logs'), { recursive: true });
}

const identity = checkInputs();
mkdirSync(dirs.artifacts, { recursive: true });
const folder = realpathSync(mkdtempSync(join(tmpdir(), 'conduit-update-')));
const feed = await serveFeed(FEED_PORT);
const errors = [];
try {
  install(dirs.old);
  checkSignedApp({ app: APP, sha256: identity, run });
  step(`installed ${bundleVersion()}`);
  const session = await refusesForeignUpdate({ feed, identity, folder });
  await installsOwnUpdate({ feed, identity, ...session });
  step('PASS');
} catch (error) {
  errors.push(error);
  spawnSync('screencapture', ['-x', join(dirs.artifacts, 'desktop.png')]);
}
console.log(`feed: ${feed.requests.join(', ')}`);
for (const cleanup of [
  printUpdaterLog,
  stopApp,
  keepLogs,
  stopBackgroundService,
  () => feed.close(),
]) {
  try {
    await cleanup();
  } catch (error) {
    errors.push(error);
  }
}
for (const error of errors) console.error(error);
process.exitCode = errors.length > 0 ? 1 : 0;
