/**
 * e2e runner — runs named E2E scenarios one at a time, each as a child process,
 * printing PASS / FAIL / SKIP / TIMEOUT / FLAKY per scenario and a summary. LOCK-TIMEOUT (local
 * only): the scenario waited on another checkout's e2e app for longer than the 20 min cap.
 *
 * Locally (`npm run e2e -- <name>`) it runs exactly ONE scenario, matched by exact file stem; the
 * suite and any multi-scenario selection run remotely (`npm run e2e:remote -- --full | <names>`),
 * because a full local run takes ~100 min of a workstation. `CONDUIT_E2E_LOCAL_FULL=1` is a
 * human-only escape hatch. On CI (GITHUB_ACTIONS) it runs whatever it is given — a shard of the
 * suite. Spec: docs/specs/archive/2026-09-29-remote-e2e-lean-loop.md.
 *
 * Usage:
 *   node test/e2e/run-smoke.mjs <name…> [--names-file f.json] [--json out.json]
 *                                       [--artifacts dir] [--retry] [--quarantine q.json]
 *                                       [--repeat K] [--attempt-base N]
 *
 *   --names-file  JSON array of names, added to the positional ones
 *   --json        result rows `[{ name, status, seconds, attempts }]`, rewritten as each scenario starts
 *                 (UNFINISHED), fails before a retry, and ends;
 *                 in repeat mode each attempt is `{ name, attempt, status, seconds, exit }`
 *   --artifacts   failure artifacts root: each non-PASS attempt's log (and, from the harness, its
 *                 trace and screenshots) lands in <dir>/<name>/attempt-<n>/
 *   --retry       a failed or timed-out unquarantined scenario runs once more; a pass then is FLAKY
 *                 (ignored in repeat mode)
 *   --repeat K    run each scenario K times (K ≥ 1, default 1); every attempt is its own result row
 *   --attempt-base N  first attempt number (integer ≥ 1); implies repeat mode even when K is 1
 *                     so a 1-run shard still disables --retry and emits `attempt`
 *   --quarantine  test/e2e/quarantine.json: a listed scenario that still fails is
 *                 QUARANTINED-FAIL, reported but not failing the run
 *
 * Exit codes: 0 all PASS/SKIP/QUARANTINED-FAIL; 1 a scenario failed (including FLAKY); 2 usage error or local refusal.
 * 69 nothing ran, because a named scenario can't run on this platform (a Mac runs only mac-*).
 */

import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { leftRunning } from './harness-server-teardown.mjs';
import { resolveHcBinary } from './hc-binary.mjs';
import { readPsTable } from './helpers/mac-process-helpers.mjs';
import { platformSelection, profileRoot } from './platform.mjs';
import { findByCmdline, killTree, readProcTable, warmProcessScan } from './proc-table.mjs';
import { discoverScenarios } from './scenario-catalog.mjs';
import {
  applyQuarantine,
  classify,
  finalStatus,
  isGreen,
  killTimerOnLine,
  killTimerStart,
  orphanVictims,
  parseRunnerArgs,
  profilePrefix,
  RUN_MARKER,
  repeatMode,
  resolveSelection,
  selectRunProfiles,
  shouldRetryScenario,
} from './smoke-select.mjs';

/** Settle delay between scenarios: gives the prior Electron process time to fully
 *  release GPU/ConPTY handles and let the CPU quiesce before the next launch. */
const SETTLE_MS = 3000;
/**
 * Runner kill. The harness watchdog (E2E_DEADLINE_MS) fires first so it can save artifacts. Its
 * clock stops while the scenario waits on the e2e lock (`killTimerOnLine`).
 */
const KILL_MS = 210_000;
const DEADLINE_MS = 200_000;
/** How long a teardown gets before it is ended for it. */
const TEARDOWN_MS = 90_000;

const here = dirname(fileURLToPath(import.meta.url));
/** Every app this invocation's scenarios launch carries it (harness `launchElectron`). */
const RUN_ID = `${process.pid}-${randomBytes(4).toString('hex')}`;

