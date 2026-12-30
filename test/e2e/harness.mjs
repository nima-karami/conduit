/**
 * Shared harness for Conduit real-app Playwright-Electron smoke tests.
 *
 * Extracted from paste.e2e.mjs. All scenarios import from here; they never
 * inline launch/bridge/assertion boilerplate.
 *
 * Conventions:
 *   exit 0 — pass, or SKIP
 *   exit 1 — test assertion failed
 *   exit 2 — harness/infra error (exception before assertions ran)
 *   exit 69 — not run: this platform can't run the scenario (platform.mjs EXIT_NOT_RUN)
 */

import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { markCoverageIncomplete, startCoverage, stopCoverage } from './coverage-capture.mjs';
import {
  attemptDir,
  saveEngineLogs,
  saveHostLog,
  screenshotWindows,
  startCapture,
  stopTrace,
} from './failure-artifacts.mjs';
import { errorText } from './harness-error-text.mjs';
import { exitOnCrash } from './harness-exits.mjs';
import {
  assertOwnSession,
  hcEnv,
  listProfileProcs,
  teardownNames,
  teardownScenarioServer,
} from './harness-server-teardown.mjs';
import { onPath, resolveHcBinary } from './hc-binary.mjs';
import { killMacTree, macLeftovers } from './helpers/mac-process-helpers.mjs';
import {
  assertLaunchDraws,
  drawHiddenWindows,
  firstPicture,
  launchFramesProbe,
  stopDrawingHidden,
} from './hidden-window-frames.mjs';
import { keepThroughHc } from './keep-env.mjs';
import { loadPlaywright } from './load-playwright.mjs';
import { acquireE2eLock, setBelowNormal } from './local-guard.mjs';
import { evaluateMain, patchMain } from './main-process-patch.mjs';
import {
  defaultShellAgent,
  e2ePlatformSupported,
  notRunOutcome,
  parseSttySize,
  profileRoot,
  shellPromptPattern,
  uriPathKey,
  windowsOnlySkipMessage,
} from './platform.mjs';
import { letPointerArrive } from './pointer-arrives.mjs';
import { killTree } from './proc-table.mjs';
import { EXIT_WATCHDOG, profilePrefix, RUN_MARKER, watchdogDelayMs } from './smoke-select.mjs';

const here = fileURLToPath(new URL('.', import.meta.url));
/** Finds fixtures and `out/`. As a session folder use `sampleProject()`, or `checkoutFolder()`. */
export const REPO = join(here, '..', '..');

/**
 * This repository as a folder to open. It ties the scenario's result to every file in the tree, so
 * use it only when nothing smaller shows the behaviour (docs/plans/2026-12-26-reliable-tests.plan.md,
 * "Scenario key").
 */
export function checkoutFolder() {
  return REPO;
}

export {
  defaultShellAgent,
  e2ePlatformSupported,
  evaluateMain,
  loadPlaywright,
  parseSttySize,
  shellPromptPattern,
};

const require = createRequire(import.meta.url);

// ──────────────────────────────────────────────────────────────────────────────
// Logging
// ──────────────────────────────────────────────────────────────────────────────

/**
 * Prefix-tagged log. Pass a tag (the scenario name) when constructing helpers;
 * bare `log` is available for quick use.
 */
export function makeLog(tag) {
  return (...a) => console.log(`[${tag}]`, ...a);
}
export const log = makeLog('harness');

// ──────────────────────────────────────────────────────────────────────────────
// App launch / cleanup
// ──────────────────────────────────────────────────────────────────────────────

/** How long the polite quit path gets before cleanup force-kills the Electron tree. */
const CLEANUP_GRACE_MS = 15000;

/** Captured at launch: Playwright's `app.process()` throws once the app has closed. */
const appProcess = new WeakMap();

/**
 * Force-terminate an Electron app's whole process tree. Playwright's `app.close()` only
 * resolves once the app exits of its own accord, so a wedged host needs the OS. `taskkill /T`
 * takes the renderer/GPU children with it; without `/T` they outlive the main process. Linux has
 * no such flag, so the children are collected from /proc first (proc-table.mjs); macOS uses `ps`.
 */
function killAppTree(app) {
  const pid = appProcess.get(app)?.pid;
  if (pid) killProfilePid(pid);
}

function killProfilePid(pid) {
  if (process.platform === 'linux') {
    killTree(pid);
    return;
  }
  try {
    if (process.platform === 'win32') {
      spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' });
    } else {
      killMacTree(pid);
    }
  } catch {
    /* already gone */
  }
}

/**
 * Shut an app down for good. THE only way a scenario should end an app.
 *
 * A bare `app.close()` hangs forever when the window owns a running session: the host asks the
 * renderer to confirm the quit and waits for a `quitDecision` nobody sends. That surfaces as a
 * scenario whose assertions all passed but which the runner still reports as a 210s TIMEOUT —
 * and, worse, leaves the Electron alive, holding GPU/ConPTY handles and CPU for every scenario
 * that runs after it. So: answer the guard, then close, then force-kill if that didn't land.
 */
export async function shutdownApp(app, page) {
  if (!app) return;
  await stopCoverageWithin(app);
  await stopTrace(app);
  await stopDrawingWithin(app);
  const graceful = (async () => {
    try {
      if (page) await closeApp(app, page);
    } catch {
      /* already gone */
    }
    try {
      await app.close();
    } catch {
      /* already closed */
    }
  })();
  const timer = new Promise((r) => setTimeout(r, CLEANUP_GRACE_MS));
  await Promise.race([graceful, timer]);
  if (!(await endApp(app))) throw new Error('Electron did not exit after a kill');
  await teardownServerFor(app);
}

/**
 * A server fixture may delete its profile in stop(). A failed app cleanup must keep that
 * profile owned by finishScenario and must not bypass teardown of the other fixtures.
 * @param {...{app?: {cleanup: () => Promise<void>}, server?: {userData: string, stop: () => Promise<void>}}} profiles
 */
export async function cleanupProfiles(...profiles) {
  const errors = [];
  const failed = new Set();
  const forEach = async (step) => {
    for (const profile of profiles) {
      if (failed.has(profile)) continue;
      try {
        await step(profile);
      } catch (error) {
        failed.add(profile);
        errors.push(error);
      }
    }
  };
  // A terminal of one computer can sit in another's folder, which Windows then can't remove.
  await forEach(({ app }) => app?.cleanup());
  await forEach(async ({ server }) => {
    if (server && !(await teardownProfile(server.userData))) {
      throw unverifiedTeardown(server.userData);
    }
  });
  await forEach(({ server }) => server?.stop());
  if (errors.length) {
    throw new AggregateError(errors, `Profile cleanup failed: ${errors[0]?.message ?? errors[0]}`, {
      cause: errors[0],
    });
  }
}

/** How long a force-killed Electron gets to actually leave before teardown goes on regardless. */
const EXIT_WAIT_MS = 10000;

/** @returns {Promise<boolean>} whether the app's main process has exited within `ms` */
function appExited(app, ms) {
  const proc = appProcess.get(app);
  if (!proc || proc.exitCode !== null || proc.signalCode !== null) return Promise.resolve(true);
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(false), ms);
    proc.once('exit', () => {
      clearTimeout(timer);
      resolve(true);
    });
  });
}

/**
 * Electron must be gone before its server is stopped: a live app sees its supervisor vanish and
 * starts a new one (F9), which then outlives the scenario.
 */
async function endApp(app) {
  if (await appExited(app, 0)) return true;
  killAppTree(app);
  const exited = await appExited(app, EXIT_WAIT_MS);
  if (!exited) {
    console.error(`[${scenarioName()}] app still running ${EXIT_WAIT_MS}ms after a kill`);
  }
  return exited;
}

/**
 * Stop the server and agents of an app the scenario already closed (closeApp/shutdownApp). A quit
 * leaves agents running (F4), so a relaunch whose subject is a cold restore needs this first, and
 * so does deleting a fixture dir an agent's cwd still pins.
 */
export async function stopServer(app) {
  if (!(await appExited(app, EXIT_WAIT_MS))) {
    throw new Error('stopServer: the app is still running (F9 would restart its server)');
  }
  await teardownServerFor(app);
}

/** The scenario owns a profile before Electron launches or ownHc can start its core. */
const ownedProfiles = new Set();
const appProfiles = new Map();
const launchingProfiles = new Set();
const rejectedLaunches = new Set();
const closingProfiles = new Map();
let passed = false;
const whyUnverified = new Map();
const unverifiedTeardown = (dir) =>
  new Error(
    `Could not verify teardown of ${dir}: ${whyUnverified.get(dir) ?? 'its app had not exited'}`,
  );

async function macProfileQuiet(dir) {
  if (process.platform !== 'darwin') return true;
  try {
    const left = await macLeftovers(dir, teardownNames(dir, process.platform, tmpdir()));
    if (left.length === 0) return true;
    const list = left.map((p) => `${p.pid} ${p.program}`).join(', ');
    console.error(`[${scenarioName()}] FAIL ✗ left running after teardown: ${list}`);
  } catch (e) {
    console.error(`[${scenarioName()}] FAIL ✗ could not check for leftovers:`, e?.message || e);
  }
  return false;
}

async function teardownServerFor(app) {
  const dir = appProfiles.get(app);
  if (dir && !(await teardownProfile(dir))) {
    throw unverifiedTeardown(dir);
  }
}

async function stopRejectedLaunch(dir) {
  const names = teardownNames(dir, process.platform, tmpdir());
  const marker = `${RUN_MARKER}=${runId()}`;
  // If Playwright never returned its ChildProcess, the run marker still identifies the launch.
  const electrons = () =>
    listProfileProcs(dir, names).filter(
      ({ CommandLine }) =>
        CommandLine?.includes(marker) && CommandLine.includes('--user-data-dir='),
    );
  for (const { ProcessId } of electrons()) killProfilePid(ProcessId);
  return pollUntil(() => electrons().length === 0, EXIT_WAIT_MS);
}

/**
 * A server outlives the scenario that started it: owning its profile makes every way out stop it.
 * @param {string} userData
 */
export function ownServer(userData) {
  ownedProfiles.add(userData);
  guardExit();
}

/** For a server that was stopped and whose profile is gone. */
export function disownServer(userData) {
  ownedProfiles.delete(userData);
}

function keepEngineLogs(...profiles) {
  if (passed) return;
  try {
    saveEngineLogs(profiles);
  } catch (e) {
    console.error('[harness] engine logs not saved:', e?.message || e);
  }
}

