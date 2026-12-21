/**
 * Process tables for the e2e harness and runner: Linux reads /proc, Windows asks PowerShell. Pure
 * apart from the injected calls, so it is unit-tested without touching the real process list.
 */
import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';

/**
 * One `/proc/<pid>/stat` line. comm is in parentheses and may contain spaces and parentheses, so
 * it runs from the first "(" to the LAST ")"; the fields after it start with the state, then ppid.
 * @param {string} text
 * @returns {{ pid: number, ppid: number, comm: string } | null}
 */
export function parseStat(text) {
  const open = text.indexOf('(');
  const close = text.lastIndexOf(')');
  if (open < 0 || close < open) return null;
  const pid = Number(text.slice(0, open).trim());
  const ppid = Number(
    text
      .slice(close + 1)
      .trim()
      .split(/\s+/)[1],
  );
  if (!Number.isInteger(pid) || !Number.isInteger(ppid)) return null;
  return { pid, ppid, comm: text.slice(open + 1, close) };
}

/**
 * Every numeric /proc entry, with its ppid, comm and command line (NULs as spaces). An entry that
 * exits between the listing and the reads is skipped, not an error.
 * @param {{ readdir?: (p: string) => string[], readFile?: (p: string, enc: 'utf8') => string }} [io]
 * @returns {{ pid: number, ppid: number, comm: string, cmdline: string | null }[]}
 */
export function readProcTable({ readdir = readdirSync, readFile = readFileSync } = {}) {
  const rows = [];
  for (const entry of readdir('/proc')) {
    if (!/^\d+$/.test(entry)) continue;
    try {
      const stat = parseStat(readFile(`/proc/${entry}/stat`, 'utf8'));
      if (!stat) continue;
      const cmdline = readFile(`/proc/${entry}/cmdline`, 'utf8').replaceAll('\0', ' ').trimEnd();
      rows.push({ ...stat, cmdline });
    } catch {
      /* exited mid-scan */
    }
  }
  return rows;
}

/**
 * Every descendant of `rootPid` (not the root), breadth-first. `visited` makes a ppid cycle, which
 * pid reuse can produce, terminate.
 * @param {number} rootPid
 * @param {{ pid: number, ppid: number }[]} table
 * @returns {number[]}
 */
export function descendantsOf(rootPid, table) {
  const children = new Map();
  for (const p of table) {
    if (!children.has(p.ppid)) children.set(p.ppid, []);
    children.get(p.ppid).push(p.pid);
  }
  const visited = new Set([rootPid]);
  const out = [];
  for (let queue = [rootPid]; queue.length; ) {
    const next = [];
    for (const pid of queue) {
      for (const child of children.get(pid) ?? []) {
        if (visited.has(child)) continue;
        visited.add(child);
        out.push(child);
        next.push(child);
      }
    }
    queue = next;
  }
  return out;
}

/**
 * Rows whose command line contains any needle. A row with no readable command line never matches.
 * @param {{ cmdline: string | null }[]} table
 * @param {string[]} needles
 */
export function findByCmdline(table, needles) {
  return table.filter((p) => p.cmdline !== null && needles.some((n) => p.cmdline.includes(n)));
}

/**
 * SIGKILL a process tree on Linux: the descendants leaves-first, then the root, so a child cannot
 * be reparented before its collection. Descendants are read before any signal is sent. A pid that
 * has already exited is skipped. Returns the pids signalled.
 * @param {number} rootPid
 * @param {{ readTable?: () => { pid: number, ppid: number }[], kill?: (pid: number) => void }} [o]
 * @returns {number[]}
 */
export function killTree(
  rootPid,
  { readTable = () => readProcTable(), kill = (pid) => process.kill(pid, 'SIGKILL') } = {},
) {
  const order = [...descendantsOf(rootPid, readTable()).reverse(), rootPid];
  const killed = [];
  for (const pid of order) {
    try {
      kill(pid);
      killed.push(pid);
    } catch {
      /* already gone */
    }
  }
  return killed;
}

const WARM_LIMIT_MS = 60_000;

/**
 * The first Windows PowerShell on a fresh runner takes 2 to 17 s to start, later ones 0.2 s. Paid
 * here, before any scenario, it can't use up the time a scenario's teardown has to list processes.
 * A failure is only logged: each teardown still needs its own answer.
 */
export function warmProcessScan({
  platform = process.platform,
  run = spawnSync,
  log = console.log,
} = {}) {
  if (platform !== 'win32') return;
  const start = Date.now();
  const r = run(
    'powershell.exe',
    [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      `ConvertTo-Json @(Get-CimInstance Win32_Process -Filter 'ProcessId = ${process.pid}' -ErrorAction Stop | Select-Object ProcessId)`,
    ],
    { stdio: 'ignore', windowsHide: true, timeout: WARM_LIMIT_MS },
  );
  const failure = r.error?.code ?? (r.status === 0 ? null : `exit ${r.status ?? r.signal}`);
  log(
    `[smoke] first process scan: ${Date.now() - start} ms${failure ? `, failed: ${failure}` : ''}`,
  );
}
