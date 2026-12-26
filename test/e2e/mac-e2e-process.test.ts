import { describe, expect, it, vi } from 'vitest';
import {
  killMacTree,
  macLeftovers,
  parsePsTable,
  readPsTable,
} from './helpers/mac-process-helpers.mjs';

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

describe('macLeftovers', () => {
  const DIR = '/private/var/folders/x/T/conduit-ud-solo-1-mac-menu-abc';
  const names = { hcSession: 'conduit-0123456789abcdef' };
  const APP_ONLY = '  400     1 /Applications/Conduit.app/Contents/MacOS/Conduit';
  // Only the environment ties a core to its profile once its holders are gone.
  const CORE = `  700     1 /repo/hc serve HC_SESSION=conduit-0123456789abcdef XDG_STATE_HOME=${DIR}/hc/state API_TOKEN=hunter2`;
  const HOLDER =
    '  701   700 /repo/hc hold --socket /tmp/hc-conduit-0123456789abcdef.holder.1.sock';
  const SERVER = `  702     1 node /repo/out/server/main.js --user-data ${DIR}`;
  const ps = (...tables: string[][]) => {
    let n = 0;
    return vi.fn((_bin: string, _args: string[]) => ({
      status: 0,
      signal: null,
      stdout: `${(tables[Math.min(n++, tables.length - 1)] ?? []).join('\n')}\n`,
    }));
  };
  const pids = async (run: ReturnType<typeof ps>, waitMs = 0) =>
    (await macLeftovers(DIR, names, { run, waitMs, pollMs: 1 })).map((p) => p.pid);

  it('finds the server, the holder and a core known only by its environment', async () => {
    const run = ps([APP_ONLY, CORE, HOLDER, SERVER]);
    expect(await pids(run)).toEqual([700, 701, 702]);
    expect(run.mock.calls[0][1].join(' ')).toMatch(/^-\w*E/);
  });

  it('reports pids and programs only, because the environment holds secrets', async () => {
    const left = await macLeftovers(DIR, names, { run: ps([CORE]), waitMs: 0 });
    expect(left).toEqual([{ pid: 700, program: '/repo/hc' }]);
  });

  it('finds a holder on the short socket a long temp path falls back to', async () => {
    const holder =
      '  703     1 /repo/hc hold --socket /Users/me/.local/state/conduit-hc/01234567.holder.2.sock';
    const hcSocket = '/Users/me/.local/state/conduit-hc/01234567.sock';
    const left = await macLeftovers(DIR, { ...names, hcSocket }, { run: ps([holder]), waitMs: 0 });
    expect(left.map((p) => p.pid)).toEqual([703]);
  });

  it('gives a process that is still exiting time to go', async () => {
    expect(await pids(ps([SERVER], [SERVER], [APP_ONLY]), 1_000)).toEqual([]);
  });

  it("ignores another profile's processes and the user's own Conduit", async () => {
    const other = SERVER.replace('-abc', '-xyz');
    expect(await pids(ps([APP_ONLY, other]))).toEqual([]);
  });

  it('rejects when ps fails, so an unread table is never a clean one', async () => {
    const run = vi.fn().mockReturnValue({ status: 1, signal: null, stdout: '' });
    await expect(macLeftovers(DIR, names, { run, waitMs: 0 })).rejects.toThrow('ps exit 1');
  });
});
