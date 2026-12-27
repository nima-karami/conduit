// See architecture F12: using the built identity keeps teardown on the endpoint the app starts.
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { connect as netConnect } from 'node:net';
import { basename, join } from 'node:path';
import { c2AuthIfRunning } from './c2-auth.mjs';
import { resolveHcBinary } from './hc-binary.mjs';
import { findByCmdline, killTree, readProcTable } from './proc-table.mjs';

const require = createRequire(import.meta.url);
// An engine built outside out/ (tools/development/web.mjs) brings its own copy.
const runtimeIdentity = () =>
  require(process.env.CONDUIT_E2E_INSTANCE_NAMES ?? '../../out/server/instance-names.js');

// Mirror STOP_ALL_*_TIMEOUT_MS and SERVER_PROTOCOL_GENERATION in packages/workspace/contracts/server-protocol.ts
// (pinned by the unit test).
export const STOP_ALL_CONNECT_TIMEOUT_MS = 5_000;
export const STOP_ALL_ANSWER_TIMEOUT_MS = 20_000;
export const SERVER_PROTOCOL_GENERATION = 1;

const BACKSLASH = String.fromCharCode(92);
const HC_CALL_TIMEOUT_MS = 20_000;

export function teardownNames(userData, platform, tmpdir, options) {
  return runtimeIdentity().instanceNames(userData, platform, tmpdir, options);
}

/**
 * The only hc session this teardown may touch is one a scenario's own profile derives; refusing
 * anything else keeps a bug here from killing the runner's or the developer's real session.
 */
export function assertOwnSession(hcSession, inheritedSession) {
  if (!hcSession.startsWith('conduit-')) {
    throw new Error(`teardown: refusing hc session ${hcSession} (not conduit-*)`);
  }
  if (inheritedSession && hcSession === inheritedSession) {
    throw new Error(`teardown: refusing the runner's own hc session ${hcSession}`);
  }
}

/** Every inherited HC_* dropped (hc would otherwise address the runner's core), then our session and the XDG dirs the app starts its core with. */
export function hcEnv(inherited, names) {
  if (names.hcEndpointError) throw new Error(names.hcEndpointError);
  return runtimeIdentity().coreStartEnv(inherited, names);
}

export function hcCalls(supervisorName) {
  return [
    { args: ['kill', supervisorName], ignore: /not[ _-]?found/i },
    { args: ['server', 'stop'], ignore: /not running/i },
  ];
}

/**
 * @typedef {(bin: string, args: string[], opts: { env: Record<string, string>, timeout: number }) =>
 *   { status: number | null, stdout?: string, stderr?: string, error?: { code?: string } }} Exec
 */

/** @param {{ exec: Exec, bin: string, names: ReturnType<typeof teardownNames>, inheritedEnv: Record<string, string | undefined>, log: (...a: any[]) => void }} o */
export function stopHc({ exec, bin, names, inheritedEnv, log }) {
  assertOwnSession(names.hcSession, inheritedEnv.HC_SESSION);
  const env = hcEnv(inheritedEnv, names);
  for (const { args, ignore } of hcCalls(names.supervisorName)) {
    const r = exec(bin, args, { env, timeout: HC_CALL_TIMEOUT_MS });
    const label = `hc ${args.join(' ')}`;
    if (r.error?.code === 'ENOENT') {
      log(`teardown: hc unavailable (${bin}), skipped`);
      return;
    }
    const text = `${r.stdout ?? ''}${r.stderr ?? ''}`;
    if (r.error) log(`teardown: ${label} failed: ${r.error.code ?? r.error}`);
    else if (r.status === 0) log(`teardown: ${label} ok`);
    else if (ignore.test(text)) log(`teardown: ${label}: nothing to stop`);
    else log(`teardown: ${label} exit ${r.status}: ${text.trim().slice(0, 200)}`);
  }
}

/**
 * C2 `server.stopAll`. Resolves with an outcome; never rejects.
 * @param {{ endpoint: string, appVersion: string, auth?: string, connect?: typeof netConnect,
 *   connectTimeoutMs?: number, answerTimeoutMs?: number }} o
 * @returns {Promise<{ outcome: 'no-server' | 'stopped' | 'closed' | 'timeout' | 'error', detail?: string }>}
 */