async function teardownProfile(dir) {
  if (!ownedProfiles.has(dir)) return true;
  if (closingProfiles.has(dir)) return closingProfiles.get(dir);
  whyUnverified.delete(dir);
  // Who asked for this deletes the profile next, and may only then learn that the scenario failed.
  keepEngineLogs(dir);
  const cleanup = (async () => {
    if (launchingProfiles.has(dir)) {
      whyUnverified.set(dir, 'its app was still launching');
      return false;
    }
    const apps = [...appProfiles].filter(([, profile]) => profile === dir).map(([app]) => app);
    for (const app of apps) {
      if (!(await appExited(app, EXIT_WAIT_MS))) return false;
    }
    if (rejectedLaunches.has(dir) && !(await stopRejectedLaunch(dir))) {
      whyUnverified.set(dir, 'the app of a failed launch is still running');
      return false;
    }
    const quiet = await teardownScenarioServer({
      userDataDir: dir,
      tmpdir: tmpdir(),
      log: (...a) => console.log(`[${scenarioName()}]`, ...a),
      unverified: (why) => whyUnverified.set(dir, why),
    });
    const macQuiet = await macProfileQuiet(dir);
    if (!macQuiet && quiet) whyUnverified.set(dir, 'something of it still runs (listed above)');
    if (quiet && macQuiet) {
      ownedProfiles.delete(dir);
      rejectedLaunches.delete(dir);
      for (const app of apps) appProfiles.delete(app);
    }
    return quiet && macQuiet;
  })();
  closingProfiles.set(dir, cleanup);
  try {
    return await cleanup;
  } finally {
    closingProfiles.delete(dir);
  }
}

/** Failure capture must land before the runner's 210 s kill: 200 s deadline + this. */
const CAPTURE_BUDGET_MS = 8000;

/**
 * A wedged renderer must not hang teardown on coverage it would never hand over; the nightly must
 * then not trust this attempt's coverage.
 */
async function stopCoverageWithin(...apps) {
  const outcome = await Promise.race([
    Promise.all(apps.map(stopCoverage)).then(() => 'stopped'),
    new Promise((r) => setTimeout(() => r('timeout'), CAPTURE_BUDGET_MS).unref()),
  ]);
  if (outcome === 'timeout') markCoverageIncomplete('coverage capture timed out');
}

/** A wedged main process must not hang teardown on drawing that ends with it anyway. */
async function stopDrawingWithin(...apps) {
  await Promise.race([
    Promise.all(apps.map(stopDrawingHidden)),
    new Promise((r) => setTimeout(r, 2000).unref()),
  ]);
}

const liveApps = new Set();
let armed = false;
let finishing = null;
let launchStartedAt = 0;
/** @type {number | undefined} The scenario's host-log window starts at its first launch. */
let firstLaunchAt;
let currentPhase = null;

/**
 * Per-phase timing (spec §B3): logs how long the previous phase took and starts `label`;
 * `finishScenario` closes the last one. What a scenario split is planned from.
 * @param {string | null} label
 */
export function phase(label) {
  const now = Date.now();
  if (currentPhase) {
    console.log(`[phase] ${currentPhase.label}: ${((now - currentPhase.at) / 1000).toFixed(1)}s`);
  }
  currentPhase = label ? { label, at: now } : null;
}

function scenarioName() {
  return (
    process.env.E2E_SCENARIO ||
    (process.argv[1] || '').replace(/.*[/\\]/, '').replace(/(\.e2e)?\.mjs$/, '')
  );
}

/** Ends a scenario this platform can't run, before anything launches. */
async function endIfNotRunnable(name) {
  const outcome = notRunOutcome(name, { underRunner: !!process.env.E2E_SCENARIO });
  if (!outcome) return;
  console.log(outcome.message);
  await finishScenario(outcome.code);
}

/** @param {number} lockWaitMs time spent waiting on another checkout's e2e app: not ours to count */
function armOnce(lockWaitMs) {
  if (armed) return;
  armed = true;
  const deadline = Number(process.env.E2E_DEADLINE_MS);
  if (deadline > 0) {
    setTimeout(
      () => {
        console.log(`[harness] WATCHDOG ${deadline}ms: capturing and exiting`);
        finishScenario(EXIT_WATCHDOG);
      },
      watchdogDelayMs({ deadlineMs: deadline, uptimeMs: process.uptime() * 1000, lockWaitMs }),
    ).unref();
  }
  if (attemptDir()) guardExit();
}

let guarded = false;
function guardExit() {
  if (guarded) return;
  guarded = true;
  exitOnCrash(finishScenario);
}

/** The runner invocation this process belongs to; `solo-<pid>` when a scenario runs directly. */
const runId = () => process.env.E2E_RUN_ID || `solo-${process.pid}`;

/**
 * A throwaway Electron profile dir. THE only kind `launchElectron` accepts: its run-scoped name is
 * how the runner's orphan sweep finds this run's Chromium children after their root has died.
 * @param {string} [label]
 */
export function profileDir(label = '') {
  return mkdtempSync(join(profileRoot(), `${profilePrefix(runId())}${label ? `${label}-` : ''}`));
}

/**
 * For a scenario that starts its lost sessions by hand: by default Conduit does that by itself
 * (sessions-return covers it). Call it before the profile's first launch.
 * @param {string} dir
 */
export function leaveLostSessionsStopped(dir) {
  writeFileSync(
    join(dir, 'server-settings.json'),
    JSON.stringify({
      version: 1,
      settings: { autoRelaunchStale: false },
    }),
  );
}

const userDataDirOf = (args) =>
  args.find((a) => a.startsWith('--user-data-dir=')).slice('--user-data-dir='.length);

function assertRunScopedProfile(args = []) {
  const dir = args
    .find((a) => a.startsWith('--user-data-dir='))
    ?.slice('--user-data-dir='.length)
    .replace(/[\\/]+$/, '')
    .replace(/.*[\\/]/, '');
  if (dir === undefined || !dir.startsWith(profilePrefix(runId()))) {
    throw new Error(
      `launchElectron: --user-data-dir must come from harness profileDir() (got ${dir ?? 'none'})`,
    );
  }
}

/**
 * THE only way anything in the e2e suite launches Electron (a unit guard enforces it). Takes
 * Playwright's `_electron.launch` options. Locally it holds the machine-wide e2e lock and drops to
 * below-normal priority first; on CI it traces the app for failure artifacts, and on the nightly
 * records coverage for `--affected`.
 *
 * `webClient` runs a browser window without the Desktop preload.
 * `CONDUIT_E2E_PACKAGED_APP` names an unpacked or installed build that stands in for the
 * source tree wherever a Desktop is launched; a `webClient` stays on the development Electron.
 *
 * `drawHidden: false` leaves hidden windows at Chromium's one frame a second, for a measurement the
 * frame subscription would add to (hidden-window-frames.mjs).
 */
export async function launchElectron(
  launchOpts,
  {
    headless = false,
    onWindow,
    settleOpen = true,
    drawHidden = true,
    webClient = false,
    touch = false,
  } = {},
) {
  // Scenarios that skip runScenario pass here; the capture tools launch through this too.
  if ((process.argv[1] ?? '').endsWith('.e2e.mjs')) await endIfNotRunnable(scenarioName());
  assertRunScopedProfile(launchOpts.args);
  const local = process.env.GITHUB_ACTIONS !== 'true';
  let lockWaitMs = 0;
  if (local) {
    lockWaitMs = await acquireE2eLock({ scenario: scenarioName() });
    setBelowNormal();
  }
  launchStartedAt = Date.now();
  firstLaunchAt ??= launchStartedAt;
  armOnce(lockWaitMs);
  const dir = userDataDirOf(launchOpts.args);
  const drawn = !headless && drawHidden;
  const { _electron } = loadPlaywright();
  const packaged = webClient ? undefined : process.env.CONDUIT_E2E_PACKAGED_APP;
  // The build names the live Cloud. No scenario may reach it.
  const env = { CONDUIT_CLOUD_ORIGIN: 'none', ...(launchOpts.env ?? process.env) };
  const withHc = packaged
    ? packagedEnv(env)
    : RESOLVED_HC && !env.CONDUIT_HC_BINARY
      ? { ...env, CONDUIT_HC_BINARY: RESOLVED_HC }
      : env;
  // The dev electron's chrome-sandbox is not setuid, so Chromium's sandbox cannot start on Linux;
  // headless ozone keeps a tested app from ever showing a window (owner rule).
  // Its screen is 800x600 unless told otherwise, and a second window shrinks to fit that.
  const linuxArgs =
    process.platform === 'linux'
      ? ['--ozone-platform=headless', '--ozone-override-screen-size=1920,1200', '--no-sandbox']
      : [];
  // A desktop has a mouse, and a headless window is told of none on Linux and of one on Windows.
  // Blink's types: hover none 1, hover 2; pointer coarse 2, fine 4.
  const [hover, pointer] = touch ? [1, 2] : [2, 4];
  const pointerArgs = webClient
    ? []
    : [
        `--blink-settings=primaryHoverType=${hover},availableHoverTypes=${hover},primaryPointerType=${pointer},availablePointerTypes=${pointer}`,
      ];
  // The runner's orphan sweep kills only apps carrying its own run id (run-smoke.mjs).
  if (finishing) throw new Error('Cannot launch Electron while the scenario is exiting');
  ownedProfiles.add(dir);
  launchingProfiles.add(dir);
  let app;
  try {
    app = await _electron.launch({
      ...launchOpts,
      env: keepThroughHc(withHc),
      ...(packaged && { executablePath: packagedExecutable(packaged) }),
      // The package is its own app: a `.` standing for the source tree would open it as a folder.
      args: [
        ...(launchOpts.args ?? []).filter((arg) => !packaged || arg !== '.'),
        ...linuxArgs,
        ...pointerArgs,
        `${RUN_MARKER}=${runId()}`,
      ],
    });
    liveApps.add(app);
    appProcess.set(app, app.process());
    appProfiles.set(app, dir);
  } catch (error) {
    rejectedLaunches.add(dir);
    throw error;
  } finally {
    launchingProfiles.delete(dir);
  }
  if (finishing) throw new Error('Electron launched while the scenario was exiting');
  app.once('close', () => liveApps.delete(app));
  app.windows().forEach(letPointerArrive);
  app.on('window', letPointerArrive);
  if (drawn) await drawHiddenWindows(app);
  if (onWindow) {
    for (const window of app.windows()) onWindow(window);
    app.on('window', onWindow);
  }
  if (local) {
    lowerAppTree(app);
    app.on('window', () => lowerAppTree(app));
  }
  startCapture(app, console.log, { webClient });
  startCoverage(app);
  if (!headless && settleOpen) {
    const first = await app.firstWindow();
    await settleColdOpen(app, first);
    if (drawn) await firstPicture(first, COLD_OPEN_WAIT_MS);
  }
  if (drawn) {
    assertLaunchDraws(
      await (await app.firstWindow()).evaluate(launchFramesProbe),
      'the first window',
    );
  }
  return app;
}

/**
 * Chromium raises its GPU and renderer processes above what they inherit, and not all at once:
 * measured, a pass at the first window still left the GPU process AboveNormal, while one a few
 * seconds later held. So lower every PID the app reports now and twice more over the next 3 s.
 */
function lowerAppTree(app) {
  const pass = () =>
    evaluateMain(app, ({ app: a }) => a.getAppMetrics().map((m) => m.pid))
      .then((pids) => setBelowNormal(pids))
      .catch(() => {
        /* the app closed first */
      });
  app
    .firstWindow()
    .then(pass)
    .then(() => {
      for (const ms of [1000, 3000]) setTimeout(pass, ms).unref();
    })
    .catch(() => {});
}

/**
 * Save the engine logs, then every still-open app's trace and its screenshots (slow on runners), within the budget.
 * For a failure path that closes its apps before it reaches `finishScenario`. No-op locally.
 */
export async function captureFailure() {
  if (!attemptDir()) return;
  keepEngineLogs(...ownedProfiles);
  const apps = [...liveApps];
  const work = (async () => {
    for (const app of apps) await stopTrace(app);
    for (const app of apps) await screenshotWindows(app);
  })();
  await Promise.race([work, new Promise((r) => setTimeout(r, CAPTURE_BUDGET_MS))]);
}

