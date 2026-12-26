import childProcess from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
// @ts-expect-error plain .mjs harness module, no declarations
import * as td from './harness-server-teardown.mjs';

const BS = String.fromCharCode(92);
const DIR = ['C:', 'Users', 'Me', 'AppData', 'Local', 'Temp', 'conduit-ud-solo-1-abc'].join(BS);
const names = td.teardownNames(DIR, 'win32', '/tmp');
const instance = names.hcSession.replace('conduit-', '');

const holder = (inst: string) => ({
  ProcessId: 10,
  Name: 'hc.exe',
  CommandLine: `hc.exe hold --socket ${BS}${BS}.${BS}pipe${BS}herdr-core-me-conduit-${inst}.holder.1.sock`,
});

// See docs/runs/2026-11-02-hc-spike/raw/m21.txt:3-5; only the session token is profile-derived.
const measuredTree = [
  {
    ProcessId: 52852,
    ParentProcessId: 14508,
    Name: 'hc.exe',
    CommandLine: 'C:/outside-the-profile/rtA/hc.exe serve',
  },
  {
    ProcessId: 33024,
    ParentProcessId: 52852,
    Name: 'hc.exe',
    CommandLine: `C:/outside-the-profile/rtA/hc.exe hold --socket ${BS}${BS}.${BS}pipe${BS}herdr-core-karam-${names.hcSession}.holder.f02c7ddd.sock`,
  },
  {
    ProcessId: 52192,
    ParentProcessId: 33024,
    Name: 'OpenConsole.exe',
    CommandLine:
      '"C:/outside-the-profile/rtA/conpty/x64/OpenConsole.exe" --headless --width 200 --height 120 --signal 0x1b0 --server 0x1a0',
  },
];

describe('profileLeftovers', () => {
  it('finds the holder of this profile only', () => {
    const procs = [holder(instance), { ...holder('0000000000000000'), ProcessId: 20 }];
    const ids = td
      .profileLeftovers(procs, DIR, names)
      .map((p: { ProcessId: number }) => p.ProcessId);
    expect(ids).toEqual([10]);
    expect(td.profileLeftovers([procs[1]], DIR, names)).toEqual([]);
  });

  it('finds a process whose command line names the profile dir, any slash or case', () => {
    const upper = { ProcessId: 7, CommandLine: `electron "--user-data-dir=${DIR.toUpperCase()}"` };
    const fwd = { ProcessId: 8, CommandLine: DIR.split(BS).join('/') };
    expect(td.profileLeftovers([upper, fwd], DIR, names)).toHaveLength(2);
  });

  it('ignores unrelated and command-less processes', () => {
    const procs = [
      { ProcessId: 1, CommandLine: null },
      { ProcessId: 2, CommandLine: 'hc.exe serve' },
    ];
    expect(td.profileLeftovers(procs, DIR, names)).toEqual([]);
  });

  it('excludes the teardown process even when its command line names the profile', () => {
    const self = { ProcessId: process.pid, Name: 'node.exe', CommandLine: `node ${DIR}` };
    expect(td.profileLeftovers([self, holder(instance)], DIR, names)).toEqual([holder(instance)]);
  });

  it('finds the measured holder core and ConPTY child, excluding an unrelated core', () => {
    const unrelated = {
      ProcessId: 39244,
      ParentProcessId: 34448,
      CommandLine: 'C:/outside-the-profile/rtB/hc.exe serve',
    };
    expect(
      td
        .profileLeftovers([...measuredTree, unrelated], DIR, names)
        .map((p: { ProcessId: number }) => p.ProcessId),
    ).toEqual([52852, 33024, 52192]);
    expect(td.profileLeftovers([measuredTree[0], unrelated], DIR, names)).toEqual([]);
  });

  it('does not adopt a holder parent with a different executable or command', () => {
    for (const CommandLine of [
      'C:/different/hc.exe serve',
      'C:/outside-the-profile/rtA/hc.exe ls',
    ]) {
      expect(
        td
          .profileLeftovers([{ ...measuredTree[0], CommandLine }, measuredTree[1]], DIR, names)
          .map((p: { ProcessId: number }) => p.ProcessId),
      ).toEqual([33024]);
    }
  });
});

