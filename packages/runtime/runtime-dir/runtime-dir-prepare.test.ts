import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  promises,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HC_PINNED_VERSION } from '../../workspace/contracts/hc';
import { CURRENT_SHIM_GENERATION, prepareRuntime, type RuntimeFs } from './prepare';

let base: string;
let resourcesDir: string;
let userData: string;

function put(path: string, content: string) {
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, content);
}

/** The installed layout electron-builder's extraResources produce (apps/desktop/packaging/electron-builder.json). */
function seedResources() {
  put(join(resourcesDir, 'runtime', 'node.exe'), 'node-bytes');
  put(join(resourcesDir, 'runtime', 'server', 'main.js'), 'main-js');
  put(join(resourcesDir, 'runtime', 'server', 'supervise.js'), 'supervise-js');
  put(join(resourcesDir, 'runtime', 'hc', 'conduit-hc.exe'), 'hc-bytes');
  put(join(resourcesDir, 'runtime', 'tray', 'conduit-tray.exe'), 'tray-bytes');
  put(join(resourcesDir, 'runtime', 'hc', 'conpty', 'conpty.dll'), 'conpty-bytes');
  put(join(resourcesDir, 'conduit-mcp', 'conduit-mcp-shim.cjs'), 'shim-v1');
}

interface Call {
  op: keyof RuntimeFs;
  args: string[];
}

function recordingFs(overrides: Partial<RuntimeFs> = {}): { fs: RuntimeFs; calls: Call[] } {
  const calls: Call[] = [];
  const real: RuntimeFs = {
    readdir: (p, o) => promises.readdir(p, o),
    access: (p) => promises.access(p),
    mkdir: (p, o) => promises.mkdir(p, o),
    rm: (p, o) => promises.rm(p, o),
    cp: (s, d, o) => promises.cp(s, d, o),
    rename: (f, t) => promises.rename(f, t),
  };
  const wrap =
    <K extends keyof RuntimeFs>(op: K) =>
    (...args: Parameters<Required<RuntimeFs>[K]>) => {
      const strings: unknown[] = args;
      calls.push({ op, args: strings.filter((a): a is string => typeof a === 'string') });
      const impl = (overrides[op] ?? real[op]) as (
        ...a: Parameters<Required<RuntimeFs>[K]>
      ) => unknown;
      return impl(...args);
    };
  return {
    calls,
    fs: {
      readdir: wrap('readdir'),
      access: wrap('access'),
      mkdir: wrap('mkdir'),
      rm: wrap('rm'),
      cp: wrap('cp'),
      rename: wrap('rename'),
    } as RuntimeFs,
  };
}

const options = (fs: RuntimeFs, appVersion = '0.52.0') => ({
  resourcesDir,
  userData,
  appVersion,
  hcVersion: HC_PINNED_VERSION,
  shimVersion: CURRENT_SHIM_GENERATION,
  platform: 'win32' as const,
  fs,
});

const runtime = (...parts: string[]) => join(userData, 'runtime', ...parts);

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'runtime-dir-'));
  resourcesDir = join(base, 'resources');
  userData = join(base, 'userData');
  seedResources();
});
afterEach(() => rmSync(base, { recursive: true, force: true }));

