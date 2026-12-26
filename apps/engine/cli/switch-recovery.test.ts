import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { sealDirectory } from '@conduit/runtime/runtime-dir/prepare';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { version } from '../../../package.json';
import { install } from './install';
import { launcherText, originKey } from './launcher';
import { main } from './main';
import { uninstall } from './uninstall';

const mocks = vi.hoisted(() => ({
  engine: vi.fn(),
  inspect: vi.fn(),
  profile: vi.fn(),
  service: vi.fn(),
  runtimeUsers: vi.fn(),
}));
vi.mock('./engine', async (original) => ({
  ...(await original<typeof import('./engine')>()),
  engine: mocks.engine,
  inspectEngine: mocks.inspect,
  profile: mocks.profile,
  runtimeUsers: mocks.runtimeUsers,
}));
vi.mock('./launcher', async (original) => ({
  ...(await original<typeof import('./launcher')>()),
  installLock: (fn: () => unknown) => fn(),
}));
vi.mock('./service', () => ({ startsWithComputer: () => ({ set: mocks.service }) }));
vi.mock('node:child_process', async (original) => ({
  ...(await original<typeof import('node:child_process')>()),
  spawnSync: vi.fn(),
}));

let home: string, root: string, command: string, releases: string, kit: string, dir: string;
const origin = 'https://cloud.test',
  digest = 'a'.repeat(64);
const key = (v: string) => `${v}-${digest}-${originKey(origin)}`;
const old = '0.0.1',
  win = process.platform === 'win32';
const argv = process.argv;
const api = { state: async () => ({ state: 'signed_out' }) };
const hello = vi.fn(),
  leaveForUninstall = vi.fn(),
  stopAll = vi.fn(),
  hasAgents = vi.fn();
const live = {
  serverVersion: old,
  cloudOrigin: origin,
  form: 'lite',
  supervisor: { terminal: 'test' },
};

beforeEach(async () => {
  vi.resetAllMocks();
  home = await mkdtemp(join(tmpdir(), 'lite-switch-'));
  dir = join(home, 'profile');
  mocks.profile.mockReturnValue(dir);
  mocks.inspect.mockResolvedValue({
    live,
    hello,
    pipe: { stopAll, hasAgents, leaveForUninstall, api },
  });
  mocks.runtimeUsers.mockResolvedValue([]);
  releases = join(home, 'share', 'conduit-lite');
  root = join(releases, key(old));
  command = join(home, 'bin', win ? 'conduit.cmd' : 'conduit');
  kit = join(home, 'kit');
  for (const folder of [join(dir, 'runtime'), root, join(home, 'bin'), kit])
    await mkdir(folder, { recursive: true });
  await writeFile(join(dir, 'profile-version'), JSON.stringify({ form: 'lite', version: old }));
  await writeFile(command, launcherText(key(old), win));
  for (const path of [root, kit])
    for (const file of ['install.js', 'conduit.js']) await writeFile(join(path, file), 'ok');
  await writeFile(join(root, 'origin'), origin);
  await sealDirectory(root);
  process.argv = ['node', join(kit, 'install.js'), home, origin, version, digest];
  vi.stubEnv('CONDUIT_LITE_UPDATING', '1');
});
afterEach(async () => {
  process.argv = argv;
  vi.unstubAllEnvs();
  await rm(home, { recursive: true, force: true });
});