describe('profile process query', () => {
  const scan = (result: unknown) =>
    td.listProfileProcs(DIR, names, { platform: 'win32', run: () => result });

  it('distinguishes a valid empty table from failed or malformed output', () => {
    expect(scan({ status: 0, stdout: '[]' })).toEqual([]);
    expect(scan({ status: 0, stdout: JSON.stringify(measuredTree) })).toEqual(measuredTree);
    for (const stdout of ['', 'not-json', '{}', 'null', '[null]', '[{"ProcessId":4}]']) {
      expect(() => scan({ status: 0, stdout })).toThrow();
    }
    expect(() => scan({ status: 3, stdout: '[]' })).toThrow('PowerShell exit 3');
    expect(() =>
      scan({ status: null, error: Object.assign(new Error('timed out'), { code: 'ETIMEDOUT' }) }),
    ).toThrow('timed out');
  });

  it('asks CIM once for every process and picks the profile itself, so nothing is on argv', () => {
    const calls: string[][] = [];
    const path = String.raw`C:\tmp\profile`;
    const row = (ProcessId: number, ParentProcessId: number, CommandLine: string | null) => ({
      ProcessId,
      ParentProcessId,
      Name: 'p.exe',
      CommandLine,
    });
    const table = [
      row(10, 1, 'parent'),
      row(11, 10, String.raw`app --user-data-dir=c:\TMP\profile`),
      row(12, 11, null),
      row(20, 1, 'app --user-data-dir=C:/tmp/profile'),
      row(30, 1, 'hc.exe x-CONDUIT-0123456789abcdef.holder'),
      row(40, 1, 'unrelated'),
    ];
    const rows = td.listProfileProcs(
      path,
      { hcSession: 'conduit-0123456789abcdef' },
      {
        platform: 'win32',
        run: (_bin: string, args: string[]) => {
          calls.push(args);
          return { status: 0, stdout: JSON.stringify(table) };
        },
      },
    );
    expect(rows.map((p: { ProcessId: number }) => p.ProcessId)).toEqual([10, 11, 12, 20, 30]);
    expect(rows[1]).toEqual(table[1]);
    expect(calls).toHaveLength(1);
    const argv = calls[0].join(' ');
    expect(argv.match(/Get-CimInstance/g)).toHaveLength(1);
    expect(argv).not.toContain(path);
  });
});

it('finishScenario logs an ownHc guard refusal and still exits with the scenario code', async () => {
  const profile = mkdtempSync(join(tmpdir(), 'conduit-unit-'));
  vi.stubEnv('HC_SESSION', 'unit-runner');
  vi.stubEnv('CONDUIT_HC_BINARY', 'unit-test-hc');
  vi.stubEnv('E2E_ARTIFACT_DIR', '');
  const logs: string[] = [];
  try {
    vi.resetModules();
    vi.spyOn(childProcess, 'spawnSync').mockReturnValue({
      pid: 0,
      output: [],
      status: 0,
      signal: null,
      stdout: '',
      stderr: '',
    });
    syncBuiltinESMExports();
    const harness = await import('./harness.mjs');
    vi.spyOn(console, 'error').mockImplementation((...a: unknown[]) => logs.push(a.join(' ')));
    vi.spyOn(process, 'exit').mockImplementation((code) => {
      throw new Error(`scenario exited ${code}`);
    });
    harness.ownHc(profile, ['ls']);
    const derived = td.teardownNames(
      profile,
      process.platform === 'win32' ? 'win32' : 'posix',
      tmpdir(),
    );
    vi.stubEnv('HC_SESSION', derived.hcSession);
    await expect(harness.finishScenario(7)).rejects.toThrow('scenario exited 7');
    expect(logs.join('\n')).toContain('server teardown failed:');
    expect(logs.join('\n')).toContain("refusing the runner's own hc session");
  } finally {
    vi.restoreAllMocks();
    syncBuiltinESMExports();
    vi.unstubAllEnvs();
    rmSync(profile, { recursive: true, force: true });
  }
});