export function stopAllViaServer({
  endpoint,
  appVersion,
  auth,
  connect = netConnect,
  connectTimeoutMs = STOP_ALL_CONNECT_TIMEOUT_MS,
  answerTimeoutMs = STOP_ALL_ANSWER_TIMEOUT_MS,
}) {
  return new Promise((resolve) => {
    let settled = false;
    let timer;
    let buf = '';
    const sock = connect(endpoint);
    const done = (value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      sock.destroy();
      resolve(value);
    };
    const send = (id, method, params) =>
      sock.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    timer = setTimeout(
      () => done({ outcome: 'timeout', detail: 'connect/hello' }),
      connectTimeoutMs,
    );
    sock.on('error', (e) => {
      const gone = e.code === 'ENOENT' || e.code === 'ECONNREFUSED';
      done(gone ? { outcome: 'no-server' } : { outcome: 'error', detail: e.code ?? String(e) });
    });
    sock.on('close', () => done({ outcome: 'closed' }));
    sock.on('connect', () =>
      send(1, 'hello', {
        appVersion,
        generation: SERVER_PROTOCOL_GENERATION,
        ...(auth !== undefined ? { auth } : {}),
      }),
    );
    sock.on('data', (chunk) => {
      buf += chunk;
      let nl = buf.indexOf('\n');
      while (nl >= 0 && !settled) {
        const line = buf.slice(0, nl);
        buf = buf.slice(nl + 1);
        nl = buf.indexOf('\n');
        let msg;
        try {
          msg = JSON.parse(line);
        } catch {
          continue;
        }
        if (msg.id === 1) {
          clearTimeout(timer);
          timer = setTimeout(
            () => done({ outcome: 'timeout', detail: 'stopAll answer' }),
            answerTimeoutMs,
          );
          if (msg.error) {
            done({ outcome: 'error', detail: `hello: ${msg.error.message}` });
            return;
          }
          send(2, 'server.stopAll', {});
        } else if (msg.id === 2) {
          done(
            msg.error
              ? { outcome: 'error', detail: msg.error.message }
              : { outcome: 'stopped', detail: `killed ${msg.result?.killed}` },
          );
        }
      }
    });
  });
}

/** @typedef {{ ProcessId: number, ParentProcessId?: number, Name?: string, CommandLine?: string | null }} ProcessRow */

/** See docs/runs/2026-11-02-hc-spike/raw/m21.txt:3-5. */
function executableAndArgs(commandLine) {
  const match = /^(?:"([^"]+)"|(\S+))\s+(.*)$/.exec(
    (commandLine ?? '').toLowerCase().replaceAll(BACKSLASH, '/'),
  );
  return match ? { executable: match[1] ?? match[2], args: match[3] } : null;
}

/**
 * See docs/runs/2026-11-02-hc-spike/raw/m21.txt:3-5 for the core/holder/ConPTY relationship.
 * A core whose holders have all exited is invisible here: its profile link is only in env/XDG,
 * never on a command line.
 * @param {ProcessRow[]} procs
 * @param {string} userDataDir
 * @param {ReturnType<typeof teardownNames>} names
 */
export function profileLeftovers(procs, userDataDir, names) {
  const dir = userDataDir.toLowerCase().replaceAll(BACKSLASH, '/');
  const holderToken = `-${names.hcSession.toLowerCase()}.holder`;
  const matches = procs.filter((p) => {
    // Teardown may itself be a worker whose command line contains this profile.
    if (p.ProcessId === process.pid) return false;
    const cmd = (p.CommandLine ?? '').toLowerCase();
    return cmd.replaceAll(BACKSLASH, '/').includes(dir) || cmd.includes(holderToken);
  });
  const selected = new Set(matches.map((p) => p.ProcessId));
  const holders = new Set(
    matches
      .filter((p) => (p.CommandLine ?? '').toLowerCase().includes(holderToken))
      .map((p) => p.ProcessId),
  );
  const byPid = new Map(procs.map((p) => [p.ProcessId, p]));
  for (const matched of matches) {
    const parent = byPid.get(matched.ParentProcessId);
    const core = executableAndArgs(parent?.CommandLine);
    const child = executableAndArgs(matched.CommandLine);
    if (core && child && core.executable === child.executable && /^serve(?:\s|$)/.test(core.args))
      selected.add(parent.ProcessId);
  }
  return procs.filter(
    (p) =>
      p.ProcessId !== process.pid && (selected.has(p.ProcessId) || holders.has(p.ParentProcessId)),
  );
}

const LEFTOVER_WAIT_MS = 3_000;
const LEFTOVER_POLL_MS = 500;
/** How long teardown may go without a readable process list before the profile is unverified. */
const SCAN_WAIT_MS = 15_000;
/** Under SCAN_WAIT_MS, so a hung listing leaves time to ask again. */
const SCAN_TIMEOUT_MS = 5_000;

