import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { emptySnapshot } from '../../../apps/engine/compose';
import { runServer } from '../../../apps/engine/main';
import { createServices } from '../../../apps/engine/services';
import { prepareRuntime } from '../../../packages/runtime/runtime-dir/prepare';
import { HC_PINNED_VERSION } from '../../../packages/workspace/contracts/hc';

vi.mock('../../../apps/engine/services', () => ({ createServices: vi.fn() }));

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  vi.clearAllMocks();
  vi.unstubAllEnvs();
});

async function start(args: string[], platform: NodeJS.Platform = 'win32') {
  const dir = await mkdtemp(path.join(tmpdir(), 'pkgfix-main-'));
  cleanups.push(() => rm(dir, { recursive: true, force: true }));
  vi.mocked(createServices, { partial: true }).mockReturnValue({
    core: {
      start: async () => ({ state: 'ready', hcVersion: 'test' }),
      beginStopping: async () => {},
      killSessions: async () => 0,
      persist: async () => {},
      idleState: async () => ({ liveTerminals: 0, pendingTimers: false, busyTokens: false }),
      snapshot: emptySnapshot,
    },
    dispatch: async () => ({ result: {} }),
    connected: () => {},
    disconnected: () => {},
    close: async () => {},
  });
  const server = await runServer(['--user-data', dir, ...args], { platform });
  cleanups.push(() => server.close?.() ?? Promise.resolve());
  return vi.mocked(createServices).mock.calls.at(-1)?.[0];
}

describe('server packaged MCP wiring', () => {
  it('accepts a simulated version only in an unpackaged e2e server', async () => {
    expect((await start(['--e2e', '--e2e-app-version', '9.8.7']))?.appVersion).toBe('9.8.7');
    expect((await start(['--e2e-app-version', '9.8.7']))?.appVersion).not.toBe('9.8.7');
    expect(
      (await start(['--e2e', '--shim-dir', '/shim', '--e2e-app-version', '9.8.7']))?.appVersion,
    ).not.toBe('9.8.7');
  });
  it('only reads a local Lite release manifest in E2E mode', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'lite-offer-'));
    cleanups.push(() => rm(root, { recursive: true, force: true }));
    const manifest = path.join(root, 'offer.json');
    const version = '900.0.0';
    const sha256 = 'a'.repeat(64);
    const os = process.arch === 'arm64' ? 'darwin' : 'linux';
    const target = `${os}-${process.arch}`;
    vi.stubEnv('CONDUIT_E2E_LITE_MANIFEST', manifest);
    vi.stubEnv('CONDUIT_E2E', undefined);
    expect((await start(['--e2e'], os))?.liteOffer).toBeUndefined();

    await writeFile(
      manifest,
      JSON.stringify({
        version,
        files: {
          [target]: { name: `conduit-lite-${version}-${target}.tar.gz`, sha256 },
        },
      }),
    );
    vi.stubEnv('CONDUIT_E2E', '1');
    expect((await start([], os))?.liteOffer?.()).toEqual({ version, sha256 });
    expect((await start(['--form', 'full'], os))?.liteOffer).toBeUndefined();
  });

  it.each(['win32', 'darwin'] as const)(
    'the %s MCP executable is the Node file preparation copied',
    async (platform) => {
      const root = await mkdtemp(path.join(tmpdir(), 'shim-copy-'));
      cleanups.push(() => rm(root, { recursive: true, force: true }));
      const resourcesDir = path.join(root, 'resources');
      const binary = platform === 'win32' ? 'node.exe' : 'node';
      for (const [file, content] of [
        [`runtime/${binary}`, 'pinned-node'],
        [`runtime/hc/${platform === 'win32' ? 'conduit-hc.exe' : 'conduit-hc'}`, 'pinned-hc'],
        ['runtime/server/supervise.js', 'supervise'],
        ['conduit-mcp/conduit-mcp-shim.cjs', 'shim'],
      ]) {
        const target = path.join(resourcesDir, file);
        await mkdir(path.dirname(target), { recursive: true });
        await writeFile(target, content);
      }
      const prepared = await prepareRuntime({
        resourcesDir,
        userData: path.join(root, 'profile'),
        appVersion: 'test',
        hcVersion: HC_PINNED_VERSION,
        shimVersion: 1,
        platform,
        run: async () => {},
      });
      const options = await start(['--shim-dir', prepared.shimDir], platform);
      expect(options?.shim.execPath).toBe(path.join(prepared.shimDir, binary));
      expect(await readFile(options?.shim.execPath ?? '', 'utf8')).toBe('pinned-node');
      expect(options?.platform).toBe(platform);
    },
  );

  it('uses the write-once shim generation for install entries and session launch dependencies', async () => {
    const shimDir = path.join('/profile with spaces', 'runtime', 'shim-2');
    const previous = {
      execPath: path.join('/installed app', 'Conduit.exe'),
      shimPath: path.join('/installed app', 'resources', 'conduit-mcp', 'conduit-mcp-shim.cjs'),
    };
    const options = await start([
      '--shim-dir',
      shimDir,
      '--previous-exe',
      previous.execPath,
      '--previous-shim',
      previous.shimPath,
    ]);
    expect(options).toMatchObject({
      shim: {
        execPath: path.join(shimDir, 'node.exe'),
        shimPath: path.join(shimDir, 'conduit-mcp-shim.cjs'),
      },
      packaged: true,
      previousShims: [previous],
    });
  });

  it('keeps the repository shim and disables startup install for unpackaged starts', async () => {
    const options = await start([]);
    expect(options).toMatchObject({
      shim: {
        execPath: process.execPath,
        shimPath: path.resolve(
          __dirname,
          '../../../apps/engine/resources/conduit-mcp/conduit-mcp-shim.cjs',
        ),
      },
      packaged: false,
      previousShims: [],
    });
  });
});
