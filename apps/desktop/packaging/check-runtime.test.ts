import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import checkRuntime from './check-runtime.mjs';

let projectDir = '';
afterEach(() => {
  if (projectDir) rmSync(projectDir, { recursive: true, force: true });
});

function fixture(platform: 'win32' | 'darwin') {
  projectDir = mkdtempSync(join(tmpdir(), 'check-runtime-'));
  const extension = platform === 'win32' ? '.exe' : '';
  const files = [
    `apps/desktop/packaging/vendor/node/node${extension}`,
    'apps/desktop/packaging/vendor/node/LICENSE',
    `apps/desktop/packaging/vendor/hc/conduit-hc${extension}`,
    'apps/desktop/packaging/vendor/hc/LICENSE',
    // The shapes hc's real archives have: a folder on Windows, a file on macOS.
    platform === 'win32'
      ? 'apps/desktop/packaging/vendor/hc/THIRD-PARTY-NOTICES/herdr-core.txt'
      : 'apps/desktop/packaging/vendor/hc/THIRD-PARTY-NOTICES',
    'out/server/main.js',
    'out/server/supervise.js',
    'out/server/folder-process.js',
    'out/server/search-worker.js',
    'out/server/content-search-worker.js',
    'out/server/terminal-lines-worker.js',
    'apps/engine/resources/conduit-mcp/conduit-mcp-shim.cjs',
    'THIRD_PARTY_NOTICES.txt',
  ];
  for (const file of files) {
    mkdirSync(dirname(join(projectDir, file)), { recursive: true });
    writeFileSync(join(projectDir, file), 'fixture');
  }
  return {
    electronPlatformName: platform,
    arch: platform === 'darwin' ? 3 : 1,
    packager: { projectDir },
  };
}

describe('electron-builder runtime preflight', () => {
  it.each(['win32', 'darwin'] as const)('accepts a complete %s runtime', async (platform) => {
    await expect(checkRuntime(fixture(platform))).resolves.toBeUndefined();
  });

  it.each(['win32', 'darwin'] as const)(
    'rejects missing %s binaries with the fetch command',
    async (platform) => {
      const context = fixture(platform);
      rmSync(join(projectDir, 'apps/desktop/packaging/vendor/hc'), { recursive: true });
      await expect(checkRuntime(context)).rejects.toThrow(
        /node apps\/desktop\/packaging\/fetch-runtime\.mjs/,
      );
    },
  );

  it('rejects a missing server build with the build command', async () => {
    const context = fixture('darwin');
    rmSync(join(projectDir, 'out/server'), { recursive: true });
    await expect(checkRuntime(context)).rejects.toThrow(/npm run build/);
    await expect(checkRuntime(context)).rejects.toThrow('out/server/main.js');
  });

  it('rejects a build without the folder process', async () => {
    const context = fixture('darwin');
    rmSync(join(projectDir, 'out/server/folder-process.js'));
    await expect(checkRuntime(context)).rejects.toThrow('out/server/folder-process.js');
  });

  it('rejects a directory in place of a binary', async () => {
    const context = fixture('darwin');
    const binary = join(projectDir, 'apps/desktop/packaging/vendor/node/node');
    rmSync(binary);
    mkdirSync(binary);
    await expect(checkRuntime(context)).rejects.toThrow(
      /node apps\/desktop\/packaging\/fetch-runtime\.mjs/,
    );
  });

  it.each(['win32', 'darwin'] as const)('rejects missing %s hc notices', async (platform) => {
    const context = fixture(platform);
    rmSync(join(projectDir, 'apps/desktop/packaging/vendor/hc/THIRD-PARTY-NOTICES'), {
      recursive: true,
    });
    await expect(checkRuntime(context)).rejects.toThrow(
      'apps/desktop/packaging/vendor/hc/THIRD-PARTY-NOTICES',
    );
  });

  it('rejects Intel macOS instead of shipping arm64 binaries', async () => {
    const context = fixture('darwin');
    await expect(checkRuntime({ ...context, arch: 1 })).rejects.toThrow(/darwin.*x64/);
  });
});
it('requires the packaged Library search worker', async () => {
  const context = fixture('darwin');
  rmSync(join(projectDir, 'out/server/search-worker.js'));
  await expect(checkRuntime(context)).rejects.toThrow('out/server/search-worker.js');
});