/**
 * The processes of one profile, as `{ ProcessId, ParentProcessId, Name, CommandLine }` rows: the
 * ones whose command line names it, plus their parents and children (the core and its holders).
 * Linux reads /proc, macOS uses ps, and Windows asks CIM for every process.
 */
export function listProfileProcs(
  userDataDir,
  names,
  { platform = process.platform, run = spawnSync, timeoutMs = SCAN_WAIT_MS } = {},
) {
  const needles = [
    ...new Set([
      userDataDir,
      userDataDir.replaceAll(BACKSLASH, '/'),
      userDataDir.replaceAll('/', BACKSLASH),
      `-${names.hcSession}.holder`,
    ]),
  ];
  if (platform === 'linux') return profileRows(readProcTable(), needles);
  if (platform === 'darwin') {
    const r = run('ps', ['-axww', '-o', 'pid=', '-o', 'ppid=', '-o', 'command='], {
      encoding: 'utf8',
      timeout: timeoutMs,
      maxBuffer: 64 * 1024 * 1024,
    });
    if (r.error) throw r.error;
    if (r.status !== 0) throw new Error(`ps exit ${r.status ?? r.signal}`);
    const table = Array.from(r.stdout.matchAll(/^[ \t]*(\d+)[ \t]+(\d+)[ \t]+(.+)$/gm), (row) => ({
      pid: Number(row[1]),
      ppid: Number(row[2]),
      comm: row[3].split(' ', 1)[0],
      cmdline: row[3],
    }));
    return profileRows(table, needles);
  }
  if (platform !== 'win32') return [];
  // Each CIM query walks every process, however narrow, so one without a filter is the cheapest.
  const script = `
    $ErrorActionPreference = 'Stop'
    $rows = @(Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,Name,CommandLine -ErrorAction Stop)
    ConvertTo-Json -InputObject @($rows | Select-Object ProcessId,ParentProcessId,Name,CommandLine) -Compress
  `;
  const r = run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
    encoding: 'utf8',
    windowsHide: true,
    timeout: timeoutMs,
    maxBuffer: 64 * 1024 * 1024,
  });
  if (r.error) throw r.error;
  if (r.status !== 0) throw new Error(`PowerShell exit ${r.status ?? r.signal}`);
  const parsed = JSON.parse(r.stdout);
  if (
    !Array.isArray(parsed) ||
    !parsed.every(
      (p) =>
        p !== null &&
        Number.isInteger(p.ProcessId) &&
        Number.isInteger(p.ParentProcessId) &&
        typeof p.Name === 'string' &&
        (p.CommandLine === null || typeof p.CommandLine === 'string'),
    )
  )
    throw new Error('invalid process table');
  // Windows paths compare without case.
  const table = parsed.map((p) => ({
    pid: p.ProcessId,
    ppid: p.ParentProcessId,
    comm: p.Name,
    cmdline: p.CommandLine?.toLowerCase() ?? null,
  }));
  const lower = needles.map((needle) => needle.toLowerCase());
  const picked = new Set(profileRows(table, lower).map((p) => p.ProcessId));
  return parsed.filter((p) => picked.has(p.ProcessId));
}

/**
 * The POSIX half of listProfileProcs: seeds are the processes
 * whose command line holds a needle; the rows are the seeds, their parents and their children,
 * minus this process. Same shape as the Windows rows.
 * @param {{ pid: number, ppid: number, comm: string, cmdline: string | null }[]} table
 * @param {string[]} needles
 * @param {number} [self]
 */
export function profileRows(table, needles, self = process.pid) {
  const seeds = findByCmdline(table, needles).filter((p) => p.pid !== self);
  const seedPids = new Set(seeds.map((p) => p.pid));
  const parentPids = new Set(seeds.map((p) => p.ppid));
  return table
    .filter(
      (p) =>
        p.pid !== self && (seedPids.has(p.pid) || parentPids.has(p.pid) || seedPids.has(p.ppid)),
    )
    .map((p) => ({
      ProcessId: p.pid,
      ParentProcessId: p.ppid,
      Name: p.comm,
      CommandLine: p.cmdline,
    }));
}

const PROBE_TIMEOUT_MS = 2_000;

/** @returns {Promise<boolean>} whether something listens there; rejects when that can't be told */
function listens(endpoint, connect) {
  return new Promise((resolve, reject) => {
    const sock = connect(endpoint);
    const timer = setTimeout(() => {
      sock.destroy();
      reject(new Error(`no answer from ${endpoint}`));
    }, PROBE_TIMEOUT_MS);
    sock.on('connect', () => {
      clearTimeout(timer);
      sock.destroy();
      resolve(true);
    });
    sock.on('error', (e) => {
      clearTimeout(timer);
      if (e.code === 'ENOENT' || e.code === 'ECONNREFUSED') resolve(false);
      else reject(e);
    });
  });
}

