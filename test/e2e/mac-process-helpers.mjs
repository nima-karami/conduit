/**
 * The macOS process table for the e2e harness and runner, which end an app by pid. Side-effect-free
 * so unit tests can import it. The Linux twin is proc-table.mjs.
 */
import { spawnSync } from 'node:child_process';
import { killTree } from './proc-table.mjs';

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

/** @param {{ run?: typeof spawnSync }} [o] */
export function readPsTable({ run = spawnSync } = {}) {
  const r = run('ps', PS_ARGS, {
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