/**
 * Kill Electrons left behind by a scenario the runner had to kill itself. `spawnSync`'s timeout
 * only reaches the node child; the Electron it spawned survives, holding GPU/ConPTY handles and
 * CPU — which is what turns ONE wedged scenario into a run of "flaky" timeouts after it.
 *
 * Scoped to THIS invocation's apps (`orphanVictims`): another checkout's scenario may be running,
 * or holding the e2e lock, with the same temp-dir profile prefix, and a developer's own Conduit
 * carries no marker at all.
 */
function sweepOrphanElectrons() {
  if (process.platform === 'linux') return sweepOrphanElectronsPosix(() => readProcTable());
  if (process.platform === 'darwin') return sweepOrphanElectronsPosix(() => readPsTable());
  if (process.platform !== 'win32') return 0;
  const script =
    `@(Get-CimInstance Win32_Process -Filter "Name='electron.exe'" | ` +
    'Select-Object ProcessId, ParentProcessId, CommandLine) | ConvertTo-Json -Compress';
  const r = spawnSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', script], {
    encoding: 'utf8',
    stdio: 'pipe',
  });
  let procs;
  try {
    procs = [JSON.parse(r.stdout || '[]')].flat();
  } catch {
    return 0;
  }
  const pids = orphanVictims(procs, RUN_ID);
  for (const pid of pids) {
    spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' });
  }
  return pids.length;
}

/**
 * Linux and macOS twin of the sweep above: the run's apps (marker on their command line) and any process
 * still carrying this run's profile prefix, each with its tree. Children of a dead root lose their
 * ancestry, so the prefix is what finds them; it embeds this run's id and nothing else's.
 */
function sweepOrphanElectronsPosix(readTable) {
  const needles = [`${RUN_MARKER}=${RUN_ID}`, profilePrefix(RUN_ID)];
  const victims = findByCmdline(readTable(), needles).filter((p) => p.pid !== process.pid);
  const killed = new Set();
  for (const v of victims) {
    for (const pid of killTree(v.pid, { readTable })) killed.add(pid);
  }
  return killed.size;
}

function runProfiles(existingProfiles = new Set()) {
  try {
    return selectRunProfiles(
      readdirSync(profileRoot(), { withFileTypes: true }),
      RUN_ID,
      existingProfiles,
    );
  } catch (e) {
    console.log(`[smoke] profile sweep failed: ${e.message}`);
    return null;
  }
}

/** Where the temp folder is memory, kept profiles starve later runs. A failed run's stay to look into. */
function deleteProfile(dir) {
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  } catch (e) {
    console.log(`[smoke] could not delete the profile ${dir}: ${e.message}`);
  }
}

/**
 * A failure gets the full teardown and shows every step. A pass gets it only when the profile's own
 * records show something left, because it starts an hc core and, on Windows, PowerShell.
 */