function processLives(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    if (e.code === 'ESRCH') return false;
    if (e.code === 'EPERM') return true;
    throw e;
  }
}

const readIfThere = (file) => {
  try {
    return readFileSync(file, 'utf8');
  } catch (e) {
    if (e.code === 'ENOENT') return null;
    throw e;
  }
};

/** The endpoint a core wrote in its lock, refused unless it is this profile's own. */
function recordedCoreEndpoint(text, names, platform) {
  const endpoint = text.trim();
  const own =
    platform === 'win32'
      ? endpoint.startsWith(String.raw`\\.\pipe` + BACKSLASH) && endpoint.includes(names.hcSession)
      : names.hcSocket
        ? endpoint === names.hcSocket
        : endpoint.startsWith('/') && endpoint.endsWith(`/${names.hcSession}.sock`);
  if (!own) throw new Error(`unexpected core.lock: ${endpoint.slice(0, 120)}`);
  return endpoint;
}

/**
 * What still runs for a profile, from its own records: empty when nothing does. It runs no hc
 * command, because each one, `server status` included, starts a core where none is running.
 * Anything the records can't settle counts as left, so the caller does the full teardown.
 * @param {{ userDataDir: string, tmpdir: string, platform?: string, connect?: typeof netConnect,
 *   alive?: (pid: number) => boolean }} o
 * @returns {Promise<string[]>}
 */
export async function leftRunning({
  userDataDir,
  tmpdir,
  platform = process.platform,
  connect = netConnect,
  alive = processLives,
}) {
  try {
    const names = teardownNames(userDataDir, platform, tmpdir);
    const left = [];
    if (await listens(names.serverEndpoint, connect)) left.push('server');
    const state = join(names.hcStateHome, 'herdr-core', names.hcSession);
    const lock = readIfThere(join(state, 'core.lock'));
    if (lock === null) {
      // The server runs inside a core, so a profile that had one must have the core's records.
      if (c2AuthIfRunning(userDataDir) !== undefined) throw new Error('a server ran, no core.lock');
      return left;
    }
    if (await listens(recordedCoreEndpoint(lock, names, platform), connect)) left.push('hc core');
    // Holders outlive a core that crashed. A reused pid only costs one full teardown.
    const terminals = readIfThere(join(state, 'terminals.json'));
    if (terminals === null) throw new Error('no terminals.json');
    const holders = Object.values(JSON.parse(terminals).holder_pids ?? {}).filter(alive);
    if (holders.length > 0) left.push(`hc holder ${holders.join(', ')}`);
    return left;
  } catch (e) {
    return [`unknown (${e?.code ?? e?.message ?? e})`];
  }
}

/**
 * hc can outlive every command-line marker: a systemd service starts with the profile in its
 * environment, and can still be starting when the first server probe runs.
 */
function linuxHcProcesses(names, { readTable = readProcTable, readFile = readFileSync } = {}) {
  return readTable().flatMap(({ pid, comm }) => {
    if (!/^(conduit-hc|herdr-core|hc)$/.test(comm)) return [];
    try {
      const env = readFile(`/proc/${pid}/environ`, 'utf8').split('\0');
      if (
        !env.includes(`HC_SESSION=${names.hcSession}`) ||
        !env.includes(`XDG_STATE_HOME=${names.hcStateHome}`)
      ) {
        return [];
      }
      const [bin, command] = readFile(`/proc/${pid}/cmdline`, 'utf8').split('\0');
      if (
        !/^(conduit-hc|herdr-core|hc)$/.test(basename(bin)) ||
        !['serve', 'hold'].includes(command)
      ) {
        return [];
      }
      const cgroup = readFile(`/proc/${pid}/cgroup`, 'utf8');
      const units = cgroup.match(/\/hc-(?:serve|hold)-[a-f0-9]+\.service(?=\n|$)/g) ?? [];
      return [{ pid, unit: units[0]?.slice(1) }];
    } catch (e) {
      if (['ENOENT', 'ESRCH', 'EACCES', 'EPERM'].includes(e.code)) return [];
      throw e;
    }
  });
}

function stopLinuxHc(processes, log, exec, kill = killTree) {
  for (const { pid, unit } of processes) {
    log(`teardown: stopping late hc ${unit ?? pid}`);
    if (unit) {
      const stopped = exec('systemctl', ['--user', 'stop', unit], {
        timeout: LEFTOVER_WAIT_MS,
      });
      if (stopped.status === 0) continue;
    }
    kill(pid);
  }
}