it('stops a failed replacement before restarting the previous engine', async () => {
  const order: string[] = [];
  mocks.engine
    .mockImplementationOnce(async (_root, _origin, options) => {
      options.started(async () => {
        order.push('stop');
      });
      throw Error('startup failed');
    })
    .mockImplementationOnce(async () => {
      order.push('restore');
      return api;
    });
  await expect(install(kit)).rejects.toThrow('startup failed');
  expect(order).toEqual(['stop', 'restore']);
  expect(mocks.engine).toHaveBeenLastCalledWith(
    root,
    origin,
    expect.objectContaining({ target: old }),
  );
  expect(await readFile(command, 'utf8')).toBe(launcherText(key(old), win));
});
it('does not touch a running engine when an unattended update has no rollback', async () => {
  await rm(join(root, 'origin'));
  await expect(install(kit)).rejects.toThrow(/repair Conduit/);
  expect(mocks.engine).not.toHaveBeenCalled();
  expect(await readFile(command, 'utf8')).toBe(launcherText(key(old), win));
});
it.each([true, false])(
  'recovers once after a pending command exits or is damaged (intact %s)',
  async (intact) => {
    const next = join(releases, key(version));
    await mkdir(next);
    await writeFile(join(next, 'conduit.js'), 'ok');
    await sealDirectory(next);
    if (!intact) await writeFile(join(next, 'conduit.js'), 'damaged');
    await writeFile(join(releases, 'switch-version'), key(version));
    process.argv = ['node', join(root, 'conduit.js'), 'status'];
    mocks.engine.mockResolvedValue(api);
    vi.mocked(spawnSync).mockReturnValue({ status: 1 } as ReturnType<typeof spawnSync>);
    await main();
    expect(spawnSync).toHaveBeenCalledTimes(intact ? 1 : 0);
    expect(mocks.engine).toHaveBeenCalledTimes(1);
    expect(mocks.engine).toHaveBeenCalledWith(root, origin, { command });
    await expect(readFile(join(releases, 'switch-version'))).rejects.toMatchObject({
      code: 'ENOENT',
    });
  },
);
it('never uninstalls a Desktop profile', async () => {
  await writeFile(join(dir, 'profile-version'), JSON.stringify({ version, form: 'full' }));
  await expect(uninstall(root, command, origin, true, async () => true)).rejects.toThrow(/Desktop/);
  expect(mocks.inspect).not.toHaveBeenCalled();
  expect(mocks.service).not.toHaveBeenCalled();
});
it.runIf(!win)('confirms live agents and data separately before changing anything', async () => {
  hasAgents.mockResolvedValue(true);
  const ask = vi.fn().mockResolvedValueOnce(true).mockResolvedValueOnce(false);
  await uninstall(root, command, origin, true, ask);
  expect(ask).toHaveBeenCalledTimes(2);
  expect(leaveForUninstall).not.toHaveBeenCalled();
  expect(stopAll).not.toHaveBeenCalled();
  expect(mocks.service).not.toHaveBeenCalled();
  await uninstall(root, command, origin, false, async () => true);
  expect(leaveForUninstall).toHaveBeenCalledExactlyOnceWith('test');
  expect(leaveForUninstall.mock.invocationCallOrder[0]).toBeLessThan(
    stopAll.mock.invocationCallOrder[0],
  );
  expect(stopAll).toHaveBeenCalledWith('test');
  expect(mocks.service).toHaveBeenCalledWith(false);
  await expect(readFile(command)).rejects.toMatchObject({ code: 'ENOENT' });
  await expect(readFile(join(root, 'origin'))).rejects.toMatchObject({ code: 'ENOENT' });
  expect(await readFile(join(dir, 'profile-version'), 'utf8')).toContain('lite');
});
it.runIf(!win)('deletes data only on explicit confirmation', async () => {
  const ask = vi.fn().mockResolvedValue(true);
  await uninstall(root, command, origin, true, ask);
  expect(ask).toHaveBeenCalledTimes(1);
  await expect(readFile(join(dir, 'profile-version'))).rejects.toMatchObject({ code: 'ENOENT' });
});

it('retains the live worker through a same-version repair and a later reinstall', async () => {
  vi.stubEnv('CONDUIT_LITE_UPDATING', undefined);
  const current = join(releases, key(version));
  await mkdir(current);
  for (const name of ['conduit.js', 'install.js', 'update-worker.js'])
    await writeFile(join(current, name), 'installed');
  await writeFile(join(current, 'origin'), origin);
  await sealDirectory(current);
  await writeFile(command, launcherText(key(version), win));
  await writeFile(join(current, 'conduit.js'), '');
  mocks.inspect.mockResolvedValue({ live: { ...live, serverVersion: version } });
  mocks.engine.mockResolvedValue(api);
  await install(kit, false);
  expect(await readFile(command, 'utf8')).toBe(launcherText(`${key(version)}.repair`, win));
  await install(kit, false);
  expect(await readFile(join(current, 'update-worker.js'), 'utf8')).toBe('installed');
});

it('declining the agent prompt leaves the service, engine and command alone', async () => {
  hasAgents.mockResolvedValue(true);
  await uninstall(root, command, origin, true, async () => false);
  expect(leaveForUninstall).not.toHaveBeenCalled();
  expect(stopAll).not.toHaveBeenCalled();
  expect(mocks.service).not.toHaveBeenCalled();
  expect(await readFile(command, 'utf8')).toBe(launcherText(key(old), win));
});