/**
 * THE only exit path for a scenario (a unit guard forbids `process.exit` in scenarios). On CI a
 * non-zero code captures the apps still open before exiting; a zero code drops this attempt's
 * artifact dir. First call wins, and it never settles.
 *
 * @param {number} code
 * @returns {Promise<never>}
 */
export function finishScenario(code) {
  finishing ??= (async () => {
    phase(null);
    const dir = attemptDir();
    try {
      if (dir && code !== 0) {
        await captureFailure();
        for (const app of liveApps) killAppTree(app);
        // Local runs share tmpdir()/conduit-e2e-logs, so this may hold other runs' lines too.
        if (firstLaunchAt !== undefined) saveHostLog(firstLaunchAt);
      } else if (dir) {
        passed = true;
        rmSync(dir, { recursive: true, force: true });
      }
      if (code === 0) for (const d of linuxFixtureDirs) rmSync(d, { recursive: true, force: true });
      if (code === 0) await stopCoverageWithin(...liveApps);
    } catch (e) {
      console.error('[harness] artifact capture failed:', e?.message || e);
    }
    await stopDrawingWithin(...liveApps);
    if (launchingProfiles.size > 0) {
      await pollUntil(() => launchingProfiles.size === 0, EXIT_WAIT_MS);
    }
    await Promise.all([...appProfiles.keys()].map(endApp));
    for (const dir of ownedProfiles) {
      try {
        if (await teardownProfile(dir)) continue;
        console.error(`[harness] could not verify teardown of ${dir}`);
      } catch (e) {
        console.error('[harness] server teardown failed:', e?.message || e);
      }
      if (code === 0) code = 1;
    }
    process.exit(code);
  })();
  return finishing;
}

/**
 * Marks a scenario that is Windows-only by nature: on Linux it SKIPs (exit 0) before anything
 * launches, and a Mac reports it as not run. See windowsOnlySkipMessage.
 * @param {string} name
 * @param {string} reason
 * @returns {Promise<void>}
 */
export async function windowsOnlyScenario(name, reason) {
  await endIfNotRunnable(name);
  const message = windowsOnlySkipMessage(name, reason);
  if (message === null) return;
  console.log(message);
  await finishScenario(0);
}

export { resolveHcBinary };

const RESOLVED_HC = resolveHcBinary();
process.env.CONDUIT_HC_BINARY = RESOLVED_HC;
process.env.CONDUIT_CLOUD_ORIGIN ??= 'none';

/**
 * A caller that replaces PATH (stub CLIs, a bare System32) would leave the unpackaged server
 * without its node and hc (electron/runtime-layout.ts), so pin both to this process's.
 */
function serverRuntimeEnv(env) {
  if (!Object.keys(env).some((k) => k.toUpperCase() === 'PATH')) return {};
  const pinned = {};
  const node = process.env.CONDUIT_NODE_BINARY ?? onPath('node');
  const hc = resolveHcBinary();
  if (node) pinned.CONDUIT_NODE_BINARY = node;
  pinned.CONDUIT_HC_BINARY = hc;
  return pinned;
}

/** @param {string} folder the unpacked or installed app; on a Mac the `.app` itself */
function packagedExecutable(folder) {
  if (process.platform === 'darwin') return join(folder, 'Contents', 'MacOS', 'Conduit');
  return join(folder, process.platform === 'win32' ? 'Conduit.exe' : 'conduit');
}

/** A package has to find its own runtime, so nothing may point it at another. */
function packagedEnv(env) {
  const own = { ...env };
  for (const key of ['CONDUIT_HC_BINARY', 'CONDUIT_NODE_BINARY', 'CONDUIT_TRAY_BINARY'])
    delete own[key];
  return own;
}

const COLD_OPEN_WAIT_MS = 30000;

/**
 * Settle the launch folder's open before the scenario starts, so its session can't steal the
 * selection halfway through the scenario. Launches without an open target resolve immediately.
 */
async function settleColdOpen(app, page) {
  const deadline = Date.now() + COLD_OPEN_WAIT_MS;
  let accepted = false;
  for (;;) {
    const picker = page.getByRole('dialog', { name: 'Open in Conduit' });
    if (!accepted && (await picker.isVisible())) {
      const accept = picker.getByRole('button', { name: /^(Start|Open session)$/ });
      // Once, as a person would: a refused start leaves the button enabled for them to decide.
      if (await accept.isEnabled()) {
        await picker.press('Enter');
        accepted = true;
      }
    }
    const r = await evaluateMain(
      app,
      async (_, ms) => {
        if (process.env.CONDUIT_E2E !== '1') return { state: 'done' };
        if (!('__coldOpen' in global)) return { state: 'pending' };
        const timeout = new Promise((res) => setTimeout(() => res({ state: 'pending' }), ms));
        return Promise.race([
          global.__coldOpen.then((sessionId) => ({ state: 'done', sessionId })),
          timeout,
        ]);
      },
      100,
    );
    if (r.state === 'done') {
      if (r.sessionId) {
        // Its row may be legitimately hidden (a Space filter is on, or its group is folded), so the
        // landing is confirmed by the renderer's own state, never by the row's DOM presence.
        await page.waitForLoadState('domcontentloaded');
        await page.waitForFunction(() => !!window.agentDeck, null, { timeout: 20000 });
        await tapBridge(page);
        await page.waitForFunction(
          (id) => (window.__sessions || []).some((s) => s.id === id),
          r.sessionId,
          { timeout: Math.max(deadline - Date.now(), 1000) },
        );
      }
      return;
    }
    if (Date.now() >= deadline) break;
    await new Promise((res) => setTimeout(res, 100));
  }
  throw new Error(`The launch's folder was still not open after ${COLD_OPEN_WAIT_MS}ms`);
}

/**
 * Launch the real Conduit app in a throwaway user-data dir.
 *
 * The app path is `.`, which is no open target (extractOpenTarget), so the launch adds no session of
 * its own. `openFolder`: a folder to launch with, for a scenario about the launch folder.
 *
 * `preload`: a CommonJS file Electron runs before main.js, for a seam that must exist before the app
 * starts. It must take itself out of `process.argv`, or the app opens it as a file.
 * `settleOpen: false` leaves an open dialog that is up at launch for the scenario to answer.
 * `drawHidden`: see launchElectron.
 *
 * `touch`: no mouse, so the app draws its touch layout.
 *
 * @param {{ extraArgs?: string[], openFolder?: string | false, preload?: string, settleOpen?: boolean, drawHidden?: boolean, touch?: boolean }} [opts]
 * @returns {{ app, page, userDataDir: string, cleanup: () => Promise<void> }}
 */
export async function launchApp({
  extraArgs = [],
  userDataDir,
  env,
  openFolder = false,
  preload,
  settleOpen,
  drawHidden,
  touch,
  appDirectory,
} = {}) {
  const electronPath = require('electron');
  // A caller may pass a fixed user-data dir to relaunch against the same profile (e.g. a
  // durability/restore assertion); otherwise a throwaway dir the OS reaps.
  const udd = userDataDir || profileDir();
  const app = await launchElectron(
    {
      executablePath: electronPath,
      args: [
        `--user-data-dir=${udd}`,
        ...(preload ? ['-r', preload] : []),
        appDirectory ?? '.',
        ...(openFolder ? [openFolder] : []),
        ...extraArgs,
      ],
      cwd: appDirectory ?? REPO,
      // A caller may override the child env (e.g. prepend a stub `git` to PATH to prove timeouts).
      ...(env ? { env: { ...process.env, ...serverRuntimeEnv(env), ...env } } : {}),
    },
    { settleOpen, drawHidden, touch },
  );
  const page = await app.firstWindow();
  await page.waitForLoadState('domcontentloaded');
  await page.waitForFunction(() => !!window.agentDeck, null, { timeout: 20000 });
  console.log(`[phase] launch: ${((Date.now() - launchStartedAt) / 1000).toFixed(1)}s`);

  // Temp dir is in os.tmpdir() — cleaned by OS; no manual cleanup needed.
  const cleanup = () => shutdownApp(app, page);

  return { app, page, userDataDir: udd, cleanup };
}

/** @param {Electron.Rectangle} [clip] in whole pixels; the entire window without it */
export async function captureHiddenWindow(app, clip) {
  return evaluateMain(
    app,
    async ({ BrowserWindow }, area) => {
      const window = BrowserWindow.getAllWindows().find((candidate) => !candidate.isDestroyed());
      if (!window || window.isVisible()) return null;
      window.webContents.invalidate();
      // The first capture can be the compositor's previous frame.
      await window.webContents.capturePage(area, { stayHidden: true });
      const image = await window.webContents.capturePage(area, { stayHidden: true });
      return image.isEmpty() ? null : image.toPNG().toString('base64');
    },
    clip,
  );
}

// ──────────────────────────────────────────────────────────────────────────────
// Bridge helpers
// ──────────────────────────────────────────────────────────────────────────────

/**
 * Install `window.__cap` (accumulated term:data), `window.__sessions` and `window.__projects`
 * (latest state.sessions / state.projects) captures via agentDeck.subscribe. Idempotent.
 */
export async function tapBridge(page) {
  await page.evaluate(() => {
    if (window.__harnessTapped) return;
    window.__harnessTapped = true;
    window.__cap = '';
    // Per-session output, so openSession can tell whether a PTY actually spawned. __cap
    // alone cannot: it is one pooled string across every session.
    window.__capBy = {};
    window.__sessions = [];
    window.__projects = [];
    window.agentDeck.subscribe((m) => {
      if (m.type === 'term:data') {
        window.__cap += m.data;
        window.__capBy[m.sessionId] = (window.__capBy[m.sessionId] ?? '') + m.data;
      }
      if (m.type === 'state') {
        window.__sessions = m.sessions || [];
        window.__projects = m.projects || [];
      }
    });
    // Re-send 'ready' so the host broadcasts a fresh postState() even if the
    // initial state message was delivered before we subscribed (e.g. on the
    // second launch in durability where sessions are already restored).
    window.agentDeck.post({ type: 'ready' });
  });
}

/** A session switch can restore either its editor or its terminal. */
export async function leaveTerminalFocus(page, { selected, closed } = {}) {
  const focused = await page.waitForFunction(
    ({ selected, closed }) => {
      const id = document.querySelector('.session.session--active')?.getAttribute('data-sessionid');
      if (!id || (selected && id !== selected) || id === closed) return false;
      if (closed && window.__sessions?.some((session) => session.id === closed)) return false;
      const element = document.activeElement;
      if (!element?.getClientRects().length) return false;
      const terminal = element.closest('.termhost[data-sessionid]');
      if (
        terminal?.getAttribute('data-sessionid') === id &&
        element.classList.contains('xterm-helper-textarea')
      )
        return 'terminal';
      // The center only renders documents owned by the selected session. Scope the tab to
      // the focused editor's group so a split group's active tab cannot satisfy this wait.
      const group = element.closest('.editor-group');
      if (element.closest('.monaco-editor') && group?.querySelector('.tab--active[role="tab"]')) {
        return 'editor';
      }
      return false;
    },
    { selected, closed },
  );
  const terminalFocused = (await focused.jsonValue()) === 'terminal';
  await focused.dispose();
  if (terminalFocused) {
    await page.keyboard.press('Control+`');
    await page.waitForFunction(
      () => !document.activeElement?.classList.contains('xterm-helper-textarea'),
    );
  }
}