async function sweepScenarioServers(profilesBefore, { passed = false } = {}) {
  // Without a snapshot we cannot distinguish this attempt's profiles from cleanly finished ones.
  if (profilesBefore === null) return;
  const root = profileRoot();
  const hcBinary = resolveHcBinary();
  for (const profile of runProfiles(profilesBefore) ?? []) {
    // A standalone server's fixture keeps its user data inside the profile, beside its work.
    const inside = join(root, profile, 'user-data');
    const userData = existsSync(inside) ? inside : join(root, profile);
    if (passed) {
      const left = await leftRunning({ userDataDir: userData, tmpdir: tmpdir() });
      if (left.length === 0) {
        deleteProfile(join(root, profile));
        continue;
      }
      console.log(`[smoke] ${profile}: left running: ${left.join(', ')}`);
    }
    // A separate process bounds even synchronous hc calls and process-table scans.
    const script = `
      import { teardownScenarioServer } from ${JSON.stringify(new URL('./harness-server-teardown.mjs', import.meta.url).href)};
      import { tellsOfLeftover } from ${JSON.stringify(new URL('./smoke-select.mjs', import.meta.url).href)};
      await teardownScenarioServer({
        userDataDir: process.env.E2E_SWEEP_PROFILE,
        tmpdir: process.env.E2E_SWEEP_ROOT,
        env: process.env,
        log: (line) => {
          if (process.env.E2E_SWEEP_PASSED === '1' && !tellsOfLeftover(line)) return;
          console.log('[smoke] ' + process.env.E2E_SWEEP_NAME + ': ' + line);
        },
      });
    `;
    await new Promise((done) => {
      const child = spawn(process.execPath, ['--input-type=module', '-e', script], {
        stdio: ['ignore', 'inherit', 'inherit'],
        windowsHide: true,
        env: {
          ...process.env,
          // The app ran the vendored core; teardown must stop that one, not a global hc on PATH.
          CONDUIT_HC_BINARY: hcBinary,
          E2E_SWEEP_PROFILE: userData,
          E2E_SWEEP_ROOT: tmpdir(),
          E2E_SWEEP_NAME: profile,
          E2E_SWEEP_PASSED: passed ? '1' : '',
        },
      });
      let timedOut = false;
      const timeout = setTimeout(() => {
        timedOut = true;
        child.kill('SIGTERM');
      }, TEARDOWN_MS);
      child.on('error', (e) => {
        clearTimeout(timeout);
        console.log(`[smoke] ${profile}: teardown worker failed: ${e.message}`);
        done();
      });
      child.on('exit', (code, signal) => {
        clearTimeout(timeout);
        if (code !== 0)
          console.log(
            `[smoke] ${profile}: teardown worker exit ${code ?? signal}${timedOut && signal === 'SIGTERM' ? ' (90s limit)' : ''}`,
          );
        done();
      });
    });
  }
}

