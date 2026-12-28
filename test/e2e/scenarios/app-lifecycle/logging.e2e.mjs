/**
 * Logging Slice A + B — real-runtime FS-boundary smoke.
 *
 * Drives the REAL app (CONDUIT_E2E=1 → the host logger writes to a temp logs dir under
 * os.tmpdir(), never real userData). Asserts:
 *   Slice A
 *   (a) a well-formed JSONL record is written to the active log file, and the
 *       session spawn lands in the server's own `<userData>/server.log`;
 *   (b) a renderer-injected record carrying a sensitive key is persisted MASKED, and so is the
 *       server's record of a folder whose name has a token's shape;
 *   (c) the `revealLogs` IPC opens the userData folder — the parent of logs/ and server.log
 *       (shell.openPath spy).
 *   Slice B
 *   (d) a renderer `log.<level>(scope, msg)` call lands as a JSONL record with that level+scope;
 *   (e) `copyDiagnostics` writes a bundle (version header, errors, app and server logs) and
 *       reveals it (shell.showItemInFolder spy);
 *   (f) `readLogTail` returns recent lines;
 *   (g) real wheel turns over a terminal add no info record to the app's log;
 *   (h) opening a file by a click leaves a record of how long it took, without its name;
 *   (i) a rejection nothing handles in the main process leaves a FATAL record, and the app lives.
 *
 * Windows only (matches the rest of the suite).
 */

import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  assert,
  assertCall,
  clearSpyCalls,
  evaluateMain,
  finishScenario,
  getSpyCalls,
  launchApp,
  makeLog,
  openSession,
  spyMain,
  tapBridge,
  windowsOnlyScenario,
} from '../../harness.mjs';

await windowsOnlyScenario('logging', 'cmd.exe shell session');

const log = makeLog('logging');
// Must match electron/logger.ts CONDUIT_E2E branch.
const LOGS_DIR = join(tmpdir(), 'conduit-e2e-logs');

let probeSeq = 0;
/**
 * Waits until the node-side `check` (disk, main-process spy) turns truthy, by exposing it to the
 * page and polling it from waitForFunction: the state it watches is written by the host, outside
 * the page's reach.
 */
async function waitForHost(page, check, what, timeout = 10_000) {
  const name = `__hostProbe${++probeSeq}`;
  await page.exposeFunction(name, async () => !!(await check()));
  try {
    await page.waitForFunction((n) => window[n](), name, { timeout, polling: 50 });
  } catch (error) {
    if (error.name !== 'TimeoutError') throw error;
    assert(false, `timed out waiting for ${what}`);
  }
}

// The log folder is shared by the scenarios on a machine, so only this run's records count.
const startedAt = Date.now();
// Built from parts so the repository's secret scan doesn't read it as real.
const FAKE_TOKEN = `ghp_${'a1B2c3D4'.repeat(4)}`;

/** This run's records from the active conduit.log and the rolled files, oldest first. */
function readRecords() {
  return readdirSync(LOGS_DIR)
    .filter((f) => f.startsWith('conduit') && f.endsWith('.log'))
    .sort()
    .flatMap((f) => readFileSync(join(LOGS_DIR, f), 'utf8').split('\n'))
    .filter(Boolean)
    .map((l) => JSON.parse(l))
    .filter((r) => Date.parse(r.time) >= startedAt);
}

/** The server's own log: spawns are the server's (C2), written once the app pushes its level. */
const readServerRecords = (userDataDir) => {
  const file = join(userDataDir, 'server.log');
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l));
};

function assertRecord(r, service) {
  for (const field of ['time', 'severity', 'event', 'message', 'scope', 'version', 'instance'])
    assert(typeof r[field] === 'string', `${service} record missing ${field}`);
  assert(r.service === service, `expected a ${service} record, got ${r.service}`);
}

