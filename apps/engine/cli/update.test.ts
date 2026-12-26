import { EventEmitter } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { liteUpdate } from './update';
import { installerCommand, runInstaller } from './update-worker';

const spawn = vi.hoisted(() => vi.fn());
vi.mock('node:child_process', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:child_process')>()),
  spawn,
}));
afterEach(() => {
  vi.unstubAllEnvs();
  spawn.mockReset();
});
it('detaches exactly the version offered and refuses downgrades', async () => {
  const root = join(tmpdir(), 'Jane Doe', 'share', 'conduit-lite', 'release');
  vi.stubEnv('CONDUIT_LITE_RELEASE', root);
  vi.stubEnv('CONDUIT_CLOUD_ORIGIN', 'https://cloud.test');
  vi.stubEnv('CONDUIT_LITE_COMMAND', join(tmpdir(), 'Jane Doe', 'bin', 'conduit'));
  const sha256 = 'b'.repeat(64);
  const update = (version: string) => liteUpdate(() => ({ version, sha256 }));
  expect(await update('0.0.1')('0.0.1')).toMatchObject({ ok: false, error: 'stale' });
  expect(await update('900.0.0')('901.0.0')).toMatchObject({ ok: false, error: 'invalid' });
  expect(spawn).not.toHaveBeenCalled();
  const unref = vi.fn();
  spawn.mockImplementation(() => {
    const child = Object.assign(new EventEmitter(), { unref });
    queueMicrotask(() => child.emit('spawn'));
    return child;
  });
  expect((await update('900.0.0')('900.0.0')).ok).toBe(true);
  expect(spawn).toHaveBeenCalledWith(
    process.execPath,
    [join(root, 'update-worker.js'), '900.0.0', sha256, 'https://cloud.test'],
    expect.objectContaining({ detached: true, stdio: 'ignore', windowsHide: true, cwd: root }),
  );
  expect(unref).toHaveBeenCalledOnce();
});
it('uses the Windows installer with a process-scoped policy and one path argument', () => {
  const path = join(tmpdir(), 'Jane Doe');
  expect(installerCommand(path, true)).toEqual([
    'powershell.exe',
    '-NoProfile',
    '-NonInteractive',
    '-ExecutionPolicy',
    'Bypass',
    '-File',
    join(path, 'install.ps1'),
  ]);
});
it.runIf(process.platform !== 'win32')(
  'records the detached installer outcome without command output',
  async () => {
    const home = await mkdtemp(join(tmpdir(), 'update status '));
    try {
      await writeFile(join(home, 'install.sh'), 'echo private; exit 7');
      expect(runInstaller(home, home, ['1.0.0', 'a'.repeat(64), 'https://cloud.test'])).toBe(7);
      expect(JSON.parse(await readFile(join(home, 'update-result.json'), 'utf8'))).toEqual({
        version: '1.0.0',
        status: 7,
      });
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  },
);

import { failedUpdate } from './update';

it('reports a failed detached update until that version or a later version is running', async () => {
  const root = await mkdtemp(join(tmpdir(), 'result-'));
  try {
    const release = join(root, 'active');
    const file = join(root, 'update-result.json');
    expect(failedUpdate(release, '1.0.0')).toBeUndefined();
    await writeFile(file, JSON.stringify({ version: '1.2.0', status: 1 }));
    expect(failedUpdate(release, '1.0.0')).toEqual({ version: '1.2.0' });
    await writeFile(file, JSON.stringify({ version: '1.2.0', status: 78 }));
    expect(failedUpdate(release, '1.0.0')).toEqual({ version: '1.2.0', reason: 'repair_required' });
    expect(failedUpdate(release, '1.2.0')).toBeUndefined();
    expect(failedUpdate(release, '1.3.0')).toBeUndefined();
    await writeFile(file, JSON.stringify({ version: '1.2.0', status: 0 }));
    expect(failedUpdate(release, '1.0.0')).toBeUndefined();
  } finally {
    await rm(root, { recursive: true });
  }
});

it('keeps a Lite update exclusive through worker exit and releases it after spawn failure', async () => {
  vi.stubEnv('CONDUIT_LITE_RELEASE', join(tmpdir(), `conduit-update-${process.pid}`, 'active'));
  vi.stubEnv('CONDUIT_LITE_COMMAND', join(tmpdir(), 'bin', 'conduit'));
  vi.stubEnv('CONDUIT_CLOUD_ORIGIN', 'https://cloud.test');
  const update = liteUpdate(() => ({ version: '900.0.0', sha256: 'c'.repeat(64) }));
  const start = () => update('900.0.0');
  const child = Object.assign(new EventEmitter(), { unref: vi.fn() });
  spawn.mockImplementationOnce(() => {
    queueMicrotask(() => child.emit('spawn'));
    return child;
  });
  expect((await start()).ok).toBe(true);
  expect(await start()).toEqual({
    ok: true,
    value: { version: '900.0.0', since: expect.any(Number) },
  });
  expect(spawn).toHaveBeenCalledOnce();
  child.emit('exit', 1);
  spawn.mockImplementationOnce(() => {
    throw Error('cannot start');
  });
  expect(await start()).toMatchObject({ ok: false, error: 'machine_needs_update' });
  const next = Object.assign(new EventEmitter(), { unref: vi.fn() });
  spawn.mockImplementationOnce(() => {
    queueMicrotask(() => next.emit('spawn'));
    return next;
  });
  expect((await start()).ok).toBe(true);
  next.emit('exit', 0);
  expect(spawn).toHaveBeenCalledTimes(3);
});

it('clears a stale failure before starting the retry worker', async () => {
  const home = await mkdtemp(join(tmpdir(), 'retry-'));
  try {
    const active = join(home, 'active');
    const version = '900.0.0';
    const file = join(home, 'update-result.json');
    const record = JSON.stringify({ version, status: 1 });
    await writeFile(file, record);
    vi.stubEnv('CONDUIT_LITE_RELEASE', active);
    vi.stubEnv('CONDUIT_CLOUD_ORIGIN', 'https://cloud.test');
    vi.stubEnv('CONDUIT_LITE_COMMAND', join(home, 'bin', 'conduit'));
    const update = liteUpdate(() => ({ version, sha256: 'c'.repeat(64) }));
    const child = Object.assign(new EventEmitter(), { unref: vi.fn() });
    const atSpawn = vi.fn();
    spawn.mockImplementationOnce(() => {
      atSpawn(failedUpdate(active, '1.0.0'));
      queueMicrotask(() => child.emit('spawn'));
      return child;
    });
    expect(failedUpdate(active, '1.0.0')).toEqual({ version });
    expect((await update(version)).ok).toBe(true);
    expect(atSpawn).toHaveBeenCalledWith(undefined);
    await writeFile(file, record);
    expect(await update(version)).toEqual({
      ok: true,
      value: { version, since: expect.any(Number) },
    });
    expect(failedUpdate(active, '1.0.0')).toEqual({ version });
    child.emit('exit', 1);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

import { currentUpdate, holdUpdate } from './update-state';

it('a restarted engine sees the same worker until the OS releases the lock', async () => {
  const home = await mkdtemp(join(tmpdir(), 'worker-state-'));
  try {
    const root = join(home, 'release');
    vi.stubEnv('CONDUIT_LITE_RELEASE', root);
    const done = holdUpdate(home, '2.0.0', 1234);
    try {
      const active = { version: '2.0.0', since: 1234 };
      expect(currentUpdate(root)).toEqual(active);
      const restarted = liteUpdate(() => null);
      expect(restarted.running()).toEqual(active);
      expect(await restarted('3.0.0')).toEqual({ ok: true, value: active });
      expect(spawn).not.toHaveBeenCalled();
    } finally {
      done();
    }
    expect(currentUpdate(root)).toBeUndefined();
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});