describe('prepareRuntime', () => {
  it('puts what agents are given beside the server, for an Engine that has no Desktop', async () => {
    put(join(resourcesDir, 'conduit-mcp', 'conduit-hook.cjs'), 'hook');
    put(join(resourcesDir, 'conduit-mcp', 'conduit-guide.md'), 'guide');
    const { mainJs } = await prepareRuntime(options(recordingFs().fs));
    const beside = join(mainJs, '..', '..', 'conduit-mcp');
    expect(readFileSync(join(beside, 'conduit-hook.cjs'), 'utf8')).toBe('hook');
    expect(readFileSync(join(beside, 'conduit-guide.md'), 'utf8')).toBe('guide');
  });
  it('starts without a tray when the bundled helper is missing', async () => {
    rmSync(join(resourcesDir, 'runtime', 'tray'), { recursive: true, force: true });
    const prepared = await prepareRuntime({
      resourcesDir,
      userData,
      appVersion: 'missing-tray',
      hcVersion: HC_PINNED_VERSION,
      shimVersion: 1,
      platform: 'win32',
    });
    expect(prepared.trayExe).toBeNull();
  });
  it('publishes the renamed engine beside an immutable legacy runtime', async () => {
    const legacy = runtime('hc', HC_PINNED_VERSION, 'hc.exe');
    put(legacy, 'live-legacy-engine');
    put(join(resourcesDir, 'runtime', 'hc', 'conduit-hc.exe'), 'renamed-engine');
    const { fs, calls } = recordingFs();
    const prepared = await prepareRuntime(options(fs));
    expect(prepared.hcExe).toBe(runtime('conduit-hc', HC_PINNED_VERSION, 'conduit-hc.exe'));
    expect(readFileSync(prepared.hcExe, 'utf8')).toBe('renamed-engine');
    expect(readFileSync(legacy, 'utf8')).toBe('live-legacy-engine');
    expect(calls.filter((c) => c.args.some((p) => p.startsWith(runtime('hc'))))).toEqual([]);
  });
  it('copies macOS binaries, including the shim node, preserving executable modes', async () => {
    put(join(resourcesDir, 'runtime', 'node'), 'mac-node');
    put(join(resourcesDir, 'runtime', 'hc', 'conduit-hc'), 'mac-hc');
    chmodSync(join(resourcesDir, 'runtime', 'node'), 0o755);
    chmodSync(join(resourcesDir, 'runtime', 'hc', 'conduit-hc'), 0o755);
    const prepared = await prepareRuntime({
      ...options(recordingFs().fs),
      platform: 'darwin',
      run: async () => {},
    });
    expect(prepared.nodeExe).toBe(runtime('0.52.0', 'node'));
    expect(prepared.hcExe).toBe(runtime('conduit-hc', HC_PINNED_VERSION, 'conduit-hc'));
    for (const file of [prepared.nodeExe, prepared.hcExe, join(prepared.shimDir, 'node')]) {
      expect(readFileSync(file, 'utf8')).toBe(file === prepared.hcExe ? 'mac-hc' : 'mac-node');
      if (process.platform !== 'win32') expect(statSync(file).mode & 0o777).toBe(0o755);
    }
  });
  it('removes quarantine from each complete staged macOS tree before publishing it', async () => {
    put(join(resourcesDir, 'runtime', 'node'), 'mac-node');
    put(join(resourcesDir, 'runtime', 'hc', 'conduit-hc'), 'mac-hc');
    const cleared: string[] = [];
    const run = vi.fn(async (file: string, args: string[]) => {
      expect(file).toBe('xattr');
      expect(args.slice(0, 2)).toEqual(['-dr', 'com.apple.quarantine']);
      const staging = args[2];
      expect(existsSync(staging)).toBe(true);
      expect(existsSync(staging.slice(0, -4))).toBe(false);
      const node = staging.startsWith(runtime('conduit-hc', `${HC_PINNED_VERSION}.tmp-`))
        ? 'conduit-hc'
        : 'node';
      expect(readFileSync(join(staging, node), 'utf8')).toBe(
        node === 'conduit-hc' ? 'mac-hc' : 'mac-node',
      );
      put(join(staging, 'quarantine-cleared'), 'cleared');
      cleared.push(staging);
    });
    const opts = { ...options(recordingFs().fs), platform: 'darwin' as const, run };
    const prepared = await prepareRuntime(opts);
    expect(cleared.map((path) => path.replace(/-\d+-[0-9a-f-]{36}$/, ''))).toEqual([
      runtime('conduit-hc', `${HC_PINNED_VERSION}.tmp`),
      runtime('0.52.0.tmp'),
      runtime('shim.tmp'),
    ]);
    for (const dir of [
      runtime('conduit-hc', HC_PINNED_VERSION),
      runtime('0.52.0'),
      prepared.shimDir,
    ]) {
      expect(readFileSync(join(dir, 'quarantine-cleared'), 'utf8')).toBe('cleared');
    }
    run.mockClear();
    await prepareRuntime(opts);
    expect(run).not.toHaveBeenCalled();
  });

  it('logs quarantine removal failures and still publishes the copied macOS runtime', async () => {
    put(join(resourcesDir, 'runtime', 'node'), 'mac-node');
    put(join(resourcesDir, 'runtime', 'hc', 'conduit-hc'), 'mac-hc');
    const warn = vi.fn();
    const prepared = await prepareRuntime({
      ...options(recordingFs().fs),
      platform: 'darwin',
      run: async () => {
        throw new Error('permission denied');
      },
      warn,
    });
    expect(readFileSync(prepared.nodeExe, 'utf8')).toBe('mac-node');
    expect(readFileSync(prepared.hcExe, 'utf8')).toBe('mac-hc');
    expect(readFileSync(join(prepared.shimDir, 'node'), 'utf8')).toBe('mac-node');
    expect(warn).toHaveBeenCalledTimes(3);
    for (const dir of [
      runtime('conduit-hc', `${HC_PINNED_VERSION}.tmp`),
      runtime('0.52.0.tmp'),
      runtime('shim.tmp'),
    ]) {
      expect(warn).toHaveBeenCalledWith(expect.stringContaining(dir));
    }
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('permission denied'));
  });

  it.each(['win32', 'linux'] as const)('does not run xattr on %s', async (platform) => {
    put(join(resourcesDir, 'runtime', 'node'), 'posix-node');
    const run = vi.fn(async () => {});
    await prepareRuntime({ ...options(recordingFs().fs), platform, run });
    expect(run).not.toHaveBeenCalled();
  });
  it('copies each runtime dir through a private stage and a rename, never into the final path', async () => {
    const { fs, calls } = recordingFs();
    const prepared = await prepareRuntime(options(fs));

    expect(prepared).toEqual({
      nodeExe: runtime('0.52.0', 'node.exe'),
      superviseJs: runtime('0.52.0', 'server', 'supervise.js'),
      mainJs: runtime('0.52.0', 'server', 'main.js'),
      hcExe: runtime('conduit-hc', HC_PINNED_VERSION, 'conduit-hc.exe'),
      trayExe: runtime('0.52.0', 'tray', 'conduit-tray.exe'),
      shimDir: runtime('shim'),
    });
    expect(readFileSync(prepared.nodeExe, 'utf8')).toBe('node-bytes');
    expect(readFileSync(prepared.mainJs, 'utf8')).toBe('main-js');
    expect(readFileSync(prepared.superviseJs, 'utf8')).toBe('supervise-js');
    expect(readFileSync(prepared.hcExe, 'utf8')).toBe('hc-bytes');
    if (!prepared.trayExe) throw new Error('Expected a prepared tray helper');
    expect(readFileSync(prepared.trayExe, 'utf8')).toBe('tray-bytes');
    expect(
      readFileSync(runtime('conduit-hc', HC_PINNED_VERSION, 'conpty', 'conpty.dll'), 'utf8'),
    ).toBe('conpty-bytes');
    expect(readFileSync(join(prepared.shimDir, 'node.exe'), 'utf8')).toBe('node-bytes');
    expect(readFileSync(join(prepared.shimDir, 'conduit-mcp-shim.cjs'), 'utf8')).toBe('shim-v1');

    const targets = [runtime('0.52.0'), runtime('conduit-hc', HC_PINNED_VERSION), runtime('shim')];
    for (const target of targets) {
      const stage = calls.find((c) => c.op === 'rename' && c.args[1] === target)?.args[0];
      expect(stage).toMatch(/\.tmp-\d+-[0-9a-f-]{36}$/);
      expect(stage && existsSync(stage)).toBe(false);
      expect(existsSync(`${target}.tmp`)).toBe(false);
    }
    const copyDestinations = calls.filter((c) => c.op === 'cp').map((c) => c.args[1]);
    expect(copyDestinations.length).toBeGreaterThan(0);
    for (const destination of copyDestinations) {
      expect(targets.some((t) => destination.startsWith(`${t}.tmp`))).toBe(true);
    }
  });

  it('reuses a complete dir as it is', async () => {
    put(runtime('0.52.0', 'node.exe'), 'already-here');
    put(runtime('0.52.0', 'server', 'main.js'), 'already-main');
    const { fs, calls } = recordingFs();
    await prepareRuntime(options(fs));

    expect(readFileSync(runtime('0.52.0', 'node.exe'), 'utf8')).toBe('already-here');
    expect(readFileSync(runtime('0.52.0', 'server', 'main.js'), 'utf8')).toBe('already-main');
    expect(calls.some((c) => c.op === 'rename' && c.args[1] === runtime('0.52.0'))).toBe(false);
  });

  it('ignores another writer’s .tmp while copying, so a half copy is never kept', async () => {
    put(runtime('0.52.0.tmp', 'half-copied'), 'junk');
    put(runtime('conduit-hc', `${HC_PINNED_VERSION}.tmp`, 'half-copied'), 'junk');
    await prepareRuntime(options(recordingFs().fs));

    expect(existsSync(runtime('0.52.0.tmp', 'half-copied'))).toBe(true);
    expect(existsSync(runtime('0.52.0', 'half-copied'))).toBe(false);
    expect(existsSync(runtime('conduit-hc', HC_PINNED_VERSION, 'half-copied'))).toBe(false);
    expect(readFileSync(runtime('0.52.0', 'node.exe'), 'utf8')).toBe('node-bytes');
  });

  it('writes the shim dir once and never overwrites it, even for a newer app version', async () => {
    await prepareRuntime(options(recordingFs().fs, '0.52.0'));
    writeFileSync(join(resourcesDir, 'conduit-mcp', 'conduit-mcp-shim.cjs'), 'shim-v2');
    writeFileSync(join(resourcesDir, 'runtime', 'node.exe'), 'node-bytes-2');

    const { fs, calls } = recordingFs();
    const prepared = await prepareRuntime(options(fs, '0.53.0'));

    expect(readFileSync(join(prepared.shimDir, 'conduit-mcp-shim.cjs'), 'utf8')).toBe('shim-v1');
    expect(readFileSync(join(prepared.shimDir, 'node.exe'), 'utf8')).toBe('node-bytes');
    expect(
      calls.some((c) => c.args.some((a) => a.startsWith(runtime('shim'))) && c.op !== 'access'),
    ).toBe(false);
    expect(readFileSync(prepared.nodeExe, 'utf8')).toBe('node-bytes-2');
  });

  it('puts a later shim generation in its own dir (D2b)', async () => {
    const prepared = await prepareRuntime({ ...options(recordingFs().fs), shimVersion: 2 });
    expect(prepared.shimDir).toBe(runtime('shim-2'));
    expect(existsSync(join(prepared.shimDir, 'conduit-mcp-shim.cjs'))).toBe(true);
  });

  it('leaves no final dir and no .tmp when a copy fails', async () => {
    const { fs } = recordingFs({
      cp: async (source, destination, o) => {
        if (source.endsWith('server')) throw new Error('disk full');
        await promises.cp(source, destination, o);
      },
    });
    await expect(prepareRuntime(options(fs))).rejects.toThrow('disk full');

    expect(existsSync(runtime('0.52.0'))).toBe(false);
    expect(existsSync(runtime('0.52.0.tmp'))).toBe(false);
  });
});
it('concurrent writers publish complete runtimes without sharing a staging directory', async () => {
  const { fs, calls } = recordingFs();
  const prepared = await Promise.all(Array.from({ length: 8 }, () => prepareRuntime(options(fs))));
  const stages = calls.filter((c) => c.op === 'rename').map((c) => c.args[0]);
  expect(new Set(stages).size).toBe(stages.length);
  for (const app of prepared) {
    expect(readFileSync(app.mainJs, 'utf8')).toBe('main-js');
    expect(readFileSync(app.nodeExe, 'utf8')).toBe('node-bytes');
  }
});

