import { describe, expect, it, vi } from 'vitest';
import { killMacTree, parsePsTable, readPsTable } from '../e2e/mac-process-helpers.mjs';

const PS = [
  '    1     0 /sbin/launchd',
  '  500   400 /repo/Electron.app/Contents/MacOS/Electron --user-data-dir=/tmp/p q --x',
  '  501   500 /repo/Electron Helper (GPU).app/Contents/MacOS/Electron Helper (GPU) --type=gpu',
  '  502   501 /bin/bash',
  '99999   400 /Applications/Conduit.app/Contents/MacOS/Conduit',
  '',
].join('\n');

describe('the macOS process table', () => {
  it('reads pid, parent and the whole command line, spaces included', () => {
    const table = parsePsTable(PS);
    expect(table).toHaveLength(5);
    expect(table[1]).toMatchObject({
      pid: 500,
      ppid: 400,
      cmdline: '/repo/Electron.app/Contents/MacOS/Electron --user-data-dir=/tmp/p q --x',
    });
  });

  it('fails loudly when ps fails, so a sweep never reads that as "nothing running"', () => {
    const run = vi.fn().mockReturnValue({ status: 1, signal: null, stdout: '' });
    expect(() => readPsTable({ run })).toThrow('ps exit 1');
  });
});

describe('killMacTree', () => {
  const kill = () => {
    const killed: number[] = [];
    return { killed, kill: (pid: number) => void killed.push(pid) };
  };

  it('kills the app and its descendants, leaves first, and nothing else', () => {
    const k = kill();
    killMacTree(500, { readTable: () => parsePsTable(PS), kill: k.kill });
    expect(k.killed).toEqual([502, 501, 500]);
  });

  it('still kills the app when the table cannot be read', () => {
    const k = kill();
    const log = vi.fn();
    const readTable = () => {
      throw new Error('ps exit 1');
    };
    killMacTree(500, { readTable, kill: k.kill, log });
    expect(k.killed).toEqual([500]);
    expect(log).toHaveBeenCalledOnce();
  });
});