let launched;
try {
  launched = await launchApp();
  const { app, page } = launched;

  await spyMain(app, [{ api: 'openPath' }, { api: 'showItemInFolder' }]);
  await tapBridge(page);
  await page.evaluate(() => {
    window.__terms = {};
  });

  // Spawn a session → the server logs an info `pty spawn` record at the level the app pushed.
  // Use a tiny throwaway dir (not the huge REPO) so teardown's project/git watchers stay cheap.
  const workDir = mkdtempSync(join(tmpdir(), `conduit-logwork-${FAKE_TOKEN}-`));
  const sid = await openSession(page, { path: workDir.replace(/\\/g, '/'), agentId: 'shell:cmd' });

  // Inject a renderer→host log record with a sensitive key to prove redaction.
  await page.evaluate(() =>
    window.agentDeck.post({
      type: 'log',
      level: 'info',
      scope: 'e2e',
      message: 'redaction-probe',
      data: { token: 'super-secret-value', path: 'G:/awby/projects/conduit' },
    }),
  );
  await waitForHost(
    page,
    () => readRecords().some((r) => r.message === 'redaction-probe'),
    'the redaction probe on disk',
  );

  const records = readRecords();
  log(`read ${records.length} JSONL record(s) from ${LOGS_DIR}`);
  assert(records.length > 0, 'expected at least one JSONL record in the active log file');

  // (a) well-formed: every record parses and carries the required fields.
  for (const r of records) {
    assertRecord(r, 'conduit-app');
  }
  // By session: the app opens one of its own at launch, in another folder.
  const findSpawn = () =>
    readServerRecords(launched.userDataDir).find(
      (r) => r.event === 'pty.spawn' && r.severity === 'INFO' && r.attributes.sessionId === sid,
    );
  await waitForHost(page, findSpawn, 'the pty/spawn record of the opened session in server.log');
  const spawn = findSpawn();
  const serverRecords = readServerRecords(launched.userDataDir);
  for (const r of serverRecords) {
    assertRecord(r, 'conduit-server');
  }
  log('PASS: well-formed JSONL, pty/spawn record in server.log ✓');
  assert(
    spawn.attributes.cwd.includes('conduit-logwork-[redacted]'),
    `the token in the folder name must be hidden, got: ${spawn.attributes.cwd}`,
  );
  assert(
    !readFileSync(join(launched.userDataDir, 'server.log'), 'utf8').includes(FAKE_TOKEN),
    'the token must appear nowhere in server.log',
  );
  log('PASS: a token in a folder name is hidden in server.log ✓');

  // (b) redaction: the probe record persisted with the token masked, path intact.
  const probe = records.find((r) => r.event === 'e2e.redaction-probe');
  assert(probe, 'expected the renderer-injected probe record');
  const { token, path } = probe.attributes;
  assert(token === '[redacted]', `token must be redacted, got: ${token}`);
  assert(path === 'G:/awby/projects/conduit', 'path (repo data) must be kept intact');
  log('PASS: sensitive key redacted, path preserved ✓');

  // (c) revealLogs opens userData — the one folder holding both logs/ and the server's
  // server.log (the e2e app log is redirected to temp, so server.log is the observable child).
  await clearSpyCalls(app);
  await page.evaluate(() => window.agentDeck.revealLogs());
  await waitForHost(
    page,
    async () => (await getSpyCalls(app)).some((c) => c.api === 'openPath'),
    'revealLogs to call openPath',
  );
  const calls = await getSpyCalls(app);
  const samePath = (a, b) => resolve(String(a)).toLowerCase() === resolve(String(b)).toLowerCase();
  assertCall(
    calls,
    'openPath',
    (c) => samePath(c.args[0], launched.userDataDir) && existsSync(join(c.args[0], 'server.log')),
  );
  log('PASS: revealLogs → shell.openPath(userData containing server.log) ✓');

  // ── Slice B ──────────────────────────────────────────────────────────────

  // (d) renderer log.<level> parity: a typed call lands as a JSONL record with the right
  // level+scope (proves webview/log.ts → the `log` channel → the host's single disk writer).
  await page.waitForFunction(() => !!window.__conduitLog, null, { timeout: 10000 });
  await page.evaluate(() =>
    window.__conduitLog.warn('e2e-renderer', 'parity-probe', { kept: 'ok' }),
  );
  await waitForHost(
    page,
    () => readRecords().some((r) => r.event === 'e2e-renderer.parity-probe'),
    'the renderer parity record on disk',
  );
  const afterParity = readRecords();
  const parity = afterParity.find(
    (r) => r.event === 'e2e-renderer.parity-probe' && r.severity === 'WARN',
  );
  assert(parity, 'expected a renderer log.warn record with scope e2e-renderer / level warn');
  assert(parity.attributes?.kept === 'ok', 'renderer log data should round-trip');
  log('PASS: renderer log.<level> parity record on disk ✓');

  // (e) copyDiagnostics: writes a bundle (version header + log content) and reveals it.
  await clearSpyCalls(app);
  const bundlePath = await page.evaluate(() => window.agentDeck.copyDiagnostics());
  await waitForHost(
    page,
    async () => (await getSpyCalls(app)).some((c) => c.api === 'showItemInFolder'),
    'copyDiagnostics to reveal the bundle',
  );
  assert(
    typeof bundlePath === 'string' && bundlePath.length > 0,
    'copyDiagnostics returned no path',
  );
  const bundle = readFileSync(bundlePath, 'utf8');
  assert(bundle.includes('=== Conduit diagnostics ==='), 'bundle missing the version header');
  assert(/app:\s+\d/.test(bundle), 'bundle header missing an app version');
  assert(bundle.includes('parity-probe'), 'bundle missing recent log content');
  const serverSection = bundle.split('=== server.log ===')[1];
  assert(serverSection !== undefined, 'bundle missing the server.log section');
  assert(
    serverSection.includes('"event":"pty.spawn"'),
    'bundle server.log section missing the pty/spawn record',
  );
  const diagCalls = await getSpyCalls(app);
  assertCall(diagCalls, 'showItemInFolder', (c) =>
    String(c.args[0]).includes('conduit-diagnostics-'),
  );
  log('PASS: copyDiagnostics → bundle (header + logs + server.log) + shell.showItemInFolder ✓');

  // (f) readLogTail: returns recent lines (not off, with content).
  const tail = await page.evaluate(() => window.agentDeck.readLogTail(100));
  assert(tail && tail.off === false, 'readLogTail should report logging on');
  assert(
    typeof tail.tail === 'string' && tail.tail.includes('parity-probe'),
    'tail missing recent content',
  );
  log('PASS: readLogTail returns recent lines ✓');

  // (g) scrolling writes nothing. The wheel needs scrollback to move through.
  await page.evaluate(
    ({ id }) =>
      window.agentDeck.post({
        type: 'term:input',
        sessionId: id,
        data: 'for /L %i in (1,1,500) do @echo conduit-log-line %i\r',
      }),
    { id: sid },
  );
  await page.waitForFunction((id) => (window.__terms[id]?.buffer.active.baseY ?? 0) > 400, sid, {
    timeout: 30000,
  });
  const viewportY = () => page.evaluate((id) => window.__terms[id].buffer.active.viewportY, sid);
  // A probe on each side: records reach the disk in the order the renderer sends them.
  const probeOnDisk = async (msg) => {
    await page.evaluate((m) => window.__conduitLog.info('e2e-scroll', m), msg);
    await waitForHost(
      page,
      () => readRecords().some((r) => r.message === msg),
      `the ${msg} record`,
    );
  };
  await probeOnDisk('before-scroll');
  const box = await page
    .locator(`.termhost[data-sessionid="${sid}"] .xterm-viewport`)
    .boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  for (const delta of [...Array(10).fill(-120), ...Array(10).fill(120)]) {
    const was = await viewportY();
    await page.mouse.wheel(0, delta);
    await page.waitForFunction(
      ([id, y]) => window.__terms[id].buffer.active.viewportY !== y,
      [sid, was],
      { timeout: 8000 },
    );
  }
  await probeOnDisk('after-scroll');
  const all = readRecords();
  const added = all
    .slice(
      all.findIndex((r) => r.message === 'before-scroll') + 1,
      all.findIndex((r) => r.message === 'after-scroll'),
    )
    .filter((r) => r.severity === 'INFO');
  assert(added.length === 0, `scrolling added records: ${JSON.stringify(added)}`);
  log('PASS: real wheel turns add no info record ✓');

  // (h) a real click on a file in the tree. After (g): its tab covers the terminal.
  const marker = 'load-marker';
  writeFileSync(join(workDir, `${marker}.md`), '# Opened\n');
  await page
    .locator('.filerow', { hasText: `${marker}.md` })
    .first()
    .click({ timeout: 15000 });
  const findOpened = () =>
    readRecords().find((r) => r.event === 'load.opened' && r.attributes.kind === 'markdown');
  await waitForHost(page, findOpened, 'the record of the opened file');
  const opened = findOpened();
  const { where, bytes, readMs, restMs, drawMs, durationMs } = opened.attributes;
  assert(where === 'here' && bytes === 9, `wrong record: ${JSON.stringify(opened.attributes)}`);
  for (const ms of [readMs, restMs, drawMs, durationMs])
    assert(ms >= 0 && ms < 120_000, `not a duration: ${JSON.stringify(opened.attributes)}`);
  assert(/^[0-9a-f]{32}$/.test(opened.trace_id), 'the record must have the trace id of the read');
  const loadLines = [...readRecords(), ...readServerRecords(launched.userDataDir)].filter(
    (r) => r.scope === 'load',
  );
  assert(!JSON.stringify(loadLines).includes(marker), 'a load record must not name the file');
  log('PASS: opening a file is recorded, without its name ✓');

  // (i) thrown from a timer, so that nothing of the test's own call is there to handle it.
  await evaluateMain(app, () => {
    setTimeout(() => Promise.reject(new TypeError('e2e-unhandled-text')), 0);
  });
  const findCrash = () =>
    readRecords().find((r) => r.severity === 'FATAL' && r.error?.type === 'TypeError');
  await waitForHost(page, findCrash, 'the record of the unhandled rejection');
  assert(
    !JSON.stringify(findCrash()).includes('e2e-unhandled-text'),
    'the record must not hold the text of the error',
  );
  await probeOnDisk('after-rejection');
  log('PASS: an unhandled rejection is recorded and the app goes on ✓');

  await launched.cleanup();
  log('PASS ✓ logging Slice A + B: all assertions passed');
  await finishScenario(0);
} catch (e) {
  const isAssertion = e?.name === 'AssertionError';
  if (isAssertion) {
    console.log('[logging] FAIL ✗', e.message);
    await finishScenario(1);
  }
  console.error('[logging] ERROR:', e?.message || e);
  try {
    await launched?.cleanup();
  } catch {
    /* ignore */
  }
  await finishScenario(2);
}