import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';

it('cleans up a dead writer’s private stage while preserving another live one', async () => {
  const writer = spawn(process.execPath, ['-e', 'process.exit(0)']);
  await once(writer, 'exit');
  expect(writer.pid).toBeDefined();
  const dead = runtime(`0.52.0.tmp-${writer.pid}-${randomUUID()}`);
  const live = runtime(`0.52.0.tmp-${process.pid}-${randomUUID()}`);
  put(join(dead, 'partial'), 'old');
  put(join(live, 'partial'), 'current');
  await prepareRuntime(options(recordingFs().fs));
  expect(existsSync(dead)).toBe(false);
  expect(readFileSync(join(live, 'partial'), 'utf8')).toBe('current');
});
it('repairs damaged Lite files before reuse', async () => {
  const opt = { ...options(recordingFs().fs), verify: true };
  const prepared = await prepareRuntime(opt);
  for (const file of [
    prepared.superviseJs,
    prepared.nodeExe,
    prepared.hcExe,
    join(prepared.shimDir, 'node.exe'),
  ])
    put(file, '');
  await prepareRuntime(opt);
  expect(readFileSync(prepared.superviseJs, 'utf8')).toBe('supervise-js');
  expect(readFileSync(prepared.nodeExe, 'utf8')).toBe('node-bytes');
  expect(readFileSync(prepared.hcExe, 'utf8')).toBe('hc-bytes');
  expect(readFileSync(join(prepared.shimDir, 'node.exe'), 'utf8')).toBe('node-bytes');
});