/**
 * Drive `openRepo` (no native folder dialog), wait for `.termpane`, for the new session to
 * appear in `window.__sessions`, and for that session's PTY to have actually produced output.
 *
 * That last barrier is load-bearing for any scenario opening several sessions in a row.
 * A pane starts its PTY lazily, on its first laid-out frame (`terminal-pane.tsx` — `fitIfVisible`
 * bails while `offsetWidth === 0`), and a non-active pane renders `display:none`. But the two
 * waits above can both be satisfied BEFORE React commits: `.termpane` is matched by an earlier
 * session's pane, and `window.__sessions` is updated synchronously inside the bridge subscriber,
 * decoupled from React entirely. So opening A, C, then B could leave C mounting already-hidden
 * and never spawning a process — after which every `term:input` to C is silently dropped
 * (`PtyHost.input` returns false and `term:input` discards it) while the session still reports
 * `running`, because `SessionStatus` has no "not yet spawned". `attention-signal` failed exactly
 * this way, intermittently, for weeks.
 *
 * A lost start fails here, not in whatever the scenario does next. `silent: true` skips the wait for
 * an agent that prints nothing.
 *
 * @param {object} page
 * @param {{ path: string, agentId?: string, roots?: string[], projectId?: string | null, silent?: boolean }} opts
 * @returns {Promise<string>} The new session id.
 */
export async function openSession(
  page,
  { path, agentId = defaultShellAgent(), roots, projectId, silent = false },
) {
  await tapBridge(page);
  const before = await page.evaluate(() => (window.__sessions || []).map((s) => s.id));
  await page.evaluate(
    ({ p, a, r, pid, hasPid }) =>
      window.agentDeck.post({
        type: 'openRepo',
        path: p,
        agentId: a,
        ...(r ? { roots: r } : {}),
        ...(hasPid ? { projectId: pid } : {}),
      }),
    {
      p: path.replace(/\\/g, '/'),
      a: agentId,
      r: roots?.map((x) => x.replace(/\\/g, '/')),
      pid: projectId ?? null,
      hasPid: projectId !== undefined,
    },
  );
  await page.locator('.termpane').first().waitFor({ state: 'attached', timeout: 25000 });
  // A session the scenario did not ask for can appear after `before` was taken, so take the one whose
  // folder name matches; the basename survives realpath aliasing.
  const want = path.replace(/\\/g, '/').replace(/\/+$/, '').split('/').pop().toLowerCase();
  const sid = await page
    .waitForFunction(
      ({ ids, name }) => {
        const fresh = (window.__sessions || []).filter((s) => !ids.includes(s.id));
        const base = (h) =>
          String(h ?? '')
            .replace(/\\/g, '/')
            .replace(/\/+$/, '')
            .split('/')
            .pop()
            .toLowerCase();
        return fresh.find((s) => base(s.home) === name)?.id ?? null;
      },
      { ids: before, name: want },
      { timeout: 20000 },
    )
    .catch(async (cause) => {
      const homes = await page.evaluate(() => (window.__sessions || []).map((s) => s.home));
      throw new Error(`No session opened in "${want}"; sessions: ${JSON.stringify(homes)}`, {
        cause,
      });
    })
    .then((h) => h.jsonValue());
  if (silent) return sid;
  await page
    .waitForFunction((id) => (window.__capBy?.[id] ?? '').length > 0, sid, { timeout: 20000 })
    .catch(async (cause) => {
      const session = await page.evaluate(
        (id) => (window.__sessions || []).find((s) => s.id === id),
        sid,
      );
      throw new Error(`${agentId} printed nothing after its start: ${JSON.stringify(session)}`, {
        cause,
      });
    });
  return sid;
}

/**
 * Create a project through the host and resolve its id once it shows in `state.projects`.
 * Waits for a NEW entry by that name, because names may repeat (mf-sidebar spec D9).
 */
export async function createProject(page, name) {
  await tapBridge(page);
  const before = await page.evaluate(() => (window.__projects || []).map((p) => p.id));
  await page.evaluate(
    (n) => window.agentDeck.post({ type: 'project:create', name: n, requestId: Date.now() }),
    name,
  );
  return page
    .waitForFunction(
      ({ n, ids }) =>
        (window.__projects || []).find((p) => p.name === n && !ids.includes(p.id))?.id || null,
      { n: name, ids: before },
      { timeout: 10000 },
    )
    .then((h) => h.jsonValue());
}

/**
 * Show one right-panel view through its header toggle, idempotently: a toggle that is already
 * pressed closes the panel when clicked (sidebar-agent-tree spec §7), so it is clicked only when
 * not pressed. A pressed toggle whose panel is still mounting is waited for, never clicked.
 * Ordinary scenarios navigate only through this; raw toggle clicks belong to right-panel-toggles.
 *
 * @param {object} page
 * @param {'files' | 'changes' | 'messages'} view
 */
export async function showRightView(page, view) {
  const toggle = page.locator(`button[data-right-view="${view}"]`);
  await toggle.waitFor({ state: 'visible', timeout: 15000 });
  if ((await toggle.getAttribute('aria-pressed')) !== 'true') await toggle.click();
  await page.waitForFunction(
    (v) =>
      document.querySelector(`button[data-right-view="${v}"]`)?.getAttribute('aria-pressed') ===
      'true',
    view,
    { timeout: 10000 },
  );
  await page
    .locator(`#right-pane[data-right-view="${view}"]`)
    .waitFor({ state: 'visible', timeout: 15000 });
}

export async function openAccountSettings(page) {
  await page.locator('button.account').click();
  await page.getByRole('menuitem', { name: 'Settings', exact: true }).click();
  await page.getByRole('region', { name: 'Settings', exact: true }).waitFor();
}

/** Settings has gone. What was on it still fades in copies that keep its classes and have no role. */
export async function settingsGone(page) {
  await page
    .getByRole('region', { name: 'Settings', exact: true })
    .waitFor({ state: 'detached', timeout: 5000 });
}

const MOVING = 'canvas[data-motion], [data-moving], [data-farewell]';
/** How much is moving: canvases, panels they draw, and copies of what has gone. */
export const inMotion = (page) => page.locator(MOVING).count();

/** Panels have stopped: they paint themselves again, and no copy of what has gone is left. */
export async function motionAtRest(page, what) {
  assert(
    await pollUntil(async () => (await inMotion(page)) === 0, 8000),
    `${what}: it comes to rest`,
  );
}

/** Open the bell's list. Opening one of its requests closes it, so call this before each. */
export async function openNeedsYou(page) {
  const bell = page.locator('.needs-bell');
  await bell.waitFor({ state: 'visible', timeout: 15000 });
  if ((await bell.getAttribute('aria-expanded')) !== 'true') await bell.click();
  await page.locator('.needs-dialog').waitFor({ state: 'visible', timeout: 10000 });
}

/** The pressed header toggle's view, or null when the right panel is closed. */
export function shownRightView(page) {
  return page.evaluate(
    () =>
      document
        .querySelector('button[data-right-view][aria-pressed="true"]')
        ?.getAttribute('data-right-view') ?? null,
  );
}

/** Show the right panel's Changes view (opening the panel if closed) and wait for its header. */
export async function openChangesTab(page) {
  await showRightView(page, 'changes');
  await page.locator('.changes__header').first().waitFor({ state: 'visible', timeout: 15000 });
}

/** Read the changes again, from the Git actions menu in the panel's head. */
export async function refreshChanges(page) {
  await page.locator('.changes__kebab').click();
  await page
    .locator('[role="menuitem"]:not([data-farewell], [data-farewell] *)', {
      hasText: 'Refresh changes',
    })
    .click();
}

/**
 * Run a command palette command by its exact title. The palette is opened from
 * outside any terminal so the app combo is not eaten by the xterm.
 *
 * @param {object} page
 * @param {string} title
 */
export async function runCommand(page, title) {
  await page.evaluate(() => {
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
  });
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+Shift+P' : 'Control+Shift+P');
  // Returning an unused element handle can time out after Playwright already saw the palette.
  // The one closed just before can still be there, as a copy that fades.
  const palette = page.locator('.palette:not([data-farewell], [data-farewell] *)');
  await palette.waitFor({ state: 'visible', timeout: 5000 });
  await page.keyboard.type(title);
  const row = palette
    .locator('.palette__row')
    .filter({ has: page.locator('.palette__title').getByText(title, { exact: true }) })
    .first();
  await row.waitFor({ state: 'visible', timeout: 5000 });
  await row.click();
  await palette.waitFor({ state: 'hidden', timeout: 5000 });
}

/** The Files view's search field, brought out from the title row when it is away. */
export async function openFileSearch(page) {
  const box = page.locator('.search__inputbox textarea').first();
  await box.waitFor({ state: 'attached', timeout: 15000 });
  if (!(await box.isVisible())) {
    await page.locator('#right-pane button[aria-label="More for Files"]').click();
    await page.getByRole('menuitem', { name: 'Search in files', exact: true }).click();
  }
  await box.waitFor({ state: 'visible', timeout: 5000 });
  return box;
}

/** The center footer, and one of its items by `data-status-item` (machine, branch, attention…). */
export const statusBar = (page) => page.locator('footer[data-status-bar]');
export const statusItem = (page, item) =>
  page.locator(`footer[data-status-bar] [data-status-item="${item}"]`);

/** An agent row's accessible name ("<name>, <status>[, <space>][, a subagent needs you]"). */
export function rowLabel(page, sessionId) {
  return page
    .locator(`[data-agent-tree] .session[data-sessionid="${sessionId}"]`)
    .getAttribute('aria-label');
}

/** Select a Space filter row: 'all', 'no-space' or a project id. */
export async function selectSpace(page, key) {
  const row = page.locator(`button[data-space-id="${key}"]`);
  await row.waitFor({ state: 'visible', timeout: 10000 });
  if ((await row.getAttribute('aria-pressed')) !== 'true') await row.click();
  await page.waitForFunction(
    (k) =>
      document.querySelector(`button[data-space-id="${k}"]`)?.getAttribute('aria-pressed') ===
      'true',
    key,
    { timeout: 5000 },
  );
}

/** The ⋯ of the sidebar's Agents heading; its name says when the view was changed. */
export const agentsMenuButton = (page) =>
  page.locator('.sidebar button[aria-label^="Agents view options"]');

/** Bring out the sidebar's Filter sessions input through the Agents heading's ⋯ menu. */
export async function searchAgents(page) {
  const input = page.locator('input.sessbar__filter');
  if (!(await input.isVisible())) {
    await agentsMenuButton(page).click();
    await page.getByRole('menuitem', { name: 'Search agents', exact: true }).click();
    await input.waitFor({ state: 'visible', timeout: 5000 });
  }
  return input;
}

/** Bring out the sidebar's Filter sessions input and fill it. */
export async function filterAgents(page, text) {
  await (await searchAgents(page)).fill(text);
}