it.runIf(!win)(
  'starts a stopped Lite profile to process its queue and warns once when offline',
  async () => {
    await queue(true);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      mocks.inspect.mockResolvedValue({
        live: null,
        hello,
        pipe: {
          stopAll,
          hasAgents,
          leaveForUninstall,
          api: { state: async () => ({ state: 'signed_out', removalPending: true }) },
        },
      });
      hello.mockResolvedValueOnce(live).mockResolvedValue(null);
      await uninstall(root, command, origin, false);
      expect(mocks.engine).toHaveBeenCalledWith(root, origin, { command });
      expect(leaveForUninstall).toHaveBeenCalledExactlyOnceWith('test');
      expect(warn).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('stay listed'));
      expect(stopAll).toHaveBeenCalledOnce();
    } finally {
      warn.mockRestore();
    }
  },
);

async function queue(pending: boolean) {
  const device = join(dir, 'network', 'device');
  await mkdir(device, { recursive: true });
  const db = new DatabaseSync(join(device, 'removals.sqlite'));
  db.exec('CREATE TABLE removals (origin TEXT,device TEXT,proof TEXT)');
  if (pending) db.prepare('INSERT INTO removals VALUES(?,?,?)').run(origin, 'old', 'queued');
  db.close();
}
it.runIf(!win)('does not restart an empty queue or an unbound key', async () => {
  await queue(false);
  await writeFile(join(dir, 'network', 'device', 'device.json'), '{}');
  mocks.inspect.mockResolvedValue({ live: null, hello, pipe: {} });
  await uninstall(root, command, origin, false);
  expect(mocks.engine).not.toHaveBeenCalled();
});
it.runIf(!win)('warns once and uninstalls if the queued Engine cannot start', async () => {
  await queue(true);
  mocks.inspect.mockResolvedValue({ live: null, hello, pipe: {} });
  mocks.engine.mockRejectedValue(Error('cannot start'));
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  try {
    await uninstall(root, command, origin, false);
    expect(warn).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('stay listed'));
    await expect(readFile(command)).rejects.toMatchObject({ code: 'ENOENT' });
  } finally {
    warn.mockRestore();
  }
});
it('refuses uninstall if still connected after leave', async () => {
  mocks.inspect.mockResolvedValue({
    live,
    hello,
    pipe: {
      stopAll,
      hasAgents,
      leaveForUninstall,
      api: { state: async () => ({ state: 'connected' }) },
    },
  });
  await expect(uninstall(root, command, origin, false)).rejects.toThrow('did not sign out');
  expect(stopAll).not.toHaveBeenCalled();
});
it('rechecks Lite ownership after startup', async () => {
  await queue(true);
  mocks.inspect.mockResolvedValue({
    live: null,
    hello,
    pipe: { stopAll, hasAgents, leaveForUninstall, api },
  });
  hello.mockResolvedValueOnce({ ...live, form: 'full' });
  await expect(uninstall(root, command, origin, false)).rejects.toThrow(/Desktop/);
  expect(leaveForUninstall).not.toHaveBeenCalled();
  expect(stopAll).not.toHaveBeenCalled();
});

it.runIf(!win)('starts a stopped Lite with a saved membership and no queue', async () => {
  const device = join(dir, 'network', 'device');
  await mkdir(device, { recursive: true });
  await writeFile(
    join(device, 'device.json'),
    JSON.stringify({ id: 'device', certificate: 'saved' }),
  );
  mocks.inspect.mockResolvedValue({
    live: null,
    hello,
    pipe: {
      stopAll,
      hasAgents,
      leaveForUninstall,
      api: { state: async () => ({ state: 'signed_out' }) },
    },
  });
  hello.mockResolvedValueOnce(live).mockResolvedValue(null);
  await uninstall(root, command, origin, false);
  expect(mocks.engine).toHaveBeenCalledWith(root, origin, { command });
  expect(leaveForUninstall).toHaveBeenCalledExactlyOnceWith('test');
});

it.runIf(!win).each(['{', '{"id":"device","certificate":"saved"}'])(
  'uninstalls and warns after local-only sign-out of damaged keys (%s)',
  async (text) => {
    const device = join(dir, 'network', 'device');
    await mkdir(device, { recursive: true });
    await writeFile(join(device, 'device.json'), text);
    mocks.inspect.mockResolvedValue({
      live: null,
      hello,
      pipe: {
        stopAll,
        hasAgents,
        leaveForUninstall,
        api: { state: async () => ({ state: 'signed_out', removalFailed: true }) },
      },
    });
    hello.mockResolvedValueOnce(live).mockResolvedValue(null);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      await uninstall(root, command, origin, false);
      expect(leaveForUninstall).toHaveBeenCalledExactlyOnceWith('test');
      expect(warn).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('stay listed'));
      await expect(readFile(command)).rejects.toMatchObject({ code: 'ENOENT' });
    } finally {
      warn.mockRestore();
    }
  },
);