const realExec = (bin, args, opts) =>
  spawnSync(bin, args, { ...opts, encoding: 'utf8', windowsHide: true });

/**
 * An unowned session or missing pinned engine must fail before teardown can reach another install.
 * @param {{ userDataDir: string, log: (...a: any[]) => void, platform?: string, tmpdir: string,
 *   env?: Record<string, string | undefined>, exec?: Exec, stopAll?: typeof stopAllViaServer,
 *   appVersion?: string, listProcs?: (timeoutMs: number) => ProcessRow[],
 *   waitMs?: number, scanWaitMs?: number, unverified?: (reason: string) => void, linuxProc?: {readTable: typeof readProcTable, readFile: typeof readFileSync, kill: typeof killTree} }} o
 */
export async function teardownScenarioServer({
  userDataDir,
  log,
  tmpdir,
  platform = process.platform,
  env = process.env,
  exec = realExec,
  stopAll = stopAllViaServer,
  appVersion,
  listProcs,
  waitMs = LEFTOVER_WAIT_MS,
  scanWaitMs = SCAN_WAIT_MS,
  unverified = () => {},
  linuxProc,
}) {
  const names = teardownNames(userDataDir, platform, tmpdir);
  assertOwnSession(names.hcSession, env.HC_SESSION);
  const bin = resolveHcBinary({ env, platform });
  try {
    const version =
      appVersion ??
      JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')).version;
    const simulated = exec !== realExec;
    const list =
      listProcs ??
      (simulated ? () => [] : (timeoutMs) => listProfileProcs(userDataDir, names, { timeoutMs }));
    const stop = async (initial = false) => {
      const r = await stopAll({
        endpoint: names.serverEndpoint,
        appVersion: version,
        auth: c2AuthIfRunning(userDataDir),
      });
      log(`teardown: server.stopAll ${r.outcome}${r.detail ? ` (${r.detail})` : ''}`);
      // An hc command can start a fresh core. In the follow-up sweep, only call it when
      // the server or its own endpoint/holder records say there is something to stop.
      if (
        initial ||
        simulated ||
        r.outcome !== 'no-server' ||
        (await leftRunning({ userDataDir, tmpdir, platform })).length
      ) {
        stopHc({ exec, bin, names, inheritedEnv: env, log });
      }
    };
    await stop(true);
    const deadline = Date.now() + waitMs;
    const scanDeadline = Date.now() + scanWaitMs;
    const pause = () => new Promise((resolve) => setTimeout(resolve, LEFTOVER_POLL_MS));
    let quiet = false;
    let seen = '';
    try {
      for (;;) {
        let procs;
        try {
          procs = list(Math.min(SCAN_TIMEOUT_MS, Math.max(1, scanDeadline - Date.now())));
        } catch (e) {
          // No answer says nothing about the profile, so only the deadline turns it into a verdict.
          if (e?.code !== 'ETIMEDOUT' || Date.now() >= scanDeadline) throw e;
          log('teardown: process scan timed out, asking again');
          quiet = false;
          await pause();
          continue;
        }
        const left = profileLeftovers(procs, userDataDir, names);
        const linuxHc =
          platform === 'linux' && (!simulated || linuxProc)
            ? linuxHcProcesses(names, linuxProc)
            : [];
        const endpoints = simulated ? [] : await leftRunning({ userDataDir, tmpdir, platform });
        const survivors = [
          ...left.map((p) => `${p.ProcessId} ${p.Name}`),
          ...linuxHc.map((p) => p.unit ?? String(p.pid)),
          ...endpoints,
        ];
        if (survivors.length === 0) {
          seen = '';
          if (quiet || waitMs === 0) return true;
          quiet = true;
        } else {
          quiet = false;
          seen = survivors.join(', ');
          if (Date.now() >= deadline) {
            log(`teardown: STILL RUNNING for this profile: ${seen}`);
            unverified(`still running: ${seen}`);
            return false;
          }
          if (linuxHc.length) stopLinuxHc(linuxHc, log, exec, linuxProc?.kill);
          await stop();
        }
        // A quiet snapshot can fall between the endpoint probe and a queued service starting.
        await pause();
      }
    } catch (e) {
      const cause = e?.code ?? e?.message ?? e;
      log(`teardown: process scan failed: ${cause}`);
      const why =
        e?.code === 'ETIMEDOUT'
          ? `the process list did not answer (${cause})`
          : `the process scan failed (${cause})`;
      unverified(seen ? `${why}; last seen running: ${seen}` : why);
      return false;
    }
  } catch (e) {
    log(`teardown: failed: ${e?.message || e}`);
    unverified(`teardown failed (${e?.message || e})`);
    return false;
  }
}