/** The Timed messages window of the agent whose bar is in view, from the agent's ⋯ menu. */
export async function openTimedMessages(page) {
  await page.locator('.session-bar__session:visible').first().click();
  await page.getByRole('menuitem', { name: /^Timed message…/ }).click();
  await page.locator('.tmdlg').waitFor({ state: 'visible', timeout: 10000 });
}

/** The parent chain of a session, outermost first, from the renderer's own state. */
async function ancestorChain(page, id) {
  return page.evaluate((sid) => {
    const byId = new Map((window.__sessions || []).map((s) => [s.id, s]));
    const chain = [];
    for (let s = byId.get(sid); s?.openedBy?.sessionId; s = byId.get(s.openedBy.sessionId)) {
      chain.unshift(s.openedBy.sessionId);
    }
    return chain;
  }, id);
}

/**
 * Unfold whatever hides a session's row, then wait for it. A restored session is not running, so
 * it lands in the "Stopped" group, which is folded by default; a child's row is also unrendered
 * while its parent row is folded. Both are legitimate states, so a scenario must not assume the
 * row is in the DOM before clicking or reading it.
 *
 * @param {object} page
 * @param {string} id session id
 */
export async function revealSessionRow(page, id) {
  const sel = `[data-agent-tree] .session[data-sessionid="${id}"]`;
  const shown = async () => (await page.locator(sel).count()) > 0;
  if (await shown()) return;
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    // A folded group hides every row inside it. Clicking each folded one in turn is idempotent:
    // an unfolded group drops out of the next round.
    const foldedGroups = await page.$$eval(
      '[data-agent-tree] button.proj__label[data-agent-group]',
      (heads) =>
        heads
          .filter((h) => h.getAttribute('aria-expanded') === 'false')
          .map((h) => h.getAttribute('data-agent-group'))
          // Restored sessions are stopped, so that group is the one that usually hides them.
          .sort((a, b) => (a === 'stopped' ? -1 : b === 'stopped' ? 1 : 0)),
    );
    for (const group of foldedGroups) {
      await page.click(`[data-agent-tree] button.proj__label[data-agent-group="${group}"]`);
      if (await shown()) return;
    }
    // A child row only renders under an unfolded parent, so walk the chain outermost first.
    for (const ancestor of await ancestorChain(page, id)) {
      const fold = page.locator(
        `[data-agent-tree] .session[data-sessionid="${ancestor}"] .session__fold`,
      );
      if ((await fold.count()) > 0 && (await fold.getAttribute('aria-expanded')) === 'false') {
        await fold.click();
      }
    }
    if (await shown()) return;
    await page.waitForTimeout(200);
  }
  await page.locator(sel).first().waitFor({ state: 'attached', timeout: 5000 });
}

/**
 * Open Review from the Changes head. While Review is already the active doc the same button
 * would close it, so there is nothing to click.
 */
export async function openReview(page) {
  if (await page.isVisible('.review')) return;
  await openChangesTab(page);
  await page.locator('.changes__review').first().click();
  await page.locator('.review').first().waitFor({ state: 'visible', timeout: 20000 });
}

/**
 * Wait until no card is still filling in. A card keeps its loading height until its lines have
 * faded in, then the cards below move, and a click on one of them can miss.
 */
export async function reviewSettled(page) {
  await page.waitForFunction(
    () =>
      !!document.querySelector('.review .rcard') &&
      !document.querySelector('.review .still-water__under'),
    null,
    { timeout: 25000 },
  );
}

/** Wait until the active session's first repo interrogation has landed (any non-`none` GitInfo). */
export async function waitForRepoGit(page) {
  await page.waitForFunction(
    () =>
      (window.__sessions || []).some((s) =>
        Object.values(s.repoGit ?? {}).some((g) => g.kind !== 'none'),
      ),
    null,
    { timeout: 20000 },
  );
}

/**
 * Open History from a repo head's branch chip menu: the head named `repo`, else the first. An
 * active Review puts the right pane in review mode (its navigator replaces the repo heads), so
 * leave it for the terminal tab first, as a user would.
 */
export async function openHistory(page, { repo } = {}) {
  if (await page.isVisible('.review')) {
    await page.click('.tab[data-tabid="__terminal__"]');
    await page.locator('.review').first().waitFor({ state: 'hidden', timeout: 10000 });
  }
  await openChangesTab(page);
  const heads = page.locator('.repo-head');
  const head = repo
    ? heads.filter({ has: page.locator('.repo-head__name').getByText(repo, { exact: true }) })
    : heads.first();
  // A session with one home repo has no head; its branch button is in the bottom bar.
  const chip = repo ? head.locator('.branch-chip') : page.locator('.statusbar .branch-chip');
  await chip.waitFor({ state: 'visible', timeout: 25000 });
  await page.waitForFunction((el) => !el.disabled, await chip.elementHandle(), { timeout: 25000 });
  await chip.click();
  await page.locator('.branch-chip-menu [role="menuitem"]', { hasText: 'View history' }).click();
  await page.locator('.gh').first().waitFor({ state: 'visible', timeout: 20000 });
}

/**
 * The Electron webContents type behind a Playwright page, per the main process: `window` for a
 * Conduit app window, `webview` for a web-tab or preview guest; null once it is destroyed.
 *
 * @param {object} app Playwright Electron app handle.
 * @param {object} page One of `app.windows()`.
 * @returns {Promise<string | null>}
 */
export async function webContentsType(app, page) {
  const cdp = await app.context().newCDPSession(page);
  try {
    const { targetInfo } = await cdp.send('Target.getTargetInfo');
    return await evaluateMain(
      app,
      ({ webContents }, id) => webContents.fromDevToolsTargetId(id)?.getType() ?? null,
      targetInfo.targetId,
    );
  } finally {
    await cdp.detach();
  }
}

/**
 * Answer every close-guard ask (`confirmQuit`) with `proceed`, in every current and future app
 * window (guest pages are skipped).
 * The renderer's own dialog still opens; this hook's `quitDecision` settles the host's ask first.
 * `asks()` lists every ask seen since the call, in arrival order — it survives the windows closing.
 *
 * @param {object} app Playwright Electron app handle.
 * @param {{ proceed: boolean }} opts
 */
export async function answerQuitAsks(app, { proceed }) {
  const asks = [];
  const failures = [];
  const install = async (page) => {
    try {
      // Web-tab and preview guests are pages too, but carry no bridge and are never asked.
      if ((await webContentsType(app, page)) !== 'window') return;
      const windowId = await (await app.browserWindow(page)).evaluate((w) => w.id);
      page.on('console', (msg) => {
        const text = msg.text();
        if (text.startsWith('__quitAsk ')) asks.push(JSON.parse(text.slice('__quitAsk '.length)));
      });
      await page.waitForFunction(() => !!window.agentDeck, null, { timeout: 20000 });
      await page.evaluate(
        ({ windowId: id, proceed: answer }) => {
          if (window.__quitAnswerer) {
            window.__quitAnswerer.proceed = answer;
            return;
          }
          window.__quitAnswerer = { proceed: answer };
          window.agentDeck.subscribe((m) => {
            if (m.type !== 'confirmQuit') return;
            console.log(
              `__quitAsk ${JSON.stringify({ windowId: id, requestId: m.requestId, reason: m.reason })}`,
            );
            window.agentDeck.post({
              type: 'quitDecision',
              requestId: m.requestId,
              proceed: window.__quitAnswerer.proceed,
            });
          });
        },
        { windowId, proceed },
      );
    } catch (e) {
      // A window that closed first has nothing to answer; any other miss leaves its ask open. A close
      // between app.windows() and browserWindow() throws a plain Error, so isClosed() counts too.
      if (e?.name !== 'TargetClosedError' && !page.isClosed())
        failures.push(e?.message || String(e));
    }
  };
  await Promise.all(app.windows().map(install));
  if (failures.length > 0) throw new Error(`answerQuitAsks: hook not installed: ${failures}`);
  app.on('window', (page) => void install(page));
  return { asks: async () => [...asks], failures: () => [...failures] };
}

/**
 * Gracefully quit the app, answering every window's close-guard ask with proceed.
 *
 * A quit asks each window in turn and waits for its answer (the in-app dialog, NOT a native one),
 * so a bare `app.close()` hangs whenever a window has a running session or a dirty file. With more
 * than one window open, it asserts every one of them was asked (dirty-quit-guard plan, S3).
 * Resolves once the app has exited.
 *
 * @param {object} app  Playwright Electron app handle.
 * @param {object} _page Its first window's page (kept for callers; the hook covers every window).
 */
export async function closeApp(app, _page) {
  await stopCoverageWithin(app);
  await stopTrace(app);
  await stopDrawingWithin(app);
  const startIds = await evaluateMain(app, (electron) =>
    electron.BrowserWindow.getAllWindows().map((w) => w.id),
  ).catch(() => []);
  const answerer = await answerQuitAsks(app, { proceed: true });
  await evaluateMain(app, (electron) => electron.app.quit()).catch(() => {});
  // Closing the last window comes before Electron releases the profile's singleton lock.
  if (!(await appExited(app, EXIT_WAIT_MS))) {
    // Tells an ask nobody answered (windows open, main responsive) from a hung main process.
    const main = await Promise.race([
      evaluateMain(app, (electron) => electron.BrowserWindow.getAllWindows().map((w) => w.id))
        .then((ids) => `responsive, windows ${JSON.stringify(ids)}`)
        .catch((e) => `evaluate failed: ${e?.message || e}`),
      new Promise((r) => setTimeout(() => r('no answer within 2000 ms'), 2000)),
    ]);
    assert(
      false,
      `Electron did not exit within ${EXIT_WAIT_MS} ms after the quit guard (asks answered ${JSON.stringify(await answerer.asks())}; hook failures ${JSON.stringify(answerer.failures())}; main process ${main})`,
    );
  }
  if (startIds.length > 1) {
    const asked = new Set((await answerer.asks()).map((a) => a.windowId));
    const missed = startIds.filter((id) => !asked.has(id));
    if (missed.length > 0) throw new Error(`closeApp: windows never asked on quit: ${missed}`);
  }
}

// ──────────────────────────────────────────────────────────────────────────────
// Main-process spy (evaluateMain)
// ──────────────────────────────────────────────────────────────────────────────

/**
 * Wrap named Electron APIs in the main process so every call is recorded into a
 * buffer (`global.__spyCalls`). Call `getSpyCalls(app)` to read them back.
 *
 * `apiSpecs` is an array of objects:
 *   { api: 'Notification' | 'flashFrame' | 'setOverlayIcon' | 'setBadgeCount' | 'openPath' | 'showItemInFolder' | 'openExternal' | 'trashItem' }
 *
 * Idempotent (re-wrapping is a no-op if already patched).
 *
 * @param {object} app
 * @param {Array<{ api: string }>} apiSpecs
 */
