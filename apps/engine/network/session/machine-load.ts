import { arch, cpus, freemem, totalmem } from 'node:os';
import { execFile } from '@conduit/node-support/start-process';
import { type MachineCapacity, machineCapacity } from '@conduit/protocol/network/machine-facts';

export type Reading = { idle: number; total: number };

export function readProcessors(): Reading {
  const reading = { idle: 0, total: 0 };
  for (const { times } of cpus()) {
    reading.idle += times.idle;
    reading.total += times.user + times.nice + times.sys + times.idle + times.irq;
  }
  return reading;
}

/** Null on a system that doesn't say. */
export function readCapacity(): MachineCapacity | null {
  const has = { processors: cpus().length, memory: totalmem(), arch: arch() };
  return machineCapacity.safeParse(has).data ?? null;
}

/** Null when the two readings measure nothing, which is not the same as not busy. */
export function busyPercent(before: Reading, after: Reading): number | null {
  const total = after.total - before.total;
  const idle = after.idle - before.idle;
  // The sums go down when a processor disappears.
  if (total <= 0 || idle < 0) return null;
  const busy = 100 * (1 - idle / total);
  return Math.round(Math.min(100, Math.max(0, busy)));
}

/** Bytes used, as Activity Monitor's "Memory Used" counts them. */
export function parseVmStat(text: string): number | null {
  const size = /page size of (\d+) bytes/.exec(text);
  const pages = (name: string) => {
    const found = new RegExp(`^${name}:\\s+(\\d+)\\.`, 'm').exec(text);
    return found ? Number(found[1]) : null;
  };
  const anonymous = pages('Anonymous pages');
  const purgeable = pages('Pages purgeable');
  const wired = pages('Pages wired down');
  const compressed = pages('Pages occupied by compressor');
  if (!size || anonymous === null || purgeable === null || wired === null || compressed === null)
    return null;
  const used = (anonymous - purgeable + wired + compressed) * Number(size[1]);
  return used >= 0 ? used : null;
}

function vmStat(): Promise<string | null> {
  return new Promise((done) => {
    execFile(
      '/usr/bin/vm_stat',
      { timeout: 2000, env: { ...process.env, LC_ALL: 'C' } },
      (error, stdout) => done(error ? null : stdout),
    );
  });
}

export async function readMemory(): Promise<{ used: number; total: number } | null> {
  const total = totalmem();
  let used: number | null;
  // libuv counts only unused pages as free on macOS, so a Mac would always look full.
  if (process.platform === 'darwin') {
    const text = await vmStat();
    used = text === null ? null : parseVmStat(text);
  } else used = total - freemem();
  return used === null || used > total ? null : { used, total };
}
