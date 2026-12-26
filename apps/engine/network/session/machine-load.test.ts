import { cpus, totalmem } from 'node:os';
import { describe, expect, it } from 'vitest';
import { busyPercent, parseVmStat, readCapacity, readMemory, readProcessors } from './machine-load';

describe('how busy the processors were', () => {
  const before = { idle: 1000, total: 4000 };
  it('is the share of the time they were not idle', () => {
    expect(busyPercent(before, { idle: 2000, total: 5000 })).toBe(0);
    expect(busyPercent(before, { idle: 1000, total: 5000 })).toBe(100);
    expect(busyPercent(before, { idle: 1620, total: 5000 })).toBe(38);
  });
  it('is unknown when no time passed', () => {
    expect(busyPercent(before, before)).toBeNull();
  });
  it('is unknown when a sum went down, as when a processor disappears', () => {
    expect(busyPercent(before, { idle: 1200, total: 3000 })).toBeNull();
    // Its idle time left the sum with it, while the others went on counting.
    expect(busyPercent(before, { idle: 500, total: 4100 })).toBeNull();
  });
  it('is read from this machine', () => {
    const { idle, total } = readProcessors();
    expect(idle).toBeGreaterThan(0);
    expect(total).toBeGreaterThan(idle);
  });
});

const APPLE_SILICON = `Mach Virtual Memory Statistics: (page size of 16384 bytes)
Pages free:                                3799.
Pages active:                            417845.
Pages inactive:                          414311.
Pages speculative:                         2474.
Pages throttled:                              0.
Pages wired down:                        150000.
Pages purgeable:                          10000.
"Translation faults":                1154436207.
Pages copy-on-write:                   36442402.
File-backed pages:                       250000.
Anonymous pages:                         600000.
Pages stored in compressor:             1200000.
Pages occupied by compressor:            260000.
`;
const INTEL = `Mach Virtual Memory Statistics: (page size of 4096 bytes)
Pages free:                               60123.
Pages active:                           1400000.
Pages wired down:                        700000.
Pages purgeable:                          50000.
Anonymous pages:                        1500000.
Pages stored in compressor:              900000.
Pages occupied by compressor:            300000.
`;

describe('what vm_stat says is used', () => {
  it('adds up the pages of an Apple silicon Mac', () => {
    expect(parseVmStat(APPLE_SILICON)).toBe((600000 - 10000 + 150000 + 260000) * 16384);
  });
  it('adds up the pages of an Intel Mac', () => {
    expect(parseVmStat(INTEL)).toBe((1500000 - 50000 + 700000 + 300000) * 4096);
  });
  it('is nothing for text it can’t read', () => {
    expect(parseVmStat('')).toBeNull();
    expect(parseVmStat('vm_stat: command not found')).toBeNull();
    expect(parseVmStat(INTEL.replace('page size of 4096 bytes', ''))).toBeNull();
    expect(parseVmStat(INTEL.replace('Anonymous pages', 'Anonyme Seiten'))).toBeNull();
  });
});

it('knows what this machine has', () => {
  expect(readCapacity()).toEqual({
    processors: cpus().length,
    memory: totalmem(),
    arch: process.arch,
  });
});

it('reads the memory of this machine', async () => {
  const memory = await readMemory();
  expect(memory?.total).toBe(totalmem());
  expect(memory?.used).toBeGreaterThan(0);
  expect(memory?.used).toBeLessThan(totalmem());
});