export async function spyMain(app, apiSpecs) {
  await patchMain(
    app,
    (electron, { apiSpecs: specs }) => {
      if (!global.__spyCalls) global.__spyCalls = [];
      const record = (api, args) => global.__spyCalls.push({ api, args, ts: Date.now() });

      const { BrowserWindow, shell, app: electronApp } = electron;

      for (const { api } of specs) {
        if (api === 'Notification' && !global.__conduitE2eNotification) {
          const clicks = new Map();
          global.__notificationClicks = clicks;
          global.__conduitE2eNotification = (options, onClick) => {
            record('Notification', [options]);
            if (!clicks.has(options.body)) clicks.set(options.body, onClick);
            return () => record('NotificationClose', [options]);
          };
        }
        if (api === 'flashFrame') {
          if (global.__spyFlashPatched) continue;
          global.__spyFlashPatched = true;
          const origFlash = BrowserWindow.prototype.flashFrame;
          BrowserWindow.prototype.flashFrame = function (flag) {
            record('flashFrame', [flag]);
            return origFlash.call(this, flag);
          };
        }
        if (api === 'setOverlayIcon') {
          if (global.__spyOverlayPatched) continue;
          global.__spyOverlayPatched = true;
          const origOverlay = BrowserWindow.prototype.setOverlayIcon;
          BrowserWindow.prototype.setOverlayIcon = function (...args) {
            record('setOverlayIcon', args);
            return origOverlay.apply(this, args);
          };
        }
        if (api === 'setBadgeCount') {
          if (global.__spyBadgePatched) continue;
          global.__spyBadgePatched = true;
          const origBadge = electronApp.setBadgeCount?.bind(electronApp);
          if (origBadge) {
            electronApp.setBadgeCount = (...args) => {
              record('setBadgeCount', args);
              return origBadge(...args);
            };
          }
        }
        if (api === 'openPath') {
          if (global.__spyOpenPathPatched) continue;
          global.__spyOpenPathPatched = true;
          const origOpen = shell.openPath.bind(shell);
          shell.openPath = (...args) => {
            record('openPath', args);
            return origOpen(...args);
          };
        }
        if (api === 'openExternal') {
          if (global.__spyOpenExternalPatched) continue;
          global.__spyOpenExternalPatched = true;
          // Recorded but NOT called through, unlike the other shell spies: calling through
          // launches the developer's real browser on every run of every scenario that arms
          // this spy. The assertion is that the host was asked, which the record proves.
          shell.openExternal = (...args) => {
            record('openExternal', args);
            return Promise.resolve();
          };
        }
        if (api === 'trashItem') {
          if (global.__spyTrashPatched) continue;
          global.__spyTrashPatched = true;
          const origTrash = shell.trashItem.bind(shell);
          shell.trashItem = (...args) => {
            record('trashItem', args);
            return origTrash(...args);
          };
        }
        if (api === 'showItemInFolder') {
          if (global.__spyShowItemPatched) continue;
          global.__spyShowItemPatched = true;
          const origShow = shell.showItemInFolder.bind(shell);
          shell.showItemInFolder = (...args) => {
            record('showItemInFolder', args);
            return origShow(...args);
          };
        }
      }
    },
    { apiSpecs },
  );
}

/**
 * Read all recorded spy calls from the main process.
 * @param {object} app
 * @returns {Promise<Array<{ api: string, args: unknown[], ts: number }>>}
 */
export async function getSpyCalls(app) {
  // Overlay calls can contain native images. Keep the spy's original JSON snapshot.
  return JSON.parse(await evaluateMain(app, () => JSON.stringify(global.__spyCalls || [])));
}

export async function clickNotification(app, body) {
  await evaluateMain(
    app,
    (_, text) => {
      const click = global.__notificationClicks?.get(text);
      if (!click) throw new Error(`No recorded notification with body: ${text}`);
      click();
    },
    body,
  );
}

/**
 * Clear recorded spy calls.
 * @param {object} app
 */
export async function clearSpyCalls(app) {
  await evaluateMain(app, () => {
    global.__spyCalls = [];
    global.__notificationClicks?.clear();
  });
}

// ──────────────────────────────────────────────────────────────────────────────
// Window focus control
// ──────────────────────────────────────────────────────────────────────────────

/**
 * Drive `win.focus()` / `win.blur()` in the main process so focus-gated
 * behaviour (T1A) can be exercised.
 *
 * @param {object} app
 * @param {boolean} focused
 */
export async function setWindowFocus(app, focused) {
  await patchMain(
    app,
    (electron, { focused: f }) => {
      const { BrowserWindow } = electron;
      const win = BrowserWindow.getAllWindows()[0];
      if (!win) return;

      if (f) {
        // Restore the real isFocused and bring the window to the front.
        const wasFakeBlurred = win.__isFocusedOverride !== undefined;
        if (win.__isFocusedOverride !== undefined) delete win.__isFocusedOverride;
        if (win.setFocusable) win.setFocusable(true);
        win.show();
        win.focus();
        // The OS window never actually lost focus (the blur was faked via the
        // isFocused override), so win.focus() doesn't re-emit 'focus'. Emit it so
        // the APP's own focus handler runs — main.ts: win.on('focus', () =>
        // win?.flashFrame(false)). This tests the app's flash-clear behavior
        // (the spy records the app's flashFrame(false)), NOT a harness-issued
        // call — the harness must never perform the behavior under assertion.
        if (wasFakeBlurred) {
          win.emit('focus');
        }
      } else {
        // On Windows, the OS refocuses the only open window immediately after
        // blur()/minimize(), so win.isFocused() is unreliable for test purposes.
        //
        // Workaround: override isFocused() on this window instance to return
        // false.  The attention sweep in main.ts calls win.isFocused() directly,
        // so this makes shouldRaiseOsAttention() see windowFocused=false without
        // requiring an actual OS focus change.
        //
        // The override is removed when we re-focus (see the `f` branch above).
        win.__isFocusedOverride = false;
        const origIsFocused = win.isFocused.bind(win);
        win.isFocused = () =>
          win.__isFocusedOverride !== undefined ? win.__isFocusedOverride : origIsFocused();
        // Also fire the real blur so win.on('focus', …) listeners can use focus
        // events for flash-clear logic; but don't rely on OS to remove focus.
        try {
          win.blur();
        } catch {
          /* ignore — best effort */
        }
      }
    },
    { focused },
  );

  // Brief settle so the blur event (if it fires) propagates before callers proceed.
  await new Promise((r) => setTimeout(r, 200));
}

// ──────────────────────────────────────────────────────────────────────────────
// Drag-and-drop
// ──────────────────────────────────────────────────────────────────────────────

/**
 * Dispatch a synthetic drag-and-drop sequence (dragenter → dragover → drop) on
 * `targetSelector`, carrying `files` (array of absolute path strings) in the
 * DataTransfer. Generalises the paste-ClipboardEvent technique.
 *
 * @param {object} page
 * @param {{ files: string[], targetSelector: string }} opts
 */
export async function sendDragDrop(page, { files, targetSelector }) {
  await page.evaluate(
    ({ files: fileList, sel }) => {
      const el = document.querySelector(sel);
      if (!el) throw new Error(`sendDragDrop: no element matching "${sel}"`);

      // Browsers won't let us construct real File objects with arbitrary paths,
      // so carry the paths as DataTransfer text/custom types the DnD handler reads.
      const dt = new DataTransfer();
      dt.setData('text/plain', fileList.join('\n'));
      dt.setData('application/conduit-files', JSON.stringify(fileList));

      const makeEvent = (type) =>
        new DragEvent(type, {
          bubbles: true,
          cancelable: true,
          dataTransfer: dt,
        });

      el.dispatchEvent(makeEvent('dragenter'));
      el.dispatchEvent(makeEvent('dragover'));
      el.dispatchEvent(makeEvent('drop'));
    },
    { files, sel: targetSelector },
  );
}

// ──────────────────────────────────────────────────────────────────────────────
// Shell reader helper (used by paste scenario)
// ──────────────────────────────────────────────────────────────────────────────

/**
 * Write a reader script to a temp dir, send it as `term:input`, and wait for
 * the `READY` sentinel. Used by stdin-asserting scenarios (paste).
 *
 * @param {object} page
 * @param {string} sid  Session id
 * @param {{ script: string, dumpPath: string }} opts
 *   script — the content of the reader (PowerShell) script
 *   dumpPath — absolute path the script writes its result to (must use DUMP env var)
 */
export async function runShellReader(page, sid, { script, dumpPath }) {
  if (process.platform !== 'win32') throw new Error('runShellReader is Windows-only (PowerShell)');
  const scriptDir = mkdtempSync(join(tmpdir(), 'conduit-reader-'));
  const scriptPath = join(scriptDir, 'reader.ps1');
  writeFileSync(scriptPath, script);

  await page.evaluate(
    ({ sid: s, reader, dump }) => {
      window.__cap = '';
      window.agentDeck.post({
        type: 'term:input',
        sessionId: s,
        data: `set "DUMP=${dump}" && powershell -NoProfile -ExecutionPolicy Bypass -File "${reader}"\r`,
      });
    },
    { sid, reader: scriptPath.replace(/\\/g, '/'), dump: dumpPath.replace(/\\/g, '/') },
  );

  await page.waitForFunction(() => window.__cap.includes('READY'), null, { timeout: 15000 });
  await page.waitForTimeout(900); // let xterm process ESC[?2004h
}

// ──────────────────────────────────────────────────────────────────────────────
// Assertion helpers
// ──────────────────────────────────────────────────────────────────────────────

/**
 * Node-side condition poll for a check that needs an async query. Not `page.waitForFunction`: it
 * treats a returned Promise as truthy before it settles, so an async predicate passes at once.
 * Resolves the first truthy value `fn` returns, or null at the deadline (the caller asserts).
 */
export async function pollUntil(fn, timeoutMs, intervalMs = 100) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const got = await fn();
    if (got) return got;
    if (Date.now() >= deadline) return null;
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
}

/**
 * Hard assertion. Throws with `msg` if `cond` is falsy, which will propagate
 * to the scenario's top-level catch and exit with code 1.
 *
 * @param {boolean} cond
 * @param {string} msg
 */
export function assert(cond, msg) {
  if (!cond) throw new AssertionError(msg);
}

/** The terminal faces esbuild emits next to the page (out/<name>-<hash>.ttf, webview/fonts.css). */
export const TERMINAL_FACE_FILE =
  /\/(jetbrains-mono|fira-code|ibm-plex-mono|cascadia-mono)[^/]*\.ttf$/i;
const MONO_FAMILY = {
  jetbrains: 'JetBrains Mono',
  firacode: 'Fira Code',
  plexmono: 'IBM Plex Mono',
};

/** The selected terminal face and size this document booted with (bridge initialSettings). */
export function terminalFace(page) {
  return page
    .evaluate(() => {
      const s = window.agentDeck?.initialSettings;
      return { id: s?.fontMono ?? 'plexmono', px: s?.terminalFontSize ?? 13 };
    })
    .then(({ id, px }) => ({ family: MONO_FAMILY[id] ?? 'IBM Plex Mono', px }));
}

/**
 * Delays the bundled terminal faces, so a reload settles its layout late (the timing behind the
 * terminal-size scenarios). The faces are local files, which Playwright's page.route cannot see,
 * so the window's session delays them in webRequest (also the URL recorder — Electron allows only
 * one onBeforeRequest listener per session). `delayMs` must exceed the boot font timeout
 * (webview/terminal-fonts.ts, 3 s), or the app waits for the face before its first terminal and
 * nothing is late. `assertFontsHeldBack` proves the hold was exercised.
 *
 * A reload can reuse previously loaded file:// faces despite setCacheDisabled. Clear the
 * browser cache as well as reloading without cache; fontHoldDiagnostics and the pending/held
 * assertions must still prove that the next document actually exercised the hold.
 */
