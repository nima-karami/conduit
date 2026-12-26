/**
 * The macOS process table for the e2e harness and runner, which end an app by pid. Side-effect-free
 * so unit tests can import it. The Linux twin is proc-table.mjs.
 */
import { spawnSync } from 'node:child_process';
import { findByCmdline, killTree } from '../proc-table.mjs';

// `E` adds each process's environment: an hc core whose holders are gone names its profile only there.
const PS_ENV_ARGS = ['-axwwE', '-o', 'pid=', '-o', 'ppid=', '-o', 'command='];
const PS_ARGS = ['-axww', '-o', 'pid=', '-o', 'ppid=', '-o', 'command='];

/**
 * @param {string} text `ps` output of pid, ppid and the whole command line
 * @returns {{ pid: number, ppid: number, comm: string, cmdline: string }[]}
 */
export function parsePsTable(text) {
  return Array.from(text.matchAll(/^[ \t]*(\d+)[ \t]+(\d+)[ \t]+(.+)$/gm), (row) => ({
    pid: Number(row[1]),
    ppid: Number(row[2]),
    comm: row[3].split(' ', 1)[0],
    cmdline: row[3],
  }));
}

/** @param {{ run?: typeof spawnSync, environment?: boolean }} [o] */
export function readPsTable({ run = spawnSync, environment = false } = {}) {
  const r = run('ps', environment ? PS_ENV_ARGS : PS_ARGS, {
    encoding: 'utf8',
    timeout: 15_000,
    maxBuffer: 64 * 1024 * 1024,
  });
  if (r.error) throw r.error;
  if (r.status !== 0) throw new Error(`ps exit ${r.status ?? r.signal}`);
  return parsePsTable(String(r.stdout));
}

/**
 * Kills `rootPid` and its descendants, leaves first. A failed `ps` still kills the root: a live app
 * would restart the server that teardown stops next.
 * @param {number} rootPid
 * @param {{ readTable?: () => { pid: number, ppid: number }[], kill?: (pid: number) => void,
 *   log?: (message: string) => void }} [o]
 * @returns {number[]} the pids signalled
 */
export function killMacTree(
  rootPid,
  { readTable = () => readPsTable(), kill, log = console.error } = {},
) {
  let table = [];
  try {
    table = readTable();
  } catch (e) {
    log(`[harness] process table unavailable, killing only ${rootPid}: ${e?.message ?? e}`);
  }
  return killTree(rootPid, { readTable: () => table, ...(kill ? { kill } : {}) });
}

/**
 * Processes of one profile still running after its teardown, given `waitMs` to finish exiting.
 * Only pid and program come back: the text read here includes environments, which hold secrets.
 * @param {string} userDataDir
 * @param {{ hcSession: string, hcSocket?: string }} names
 * @param {{ run?: typeof spawnSync, waitMs?: number, pollMs?: number }} [o]
 * @returns {Promise<{ pid: number, program: string }[]>}
 */
export async function macLeftovers(
  userDataDir,
  { hcSession, hcSocket },
  { run = spawnSync, waitMs = 5_000, pollMs = 250 } = {},
) {
  const needles = [userDataDir, hcSession];
  // A temp path too long for a socket moves it out of the profile, under a short name.
  if (hcSocket) needles.push(hcSocket.replace(/\.sock$/, ''));
  const deadline = Date.now() + waitMs;
  for (;;) {
    const left = findByCmdline(readPsTable({ run, environment: true }), needles)
      .filter((p) => p.pid !== process.pid)
      .map((p) => ({ pid: p.pid, program: p.comm }));
    if (left.length === 0 || Date.now() >= deadline) return left;
    await new Promise((resolve) => setTimeout(resolve, pollMs));
  }
}