it('cleans other profiles without deleting one whose app shutdown failed', async () => {
  vi.stubEnv('CONDUIT_HC_BINARY', 'unit-test-hc');
  try {
    const { cleanupProfiles } = await import('./harness.mjs');
    const firstError = new Error('first shutdown failed');
    const laterError = new Error('third shutdown failed');
    const calls: string[] = [];
    const profile = (id: string, error?: Error) => ({
      app: {
        cleanup: async () => {
          calls.push(`close ${id}`);
          if (error) throw error;
        },
      },
      server: {
        userData: `/tmp/${id}`,
        stop: async () => {
          calls.push(`delete ${id}`);
        },
      },
    });
    await expect(
      cleanupProfiles(
        profile('first', firstError),
        profile('second'),
        profile('third', laterError),
      ),
    ).rejects.toMatchObject({ cause: firstError, errors: [firstError, laterError] });
    // A terminal of any of them can sit in another's folder, so no folder goes before all have stopped.
    expect(calls).toEqual(['close first', 'close second', 'close third', 'delete second']);
  } finally {
    vi.unstubAllEnvs();
  }
});

describe('teardownScenarioServer leftovers', () => {
  const run = async (listProcs: () => unknown[]) => {
    const logs: string[] = [];
    await td.teardownScenarioServer({
      userDataDir: DIR,
      tmpdir: '/tmp',
      platform: 'win32',
      env: { CONDUIT_HC_BINARY: '/test/conduit-hc' },
      appVersion: '1.0.0',
      stopAll: async () => ({ outcome: 'no-server' }),
      exec: () => ({ status: 0 }),
      listProcs,
      waitMs: 0,
      scanWaitMs: 0,
      log: (...a: unknown[]) => logs.push(a.join(' ')),
    });
    return logs;
  };

  it('says whether the process list did not answer or something still runs', async () => {
    const why = async (listProcs: () => unknown[]) => {
      let said = '';
      await td.teardownScenarioServer({
        userDataDir: DIR,
        tmpdir: '/tmp',
        platform: 'win32',
        env: { CONDUIT_HC_BINARY: '/test/conduit-hc' },
        appVersion: '1.0.0',
        stopAll: async () => ({ outcome: 'no-server' }),
        exec: () => ({ status: 0 }),
        listProcs,
        waitMs: 0,
        scanWaitMs: 0,
        unverified: (reason: string) => {
          said = reason;
        },
        log: () => {},
      });
      return said;
    };
    const silent = () => {
      throw Object.assign(new Error('query timed out'), { code: 'ETIMEDOUT' });
    };
    expect(await why(silent)).toBe('the process list did not answer (ETIMEDOUT)');
    expect(await why(() => [holder(instance)])).toMatch(/^still running: \d+ /);
  });

  it('stops a core that starts after the initial stop commands', async () => {
    let scans = 0;
    let stops = 0;
    let running = false;
    const quiet = await td.teardownScenarioServer({
      userDataDir: DIR,
      tmpdir: '/tmp',
      platform: 'win32',
      env: { CONDUIT_HC_BINARY: '/test/conduit-hc' },
      appVersion: '1.0.0',
      stopAll: async () => ({ outcome: 'no-server' }),
      exec: (_bin: string, args: string[]) => {
        if (args.join(' ') === 'server stop') {
          ++stops;
          running = false;
        }
        return { status: 0 };
      },
      listProcs: () => {
        if (++scans === 2) running = true;
        return running ? [holder(instance)] : [];
      },
      waitMs: 5_000,
      log: () => {},
    });
    expect(stops).toBeGreaterThan(1);
    expect(running).toBe(false);
    expect(quiet).toBe(true);
  });

  it('falls back to the owned PID when systemd cannot stop its late hc service', async () => {
    const dir = '/tmp/conduit-ud-linux-leftovers';
    const names = td.teardownNames(dir, 'linux', '/tmp');
    const own = [`HC_SESSION=${names.hcSession}`, `XDG_STATE_HOME=${names.hcStateHome}`];
    const unit = 'hc-serve-0123abcd.service';
    const calls: string[][] = [];
    const killed: number[] = [];
    const quiet = await td.teardownScenarioServer({
      userDataDir: dir,
      tmpdir: '/tmp',
      platform: 'linux',
      env: { CONDUIT_HC_BINARY: '/test/conduit-hc' },
      appVersion: '1.0.0',
      stopAll: async () => ({ outcome: 'no-server' }),
      exec: (bin: string, args: string[]) => {
        calls.push([bin, ...args]);
        return { status: bin === 'systemctl' ? 1 : 0 };
      },
      linuxProc: {
        readTable: () =>
          [101, 102, 103]
            .filter((pid) => !killed.includes(pid))
            .map((pid) => ({ pid, comm: 'conduit-hc' })),
        readFile: (file: string) => {
          const [, pid, leaf] = /\/proc\/(\d+)\/(\w+)/.exec(file) ?? [];
          if (leaf === 'environ') {
            if (pid === '102') return [own[0], 'XDG_STATE_HOME=/other'].join('\0');
            if (pid === '103') return ['HC_SESSION=conduit-other', own[1]].join('\0');
            return own.join('\0');
          }
          if (leaf === 'cmdline') return '/test/conduit-hc\0serve\0';
          return `0::/user.slice/user-1000.slice/user@1000.service/app.slice/${unit}\n`;
        },
        kill: (pid: number) => killed.push(pid),
      },
      log: () => {},
    });
    expect(quiet).toBe(true);
    expect(calls.filter(([bin]) => bin === 'systemctl')).toEqual([
      ['systemctl', '--user', 'stop', unit],
    ]);
    expect(killed).toEqual([101]);
  });

  it('is silent when the profile has nothing left', async () => {
    expect((await run(() => [])).some((l) => l.includes('STILL RUNNING'))).toBe(false);
  });

  it('names what survived', async () => {
    const logs = await run(() => [holder(instance)]);
    expect(logs.some((l) => l.includes('STILL RUNNING') && l.includes('10 hc.exe'))).toBe(true);
  });

  it('does not report the cleanup worker as a survivor', async () => {
    const logs = await run(() => [
      { ProcessId: process.pid, Name: 'node.exe', CommandLine: `node ${DIR}` },
    ]);
    expect(logs.some((l) => l.includes('STILL RUNNING'))).toBe(false);
  });

  it('reports a process scan failure distinctly from an empty table', async () => {
    const logs = await run(() => {
      throw Object.assign(new Error('query timed out'), { code: 'ETIMEDOUT' });
    });
    expect(logs.join('\n')).toContain('teardown: process scan failed');
    expect(logs.join('\n')).toContain('ETIMEDOUT');
    expect((await run(() => [])).join('\n')).not.toContain('process scan failed');
  });

  const timedOut = () => Object.assign(new Error('query timed out'), { code: 'ETIMEDOUT' });
  const verify = async (listProcs: (timeoutMs: number) => unknown[], scanWaitMs: number) => {
    const logs: string[] = [];
    const verified = await td.teardownScenarioServer({
      userDataDir: DIR,
      tmpdir: '/tmp',
      platform: 'win32',
      env: { CONDUIT_HC_BINARY: '/test/conduit-hc' },
      appVersion: '1.0.0',
      stopAll: async () => ({ outcome: 'no-server' }),
      exec: () => ({ status: 0 }),
      listProcs,
      scanWaitMs,
      log: (...a: unknown[]) => logs.push(a.join(' ')),
    });
    return { verified, logs: logs.join('\n') };
  };

  it('asks again after one scan times out, and verifies on the clean scans that follow', async () => {
    let scans = 0;
    const { verified, logs } = await verify(() => {
      if (++scans === 1) throw timedOut();
      return [];
    }, 10_000);
    expect(verified).toBe(true);
    expect(scans).toBe(3);
    expect(logs).toContain('process scan timed out, asking again');
    expect(logs).not.toContain('process scan failed');
  });

  it('leaves the profile unverified when every scan times out until the deadline', async () => {
    const limits: number[] = [];
    const { verified, logs } = await verify((timeoutMs) => {
      limits.push(timeoutMs);
      throw timedOut();
    }, 1_200);
    expect(verified).toBe(false);
    expect(limits.length).toBeGreaterThan(1);
    expect(Math.max(...limits)).toBeLessThanOrEqual(1_200);
    expect(logs).toContain('process scan failed: ETIMEDOUT');
  });

  it('does not ask again after a scan that failed for another reason', async () => {
    let scans = 0;
    const { verified, logs } = await verify(() => {
      ++scans;
      throw new Error('PowerShell exit 3');
    }, 10_000);
    expect(verified).toBe(false);
    expect(scans).toBe(1);
    expect(logs).toContain('process scan failed: PowerShell exit 3');
  });
});