export async function holdBackLocalFonts(app, page, delayMs) {
  await patchMain(
    app,
    ({ BrowserWindow }, { ms, src }) => {
      const re = new RegExp(src, 'i');
      const hold = { requests: 0, urls: [] };
      globalThis.__e2eFontHold = hold;
      const ses = BrowserWindow.getAllWindows()[0].webContents.session;
      ses.webRequest.onBeforeRequest({ urls: ['file:///*'] }, (details, callback) => {
        const url = decodeURI(details.url);
        if (!re.test(url)) return callback({});
        hold.requests++;
        hold.urls.push(url);
        setTimeout(() => callback({}), ms);
      });
    },
    { ms: delayMs, src: TERMINAL_FACE_FILE.source },
  );
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Network.enable');
  await cdp.send('Network.setCacheDisabled', { cacheDisabled: true });

  const originalReload = page.reload.bind(page);
  page.reload = async (options) => {
    await cdp.send('Network.clearBrowserCache');
    await cdp.send('Network.setCacheDisabled', { cacheDisabled: true });
    // The load event can wait for font resources; observing it would consume the hold before
    // assertFontsPending and the fallback-terminal checks can inspect the late-font interval.
    const waitUntil = options?.waitUntil ?? 'domcontentloaded';
    await Promise.all([
      page.waitForNavigation({ waitUntil, timeout: options?.timeout }),
      evaluateMain(app, ({ BrowserWindow }) => {
        BrowserWindow.getAllWindows()[0].webContents.reloadIgnoringCache();
      }),
    ]);
  };
  // Keep a handle so callers can restore if they ever need the stock reload.
  page.reload._e2eOriginal = originalReload;

  return { app, cdp, page };
}

/**
 * out/*.ttf URLs matched by the hold/recorder onBeforeRequest listener. Same tap as
 * holdBackLocalFonts (Electron allows only one listener per session).
 *
 * @param {object} app
 * @param {object} [_page]
 */
export async function tapLocalFontRequests(app, _page) {
  return evaluateMain(app, () => globalThis.__e2eFontHold?.urls ?? []);
}

/** At mount: the terminal font's faces are registered and none of them has loaded yet. */
export async function assertFontsPending(page, label) {
  const { family } = await terminalFace(page);
  const registered = await page
    .waitForFunction((fam) => [...document.fonts].some((f) => f.family.includes(fam)), family, {
      timeout: 15000,
    })
    .then(() => true)
    .catch(() => false);
  assert(
    registered,
    `font hold-back not exercised (${label}): no ${family} face registered — is webview/fonts.css bundled?`,
  );
  const loaded = await page.evaluate(
    (fam) =>
      [...document.fonts].filter((f) => f.family.includes(fam) && f.status === 'loaded').length,
    family,
  );
  assert(
    loaded === 0,
    `font hold-back not exercised (${label}): ${loaded} ${family} faces already loaded`,
  );
}

/** After the run: the hold actually delayed at least one terminal face file. */
export async function assertFontsHeldBack(hold, label) {
  const requests = await evaluateMain(hold.app, () => globalThis.__e2eFontHold?.requests ?? 0);
  assert(
    requests > 0,
    `font hold-back not exercised (${label}): no local terminal face request was held`,
  );
}

/** Snapshot the hold tap and this document's face states while a reload is under investigation. */
export async function fontHoldDiagnostics(hold, page) {
  const [requests, urls, documentState] = await Promise.all([
    evaluateMain(hold.app, () => globalThis.__e2eFontHold?.requests ?? 0),
    evaluateMain(hold.app, () => globalThis.__e2eFontHold?.urls ?? []),
    page.evaluate(() => ({
      navigationMs: Math.round(performance.now()),
      status: document.fonts.status,
      faces: [...document.fonts]
        .filter((face) => /IBM Plex Mono/i.test(face.family))
        .map((face) => ({ family: face.family, weight: face.weight, status: face.status })),
    })),
  ]);
  return { requests, urls, ...documentState };
}

/**
 * The live terminal's cell width against the loaded face's own advance at its size, rounded to
 * device pixels as xterm rounds its cell. `fallback` is the same measure in the stack with the
 * face removed: when the two differ, a cell measured in a fallback face cannot pass.
 */
export function measureCellWidth(page, sessionId) {
  return page.evaluate((id) => {
    const t = window.__terms?.[id];
    const screen = t?.element?.querySelector('.xterm-screen');
    if (!t || !screen) return null;
    const stack = String(t.options.fontFamily);
    const px = Number(t.options.fontSize);
    const face = stack
      .split(',')[0]
      .trim()
      .replace(/^["']|["']$/g, '');
    const rest = stack.split(',').slice(1).join(',');
    const ctx = document.createElement('canvas').getContext('2d');
    const dpr = window.devicePixelRatio || 1;
    const advance = (fam) => {
      ctx.font = `${px}px ${fam}`;
      return Math.floor(ctx.measureText('W').width * dpr) / dpr;
    };
    return {
      face,
      loaded: document.fonts.check(`${px}px "${face}"`),
      cell: screen.getBoundingClientRect().width / t.cols,
      expected: advance(stack),
      fallback: advance(rest || 'monospace'),
      dpr,
    };
  }, sessionId);
}

// ──────────────────────────────────────────────────────────────────────────────
// Terminal helpers — read the rendered xterm (`window.__terms`, opted into by the scenario)
// ──────────────────────────────────────────────────────────────────────────────

/**
 * The session's rendered buffer as logical lines: each soft-wrapped row joined back onto the row
 * it continues, trailing blanks trimmed. Null when the scenario never exposed that terminal.
 */
export function logicalLines(page, sessionId) {
  return page.evaluate((id) => {
    const t = window.__terms?.[id];
    if (!t) return null;
    const b = t.buffer.active;
    const out = [];
    for (let i = 0; i < b.length; i++) {
      const line = b.getLine(i);
      if (!line) continue;
      const text = line.translateToString(true);
      if (line.isWrapped && out.length) out[out.length - 1] += text;
      else out.push(text);
    }
    return out;
  }, sessionId);
}

/**
 * Whether the session's terminal shows `text`, wherever it folds. On Windows the picture that `hc` gives of a terminal
 * opened again has a line break at each fold, so nothing marks the row as continued: spaces and folds are ignored.
 */
export async function showsText(page, sessionId, text) {
  const plain = (s) => s.replace(/\s/g, '').toLowerCase();
  return plain((await logicalLines(page, sessionId))?.join('') ?? '').includes(plain(text));
}

/**
 * Puts `uriPathKey` into the page as `window.__uriPathKey(p)`, bound to this process's platform.
 * Page predicates cannot import this module, so the helper's own source is evaluated there: both
 * sides of a Monaco `uri.path` comparison then run through one definition, not two copies.
 */
export function installUriPathKey(page) {
  return page.evaluate(
    `window.__uriPathKey ??= (p) => (${uriPathKey.toString()})(p, ${JSON.stringify(process.platform)})`,
  );
}

/**
 * Wait until the session's last printed line ends in its shell prompt. Reads the raw captured
 * output, so terminal escapes (bracketed-paste toggles, OSC shell-integration marks) are stripped
 * first or they would hide the prompt from the end-of-line match.
 */
export function waitForShellPrompt(page, sessionId, timeoutMs = 20000) {
  return page.waitForFunction(
    ({ s, src }) => {
      const esc = String.fromCharCode(27);
      const ansi = new RegExp(
        `${esc}\\][^\\x07${esc}]*(?:\\x07|${esc}\\\\)|${esc}\\[[0-9;?]*[ -/]*[@-~]|${esc}[@-_]`,
        'g',
      );
      const raw = (window.__capBy?.[s] ?? '').replace(ansi, '');
      const lines = raw.split(/\r\n|\r|\n/).filter((l) => l.trim() !== '');
      return new RegExp(src).test(lines[lines.length - 1] ?? '');
    },
    { s: sessionId, src: shellPromptPattern().source },
    { timeout: timeoutMs },
  );
}

/**
 * A directory for fixture files a scenario will trash or watch. On Linux the system temp dir is
 * often tmpfs, which `gio trash` refuses, so Conduit correctly falls back to its permanent-delete
 * prompt; a dir under the home cache keeps the trash path the product actually takes.
 * @returns {string}
 */
export function fixtureTmpdir() {
  if (process.platform !== 'linux') return tmpdir();
  const dir = join(homedir(), '.cache', 'conduit-e2e');
  mkdirSync(dir, { recursive: true });
  return dir;
}

/** Linux fixture dirs a passing scenario removes on finish; the cache dir would otherwise grow. */
const linuxFixtureDirs = [];

/**
 * `mkdtemp` under fixtureTmpdir(). On Linux the dir is removed when the scenario passes; Windows
 * temp dirs are left to the OS, as they always were.
 * @param {string} prefix
 * @returns {string}
 */
export function fixtureMkdtemp(prefix) {
  const dir = mkdtempSync(join(fixtureTmpdir(), prefix));
  if (process.platform === 'linux') linuxFixtureDirs.push(dir);
  return dir;
}

/** Type `text` and Enter into the session's PTY. */
export function typeLine(page, sessionId, text) {
  return page.evaluate(
    ({ s, d }) => window.agentDeck.post({ type: 'term:input', sessionId: s, data: `${d}\r` }),
    { s: sessionId, d: text },
  );
}

/**
 * Wait until `text` has streamed from the session more than `occurrences` times — 2 by default:
 * a typed command echoes it, then the shell prints it. Needs `tapBridge`.
 */
export function waitForOutput(page, sessionId, text, occurrences = 2) {
  return page.waitForFunction(
    ({ s, t, n }) => (window.__capBy?.[s] ?? '').split(t).length > n,
    { s: sessionId, t: text, n: occurrences },
    { timeout: 30000 },
  );
}

/**
 * Write `data` straight into a session's xterm, as program output, and resolve once it is parsed.
 *
 * Must not return a Promise from `page.evaluate`. Playwright/CDP's awaitPromise loses a settled
 * thenable whose only in-page refs are the write callback (dropped after fire) and a Set entry
 * this helper used to delete on `setTimeout(0)` — "Resulting promise was garbage collected" in
 * ~34ms, after the bytes had already parsed (review-multi-repo trace call@232). The page records
 * drain on `window`; Node waits on that flag (a JSON value), and rejects if the target terminal
 * is missing, disposed, or replaced.
 */
export async function writeToTerminal(page, sessionId, data) {
  const token = await page.evaluate(
    ([s, d]) => {
      const term = window.__terms?.[s];
      if (!term) throw new Error(`writeToTerminal: no terminal for session ${s}`);
      if (!window.__termWrites) window.__termWrites = new Map();
      const writes = window.__termWrites;
      window.__termWriteSeq = (window.__termWriteSeq ?? 0) + 1;
      const next = window.__termWriteSeq;
      const slot = { done: false, error: null, term, sessionId: s };
      writes.set(next, slot);
      try {
        term.write(d, () => {
          if (window.__terms?.[s] !== term) {
            slot.error = `writeToTerminal: terminal ${s} was replaced during write`;
          }
          slot.done = true;
        });
      } catch (err) {
        slot.error = `writeToTerminal: terminal ${s} disposed or unwritable (${err?.message ?? err})`;
        slot.done = true;
      }
      return next;
    },
    [sessionId, data],
  );

  try {
    await page.waitForFunction((t) => {
      const slot = window.__termWrites?.get(t);
      if (!slot) return false;
      if (slot.done) return true;
      if (window.__terms?.[slot.sessionId] !== slot.term) {
        slot.error = `writeToTerminal: terminal ${slot.sessionId} was disposed or replaced before the write drained`;
        slot.done = true;
        return true;
      }
      return false;
    }, token);
  } catch (err) {
    const status = await page
      .evaluate((t) => {
        const slot = window.__termWrites?.get(t);
        return {
          done: slot?.done ?? null,
          error: slot?.error ?? null,
          ids: window.__terms ? Object.keys(window.__terms) : [],
        };
      }, token)
      .catch(() => null);
    if (status && !status.done) {
      throw new Error(
        `writeToTerminal: write to ${sessionId} never drained (terminals: [${status.ids.join(', ') || 'none'}])`,
      );
    }
    throw err;
  }

  const error = await page.evaluate((t) => {
    const writes = window.__termWrites;
    const slot = writes?.get(t);
    writes?.delete(t);
    return slot?.error ?? null;
  }, token);
  if (error) throw new Error(error);
}

/**
 * Ask the shell for the PTY's size, tagged by `probe` (`mode con` under cmd, `stty size` under
 * POSIX shells), and measure the xterm against its pane in the same tick. `pty` and `xterm` are
 * both `<cols>x<rows>`.
 */
export async function probeTerminalSize(page, sessionId, probe) {
  const onWindows = process.platform === 'win32';
  await typeLine(
    page,
    sessionId,
    onWindows ? `echo ${probe} & mode con | findstr "Lines Columns"` : `echo ${probe}; stty size`,
  );
  await waitForOutput(page, sessionId, probe);
  await page.waitForFunction(
    ({ s, p, win }) => {
      const after = (window.__capBy?.[s] ?? '').split(p).at(-1) ?? '';
      return win ? /Columns:\s*\d+/.test(after) : /^\s*\d+ \d+\s*$/m.test(after);
    },
    { s: sessionId, p: probe, win: onWindows },
    { timeout: 20000 },
  );
  const m = await page.evaluate(
    ({ s, p }) => {
      const t = window.__terms?.[s];
      const after = (window.__capBy?.[s] ?? '').split(p).at(-1) ?? '';
      const screenH = t?.element?.querySelector('.xterm-screen')?.getBoundingClientRect().height;
      return {
        after,
        xterm: t ? `${t.cols}x${t.rows}` : 'none',
        screenH: Math.round(screenH ?? -1),
        paneH: Math.round(t?.element?.closest('.termpane')?.clientHeight ?? -1),
        cellH: Math.round(((screenH ?? 0) / (t?.rows || 1)) * 100) / 100,
      };
    },
    { s: sessionId, p: probe },
  );
  const { after, ...rest } = m;
  const pty = onWindows
    ? `${/Columns:\s*(\d+)/.exec(after)?.[1]}x${/Lines:\s*(\d+)/.exec(after)?.[1]}`
    : sttyPty(after);
  return { ...rest, pty };
}

/** `<cols>x<rows>` from the `stty size` output that follows the probe tag. */
function sttyPty(after) {
  const size = parseSttySize(after);
  return size ? `${size.cols}x${size.rows}` : 'none';
}

/**
 * Delete a folder the app has just picked up. Windows refuses the delete while any process has
 * the folder as its cwd — one of the app's ~50 ms one-shot git children, say — and `rmSync`'s
 * `maxRetries` does not retry a directory's EPERM, so this retries for up to `budgetMs` and then
 * throws the last error. A folder that is already gone still throws.
 *
 * @param {string} dir
 * @param {{ budgetMs?: number }} [opts]
 */
export async function removeDir(dir, { budgetMs = 2000 } = {}) {
  const deadline = Date.now() + budgetMs;
  for (;;) {
    try {
      rmSync(dir, { recursive: true });
      return;
    } catch (e) {
      if (!['EPERM', 'EBUSY', 'ENOTEMPTY'].includes(e?.code) || Date.now() >= deadline) throw e;
      await new Promise((r) => setTimeout(r, 50));
    }
  }
}

/**
 * Assert that `calls` contains at least one call matching `api` (and optionally
 * `predicate`).
 *
 * @param {Array<{ api: string, args: unknown[], ts: number }>} calls
 * @param {string} api
 * @param {((call: { api: string, args: unknown[], ts: number }) => boolean) | undefined} predicate
 */
export function assertCall(calls, api, predicate) {
  const matching = calls.filter((c) => c.api === api);
  if (matching.length === 0) {
    throw new AssertionError(
      `Expected spy call to "${api}" but none was recorded. Calls: ${JSON.stringify(calls.map((c) => c.api))}`,
    );
  }
  if (predicate) {
    const passed = matching.some(predicate);
    if (!passed) {
      throw new AssertionError(
        `Spy call to "${api}" found but predicate failed. Calls: ${JSON.stringify(matching)}`,
      );
    }
  }
}

// ──────────────────────────────────────────────────────────────────────────────
// Three-process scenarios (program W8): the probe agent and the profile's own hc session
// ──────────────────────────────────────────────────────────────────────────────

export const PROBE_AGENT_ID = 'e2e-probe';
const PROBE_PROGRAM = join(here, 'fixtures', 'echo-probe.cjs');

/**
 * A fresh profile whose agents.json registers `fixtures/echo-probe.cjs` as PROBE_AGENT_ID, plus
 * `agents`. `records(kind)` reads the probe's records (all launches, in order; see the fixture).
 * @param {string} label
 * @param {object[]} [agents]
 */
export function probeProfile(label, agents = []) {
  const userDataDir = profileDir(label);
  const recordsDir = join(userDataDir, 'e2e-probe');
  mkdirSync(recordsDir, { recursive: true });
  writeFileSync(
    join(userDataDir, 'agents.json'),
    JSON.stringify([
      {
        id: PROBE_AGENT_ID,
        label: 'Probe',
        command: process.execPath,
        args: [PROBE_PROGRAM, '--records', recordsDir],
        icon: 'terminal',
        color: 'green',
        cwdStrategy: 'workspaceFolder',
      },
      ...agents,
    ]),
  );
  const records = (kind) => {
    const file = join(recordsDir, 'probe.jsonl');
    if (!existsSync(file)) return [];
    const lines = readFileSync(file, 'utf8').split('\n');
    // Only '\n'-terminated lines are whole records.
    lines.pop();
    return lines.map((l) => JSON.parse(l)).filter((r) => kind === undefined || r.kind === kind);
  };
  return { userDataDir, records };
}

const HC_PINNED = /HC_PINNED_VERSION = '([^']+)'/.exec(
  readFileSync(join(REPO, 'packages', 'workspace', 'contracts', 'hc.ts'), 'utf8'),
)?.[1];