async function main() {
  const args = parseRunnerArgs(process.argv.slice(2));
  if (args.error) {
    console.log(`[smoke] ${args.error}`);
    process.exit(2);
  }
  const ci = process.env.GITHUB_ACTIONS === 'true';
  const scenarios = discoverScenarios(here);
  const stems = [...scenarios.keys()];
  const requested = [
    ...args.names,
    ...(args.namesFile ? JSON.parse(readFileSync(args.namesFile, 'utf8')) : []),
  ];
  const selection = resolveSelection({
    names: requested,
    stems,
    ci,
    localFull: process.env.CONDUIT_E2E_LOCAL_FULL === '1',
  });
  if ('exit' in selection) {
    console.log(selection.message);
    process.exit(selection.exit);
  }
  const runnable = platformSelection({
    names: selection.names,
    everything: requested.length === 0,
    ci,
  });
  if ('exit' in runnable) {
    console.log(runnable.message);
    process.exit(runnable.exit);
  }
  if (selection.banner) console.log(`${selection.banner}\n`);
  const names = runnable.names;
  const artifactsRoot = args.artifacts ? resolve(args.artifacts) : null;
  const quarantine = args.quarantine ? JSON.parse(readFileSync(args.quarantine, 'utf8')) : null;

  warmProcessScan();
  console.log(`[smoke] Running ${names.length} scenario(s) sequentially...\n`);

  /**
   * One scenario attempt as a child process. Output is buffered (it is only shown for a failure),
   * except the e2e lock's lines: a scenario waiting on another checkout's run must say so live.
   */
  function runAttempt(name, attempt) {
    const profiles = runProfiles();
    const profilesBefore = profiles === null ? null : new Set(profiles);
    const start = Date.now();
    const child = spawn(
      process.execPath,
      ['--experimental-vm-modules', join(here, scenarios.get(name))],
      {
        cwd: join(here, '..', '..'),
        stdio: ['ignore', 'pipe', 'pipe'],
        // CONDUIT_E2E launches the app hidden (main.ts reads it). A scenario run directly, not
        // through this runner, still shows its window for debugging.
        env: {
          ...process.env,
          CONDUIT_E2E: '1',
          E2E_SCENARIO: name,
          E2E_RUN_ID: RUN_ID,
          E2E_ATTEMPT: String(attempt),
          E2E_DEADLINE_MS: String(DEADLINE_MS),
          ...(artifactsRoot ? { E2E_ARTIFACT_DIR: artifactsRoot } : {}),
        },
      },
    );
    const r = { stdout: '', stderr: '', status: null, signal: null };
    let partial = '';
    let timer = killTimerStart(start, { killMs: KILL_MS });
    let lockTimeout = false;
    let kill;
    const arm = () => {
      clearTimeout(kill);
      kill = setTimeout(
        () => {
          if (timer.reason === 'lock-wait') {
            lockTimeout = true;
            console.log(
              `\n  [e2e-lock] lock wait timeout: gave up after ${timer.waitCapMs / 60_000} min waiting for another e2e app`,
            );
          }
          child.kill();
          // It tears down on the first signal; one that hangs in that still has to end.
          kill = setTimeout(() => child.kill('SIGKILL'), TEARDOWN_MS);
        },
        Math.max(0, timer.deadline - Date.now()),
      );
    };
    arm();
    child.stdout.setEncoding('utf8').on('data', (d) => {
      r.stdout += d;
      const lines = (partial + d).split('\n');
      partial = lines.pop();
      for (const line of lines) {
        if (!line.startsWith('[e2e-lock]')) continue;
        console.log(`\n  ${line}`);
        const next = killTimerOnLine(timer, line.trimEnd(), Date.now());
        if (next !== timer) {
          timer = next;
          arm();
        }
      }
    });
    child.stderr.setEncoding('utf8').on('data', (d) => {
      r.stderr += d;
    });
    return new Promise((resolveAttempt) => {
      let done = false;
      const finish = (status, signal) => {
        if (done) return;
        done = true;
        clearTimeout(kill);
        r.status = status;
        r.signal = signal;
        const output = r.stdout + r.stderr;
        const result = classify({ status, signal, output, lockTimeout });
        const seconds = Number(((Date.now() - start) / 1000).toFixed(1));
        resolveAttempt({
          name,
          attempt,
          status: result,
          seconds,
          exit: status ?? signal,
          r,
          output,
          profilesBefore,
        });
      };
      child.on('close', finish);
      // An orphaned Electron can keep the pipes open after the scenario died, so 'close' may never come.
      child.on('exit', (status, signal) => setTimeout(() => finish(status, signal), 2000));
    });
  }

  /** A non-clean attempt: dump its output, keep its log beside the harness's artifacts, sweep. */
  async function afterFailure({ name, attempt, exit, r, output, profilesBefore }) {
    if (r.stdout) process.stdout.write(r.stdout);
    if (r.stderr) process.stderr.write(r.stderr);
    if (artifactsRoot) {
      const dir = join(artifactsRoot, name, `attempt-${attempt}`);
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'log.txt'), `exit ${exit}\n${output}`);
    }
    // Only after a non-clean exit: a scenario that finished normally already shut its app down,
    // and on Windows this sweep costs a PowerShell spawn we don't want on the happy path.
    const swept = sweepOrphanElectrons();
    if (swept > 0) console.log(`  ↳ swept ${swept} orphaned Electron process(es)`);
    await sweepScenarioServers(profilesBefore);
  }

  /** A pass sweeps too: a scenario that ends without `finishScenario` leaves its server running. */
  async function afterAttempt(attempt) {
    if (attempt.status === 'PASS' || attempt.status === 'SKIP')
      await sweepScenarioServers(attempt.profilesBefore, { passed: true });
    else await afterFailure(attempt);
  }

  const settle = () => new Promise((r) => setTimeout(r, SETTLE_MS));
  const ICON = { PASS: '✓', SKIP: '○', FLAKY: '~', 'QUARANTINED-FAIL': 'q' };
  const results = [];
  const flakyFirst = [];
  const mode = repeatMode(args);
  // CON-143: every attempt counts; a pass-on-retry FLAKY would hide a real fail.
  if (mode.active && args.retry) {
    console.log('[smoke] repeat mode: --retry is ignored (every attempt counts)\n');
  }
  const retry = mode.retry;

  /**
   * Puts this scenario's row in the journal, over the one that said it had started. A shard can die at
   * any point, and what the journal says then decides whether a rerun may stand in for the scenario.
   */
  function record(index, row) {
    results[index] = { ...row, status: applyQuarantine(row.name, row.status, quarantine) };
    if (!args.json) return;
    // Renamed into place: half a file would lose every earlier row too.
    writeFileSync(`${args.json}.tmp`, `${JSON.stringify(results, null, 2)}\n`);
    renameSync(`${args.json}.tmp`, args.json);
  }

  for (const name of names) {
    if (mode.active) {
      for (let local = 1; local <= mode.count; local++) {
        const attempt = mode.attemptBase + local - 1;
        const index = results.length;
        process.stdout.write(`  ${name} ... `);
        record(index, { name, attempt, status: 'UNFINISHED', seconds: 0 });
        const last = await runAttempt(name, attempt);
        const status = applyQuarantine(name, last.status, quarantine);
        const exitNote = status === 'FAIL' ? `, exit ${last.exit}` : '';
        console.log(`${ICON[status] ?? '✗'} ${status} (${last.seconds}s${exitNote})`);
        // Before the cleanup, so a job cancelled during it keeps the result.
        record(index, { name, attempt, status, seconds: last.seconds, exit: last.exit });
        await afterAttempt(last);
        if (local < mode.count || name !== names[names.length - 1]) await settle();
      }
      continue;
    }
    const index = results.length;
    process.stdout.write(`  ${name} ... `);
    record(index, { name, status: 'UNFINISHED', seconds: 0, attempts: 1 });
    const first = await runAttempt(name, 1);
    let last = first;
    if (retry && shouldRetryScenario(name, first.status, quarantine)) {
      console.log(`${first.status} (${first.seconds}s, exit ${first.exit}), retrying`);
      record(index, { name, status: first.status, seconds: first.seconds, attempts: 1 });
      await afterFailure(first);
      await settle();
      process.stdout.write(`  ${name} (attempt 2) ... `);
      last = await runAttempt(name, 2);
    }
    const status = applyQuarantine(
      name,
      finalStatus(first.status, last === first ? undefined : last.status),
      quarantine,
    );
    const exitNote = status === 'FAIL' ? `, exit ${last.exit}` : '';
    console.log(`${ICON[status] ?? '✗'} ${status} (${last.seconds}s${exitNote})`);
    if (status === 'FLAKY') {
      flakyFirst.push({ name, firstStatus: first.status, firstSeconds: first.seconds });
    }
    record(index, { name, status, seconds: last.seconds, attempts: last === first ? 1 : 2 });
    await afterAttempt(last);
    if (name !== names[names.length - 1]) await settle();
  }

  const count = (s) => results.filter((r) => r.status === s).length;
  const failed = results.filter((r) => !isGreen(r.status));
  console.log('\n── Summary ──────────────────────────────────────');
  console.log(
    `  ${count('PASS')} passed  ${count('FLAKY')} flaky  ${count('SKIP')} skipped  ` +
      `${count('QUARANTINED-FAIL')} quarantined-failed  ${failed.length} failed`,
  );
  for (const f of flakyFirst) {
    const dir = artifactsRoot ? join(artifactsRoot, f.name, 'attempt-1') : '(no --artifacts)';
    console.log(
      `FLAKY (fails the run): ${f.name} — passed only on retry; first attempt ${f.firstStatus} (${f.firstSeconds}s). Artifacts: ${dir}`,
    );
  }
  console.log('─────────────────────────────────────────────────\n');
  // Nothing remote runs the mac-* scenarios but their own workflow.
  if (failed.length && !ci && process.platform !== 'darwin') {
    console.log(
      '[smoke] A loaded machine fails PTY scenarios the way a regression does. Confirm remotely ' +
        `before debugging: npm run e2e:remote -- ${failed.map((r) => r.name).join(' ')}`,
    );
  }
  process.exit(failed.length ? 1 : 0);
}

await main();