/**
 * hc against the session the app of `userDataDir` owns, never the runner's or the user's: every
 * inherited HC_* is dropped, the session guard refuses anything not `conduit-*`, and the env and
 * cwd are the ones the app starts its core with (C4 coreStartEnv / coreStartCwd, M21), so a
 * command that (re)starts the core runs it exactly as the app would.
 * @param {string} userDataDir
 * @param {string[]} args
 * @returns {{ status: number | null, out: string, json: () => any }}
 */
export function ownHc(userDataDir, args, { timeout = 30000 } = {}) {
  const names = teardownNames(userDataDir, process.platform, tmpdir());
  assertOwnSession(names.hcSession, process.env.HC_SESSION);
  ownedProfiles.add(userDataDir);
  const env = {
    ...hcEnv(process.env, names),
    CONDUIT_USER_XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME ?? '',
    CONDUIT_USER_XDG_STATE_HOME: process.env.XDG_STATE_HOME ?? '',
    CONDUIT_USER_XDG_CAPTURED: '1',
  };
  const cwd = join(userDataDir, 'runtime', 'conduit-hc', HC_PINNED);
  mkdirSync(cwd, { recursive: true });
  require(join(REPO, 'out', 'server', 'instance-names.js')).ensureHcSocketDirectory(names);
  const r = spawnSync(resolveHcBinary(), args, {
    env,
    cwd,
    encoding: 'utf8',
    windowsHide: true,
    timeout,
  });
  const out = `${r.stdout ?? ''}${r.stderr ?? ''}`;
  return { status: r.status, out, json: () => JSON.parse(r.stdout) };
}

/** The live hc terminal running `sessionId` in its profile's own session, or null. */
export function hcTerminalOf(userDataDir, sessionId) {
  const r = ownHc(userDataDir, ['ls', '--json', '--label', `conduit.session=${sessionId}`]);
  if (r.status !== 0) throw new Error(`hc ls: exit ${r.status}: ${r.out.slice(0, 300)}`);
  const parsed = r.json();
  const list = Array.isArray(parsed) ? parsed : (parsed.terminals ?? []);
  return list.find((t) => (t.state ?? 'live') === 'live') ?? null;
}

class AssertionError extends Error {
  constructor(msg) {
    super(msg);
    this.name = 'AssertionError';
  }
}

// ──────────────────────────────────────────────────────────────────────────────
// Exit-code convention helpers
// ──────────────────────────────────────────────────────────────────────────────

/**
 * Wrap an async scenario body with standard exit-code handling.
 * Usage:
 *   runScenario('paste', async ({ app, page, log }) => { ... });
 *
 * @param {string} name  Scenario name (used for log prefix)
 * @param {(ctx: { app: any, page: any, userDataDir: string, log: (...a: any[]) => void }) => Promise<void>} fn
 * @param {{ env?: Record<string, string>, userDataDir?: string }} [opts]  env overrides for the
 *   launched app only — never mutate this process's env: the harness itself resolves Playwright
 *   through it. `userDataDir`: a profile the scenario prepared (from `profileDir()`), e.g. with an
 *   agents.json written before launch.
 *   `openFolder`, `preload`, `settleOpen`, `drawHidden`: see launchApp.
 */
export async function runScenario(
  name,
  fn,
  { env, userDataDir, openFolder, preload, settleOpen, drawHidden, touch } = {},
) {
  await endIfNotRunnable(name);

  const scenarioLog = makeLog(name);
  let launched = null;
  let code = 0;
  try {
    launched = await launchApp({
      touch,
      env,
      userDataDir,
      openFolder,
      preload,
      settleOpen,
      drawHidden,
    });
    await fn({
      app: launched.app,
      page: launched.page,
      userDataDir: launched.userDataDir,
      log: scenarioLog,
    });
    scenarioLog('PASS ✓');
  } catch (e) {
    const isAssertion = e?.name === 'AssertionError';
    if (isAssertion) {
      scenarioLog('FAIL ✗', e.message);
      code = 1;
    } else {
      console.error(`[${name}] ERROR:`, e?.message || e);
      console.error(errorText(e));
      code = 2;
    }
  }
  // Cleanup runs BEFORE the exit, never in a `finally` around it: process.exit() terminates
  // synchronously, so a `finally` placed after it never executes and every scenario — passing
  // ones included — orphaned its Electron for the rest of the suite. A failure is captured first:
  // cleanup closes the windows the screenshots need.
  if (code !== 0) await captureFailure();
  try {
    await launched?.cleanup();
  } catch {
    /* already gone */
  }
  await finishScenario(code);
}
