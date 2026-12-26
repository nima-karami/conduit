import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import pins from '../../../packages/runtime/runtime-pins.json';
import { HC_PINNED_VERSION } from '../../../packages/workspace/contracts/hc';
import { ensurePinned, fetchRuntime, type RuntimePin } from './fetch-runtime.mjs';

const sha = (bytes: string) => createHash('sha256').update(bytes).digest('hex');

let vendorDir: string;
beforeEach(() => {
  vendorDir = mkdtempSync(join(tmpdir(), 'fetch-runtime-'));
});
afterEach(() => rmSync(vendorDir, { recursive: true, force: true }));

const serving = (bytes: string | Buffer) =>
  vi.fn(async (_url: string, file: string) => {
    writeFileSync(file, bytes);
  });

/** Stands in for tar/unzip: the "zip" is a JSON map of entry → contents. */
const fakeExtract = vi.fn(async (zip: string, dir: string) => {
  const entries = JSON.parse(readFileSync(zip, 'utf8')) as Record<string, string>;
  for (const [name, content] of Object.entries(entries)) {
    mkdirSync(join(dir, name, '..'), { recursive: true });
    writeFileSync(join(dir, name), content);
  }
});

const filePin = (bytes: string): RuntimePin => ({
  version: '1.0.0',
  url: 'https://example.test/node.exe',
  sha256: sha(bytes),
  dest: 'node/node.exe',
});

const zipBytes = JSON.stringify({ 'herdr-core.exe': 'hc', 'conpty/conpty.dll': 'dll' });
const zipPin: RuntimePin = {
  version: '1.0.0',
  url: 'https://example.test/hc.zip',
  sha256: sha(zipBytes),
  dest: 'hc',
  archive: 'zip',
  rename: { 'herdr-core.exe': 'hc.exe' },
};

describe('ensurePinned (file)', () => {
  it('fails on a hash mismatch and leaves no file behind', async () => {
    const download = serving('tampered');
    await expect(
      ensurePinned(filePin('genuine'), { vendorDir, download, extractZip: fakeExtract }),
    ).rejects.toThrow(/sha256/);
    expect(existsSync(join(vendorDir, 'node', 'node.exe'))).toBe(false);
    expect(readdirSync(join(vendorDir, 'node'))).toEqual([]);
  });

  it('takes the same bytes from the mirror when the first address is down', async () => {
    const pin = { ...filePin('genuine'), mirror: 'https://mirror.test/node.exe' };
    const from = (mirrored: string) =>
      vi.fn(async (url: string, file: string) => {
        if (url === pin.url) throw new Error('HTTP 503');
        writeFileSync(file, mirrored);
      });
    await expect(ensurePinned(pin, { vendorDir, download: from('other') })).rejects.toThrow(
      /sha256/,
    );
    expect(await ensurePinned(pin, { vendorDir, download: from('genuine') })).toBe('fetched');
    expect(readFileSync(join(vendorDir, 'node', 'node.exe'), 'utf8')).toBe('genuine');
  });

  it('skips the download when the pinned file is present and matches', async () => {
    mkdirSync(join(vendorDir, 'node'));
    writeFileSync(join(vendorDir, 'node', 'node.exe'), 'genuine');
    const download = serving('genuine');
    const result = await ensurePinned(filePin('genuine'), { vendorDir, download });
    expect(result).toBe('skipped');
    expect(download).not.toHaveBeenCalled();
  });

  it('replaces a present file whose hash does not match', async () => {
    mkdirSync(join(vendorDir, 'node'));
    writeFileSync(join(vendorDir, 'node', 'node.exe'), 'stale');
    const result = await ensurePinned(filePin('genuine'), {
      vendorDir,
      download: serving('genuine'),
    });
    expect(result).toBe('fetched');
    expect(readFileSync(join(vendorDir, 'node', 'node.exe'), 'utf8')).toBe('genuine');
  });
});

describe('ensurePinned (zip)', () => {
  it('refreshes a matching archive cache when the executable rename changes', async () => {
    const download = serving(zipBytes);
    await ensurePinned(zipPin, { vendorDir, download, extractZip: fakeExtract });
    const renamed = { ...zipPin, rename: { 'herdr-core.exe': 'conduit-hc.exe' } };
    expect(await ensurePinned(renamed, { vendorDir, download, extractZip: fakeExtract })).toBe(
      'fetched',
    );
    expect(readFileSync(join(vendorDir, 'hc', 'conduit-hc.exe'), 'utf8')).toBe('hc');
    expect(existsSync(join(vendorDir, 'hc', 'hc.exe'))).toBe(false);
  });
  it('fails on a hash mismatch before extracting and leaves nothing behind', async () => {
    fakeExtract.mockClear();
    await expect(
      ensurePinned(zipPin, { vendorDir, download: serving('tampered'), extractZip: fakeExtract }),
    ).rejects.toThrow(/sha256/);
    expect(fakeExtract).not.toHaveBeenCalled();
    expect(readdirSync(vendorDir)).toEqual([]);
  });

  it('checks the extracted binary against the verified archive receipt when no binary pin is published', async () => {
    const deps = { vendorDir, download: serving(zipBytes), extractZip: fakeExtract };
    await ensurePinned(zipPin, deps);
    expect(readFileSync(join(vendorDir, 'hc.sha256'), 'utf8').trim().split('\n')).toEqual([
      zipPin.sha256,
      sha('hc'),
    ]);
    writeFileSync(join(vendorDir, 'hc', 'hc.exe'), 'different');
    expect(await ensurePinned(zipPin, deps)).toBe('fetched');
  });
  it('extracts, applies the renames, and skips the next run', async () => {
    const download = serving(zipBytes);
    expect(await ensurePinned(zipPin, { vendorDir, download, extractZip: fakeExtract })).toBe(
      'fetched',
    );
    expect(readFileSync(join(vendorDir, 'hc', 'hc.exe'), 'utf8')).toBe('hc');
    expect(existsSync(join(vendorDir, 'hc', 'herdr-core.exe'))).toBe(false);
    expect(readFileSync(join(vendorDir, 'hc', 'conpty', 'conpty.dll'), 'utf8')).toBe('dll');
    expect(readdirSync(vendorDir).sort()).toEqual(['hc', 'hc.sha256']);

    download.mockClear();
    expect(await ensurePinned(zipPin, { vendorDir, download, extractZip: fakeExtract })).toBe(
      'skipped',
    );
    expect(download).not.toHaveBeenCalled();
  });
});

describe('ensurePinned (tar.gz)', () => {
  const bytes = JSON.stringify({ 'bin/node': 'node', LICENSE: 'license' });
  const pin = {
    version: '24.18.0',
    url: 'https://example.test/node.tar.gz',
    sha256: sha(bytes),
    dest: 'node',
    archive: 'tar.gz',
    stripComponents: 1,
    rename: { 'bin/node': 'node' },
  } as const;

  it('verifies before extraction and removes an invalid archive', async () => {
    const extractTar = vi.fn(async (archive: string, dir: string) => fakeExtract(archive, dir));
    await expect(
      ensurePinned(pin, { vendorDir, download: serving('bad'), extractTar }),
    ).rejects.toThrow(/sha256/);
    expect(extractTar).not.toHaveBeenCalled();
    expect(readdirSync(vendorDir)).toEqual([]);
  });

  it('extracts a verified archive with its prefix stripped, renames node and reuses it', async () => {
    const extractTar = vi.fn(async (archive: string, dir: string) => fakeExtract(archive, dir));
    const download = serving(bytes);
    expect(await ensurePinned(pin, { vendorDir, download, extractTar })).toBe('fetched');
    expect(readFileSync(join(vendorDir, 'node', 'node'), 'utf8')).toBe('node');
    expect(readFileSync(join(vendorDir, 'node', 'LICENSE'), 'utf8')).toBe('license');
    expect(extractTar).toHaveBeenCalledWith(expect.any(String), expect.any(String), 1);
    expect(await ensurePinned(pin, { vendorDir, download, extractTar })).toBe('skipped');
    expect(download).toHaveBeenCalledTimes(1);
    expect(readdirSync(vendorDir).sort()).toEqual(['node', 'node.sha256']);
  });

  it('refreshes a cached archive to omit the macOS app bundle', async () => {
    const archive = JSON.stringify({
      'herdr-core': 'standalone',
      'Herdr Core.app/Contents/MacOS/herdr-core': 'bundle',
      LICENSE: 'license',
    });
    const macPin = {
      ...pin,
      sha256: sha(archive),
      dest: 'hc',
      rename: { 'herdr-core': 'conduit-hc' },
    };
    const deps = { vendorDir, download: serving(archive), extractTar: fakeExtract };
    await ensurePinned(macPin, deps);
    expect(existsSync(join(vendorDir, 'hc', 'Herdr Core.app'))).toBe(true);

    const standalone = { ...macPin, omit: ['Herdr Core.app'] };
    expect(await ensurePinned(standalone, deps)).toBe('fetched');
    expect(readdirSync(join(vendorDir, 'hc')).sort()).toEqual(['LICENSE', 'conduit-hc']);
    expect(await ensurePinned(standalone, deps)).toBe('skipped');
  });

  it('uses system tar to strip the Node prefix and preserves executable mode through rename', async () => {
    const source = join(vendorDir, 'source');
    mkdirSync(join(source, 'node-dist', 'bin'), { recursive: true });
    writeFileSync(join(source, 'node-dist', 'bin', 'node'), 'executable');
    chmodSync(join(source, 'node-dist', 'bin', 'node'), 0o755);
    writeFileSync(join(source, 'node-dist', 'LICENSE'), 'license');
    const archive = join(vendorDir, 'fixture.tar.gz');
    const tar =
      process.platform === 'win32'
        ? join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe')
        : 'tar';
    execFileSync(tar, ['-czf', archive, '-C', source, 'node-dist']);
    const contents = readFileSync(archive);
    const realPin = { ...pin, sha256: createHash('sha256').update(contents).digest('hex') };
    await ensurePinned(realPin, { vendorDir, download: serving(contents) });
    const binary = join(vendorDir, 'node', 'node');
    expect(readFileSync(binary, 'utf8')).toBe('executable');
    expect(readFileSync(join(vendorDir, 'node', 'LICENSE'), 'utf8')).toBe('license');
    if (process.platform !== 'win32') expect(statSync(binary).mode & 0o777).toBe(0o755);
  });

  it('refuses an extracted binary that does not match binSha256, and leaves nothing behind', async () => {
    const extractTar = vi.fn(async (archive: string, dir: string) => fakeExtract(archive, dir));
    await expect(
      ensurePinned(
        { ...pin, binSha256: sha('not the binary') },
        { vendorDir, download: serving(bytes), extractTar },
      ),
    ).rejects.toThrow(/binSha256/);
    expect(readdirSync(vendorDir)).toEqual([]);
  });

  it('accepts a binary that matches binSha256, and skips the next run while it still matches', async () => {
    const extractTar = vi.fn(async (archive: string, dir: string) => fakeExtract(archive, dir));
    const withBin = { ...pin, binSha256: sha('node') };
    const download = serving(bytes);
    expect(await ensurePinned(withBin, { vendorDir, download, extractTar })).toBe('fetched');
    expect(await ensurePinned(withBin, { vendorDir, download, extractTar })).toBe('skipped');
  });

  it('fetches again a cached archive whose binary no longer matches binSha256', async () => {
    const extractTar = vi.fn(async (archive: string, dir: string) => fakeExtract(archive, dir));
    const withBin = { ...pin, binSha256: sha('node') };
    const download = serving(bytes);
    await ensurePinned(withBin, { vendorDir, download, extractTar });
    writeFileSync(join(vendorDir, 'node', 'node'), 'tampered');
    expect(await ensurePinned(withBin, { vendorDir, download, extractTar })).toBe('fetched');
    expect(readFileSync(join(vendorDir, 'node', 'node'), 'utf8')).toBe('node');
  });

  it('needs exactly one renamed binary to check binSha256 against', async () => {
    const extractTar = vi.fn(async (archive: string, dir: string) => fakeExtract(archive, dir));
    await expect(
      ensurePinned(
        { ...pin, rename: {}, binSha256: sha('node') },
        { vendorDir, download: serving(bytes), extractTar },
      ),
    ).rejects.toThrow(/exactly one binary/);
  });

  it('cleans up after extraction fails and leaves a previously fetched runtime intact', async () => {
    mkdirSync(join(vendorDir, 'node'));
    writeFileSync(join(vendorDir, 'node', 'node'), 'previous');
    writeFileSync(join(vendorDir, 'node.sha256'), 'old-sha');
    await expect(
      ensurePinned(pin, {
        vendorDir,
        download: serving(bytes),
        extractTar: async () => {
          throw new Error('invalid tar');
        },
      }),
    ).rejects.toThrow('invalid tar');
    expect(readFileSync(join(vendorDir, 'node', 'node'), 'utf8')).toBe('previous');
    expect(readdirSync(vendorDir).sort()).toEqual(['node', 'node.sha256']);
  });
});

describe('packages/runtime/runtime-pins.json', () => {
  it('pins the extracted linux binaries, which are what a push verifies against', () => {
    // sha256 of apps/desktop/packaging/vendor/node/node and apps/desktop/packaging/vendor/hc/conduit-hc (the verified linux copies).
    expect(pins['linux-x64'].node.binSha256).toBe(
      '41a74efb34cbde5c7632cdac0cf8bd1a14d0b8d73dc1e82755014d9a9ce70f5c',
    );
    expect(pins['linux-x64'].hc.binSha256).toBe(
      '10efdba04b80f46be9c13a68fc28f9293084456f778f60c49f1ed0e4e6eedbee',
    );
  });

  it('pins node and hc by version and sha256', () => {
    for (const pin of Object.values(pins).flatMap((set) => Object.values(set)) as RuntimePin[]) {
      expect(pin.sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(pin.url).toMatch(/^https:\/\//);
      expect(pin.version).toMatch(/^\d+\.\d+\.\d+$/);
    }
    for (const set of Object.values(pins)) {
      expect(set.node.version).toBe('24.18.0');
      expect(set.hc.version).toBe(HC_PINNED_VERSION);
      expect(Object.values(set.hc.rename)).toEqual([
        set === pins['win32-x64'] ? 'conduit-hc.exe' : 'conduit-hc',
      ]);
    }
    expect(pins['darwin-arm64'].node.sha256).toBe(
      'e1a97e14c99c803e96c7339403282ea05a499c32f8d83defe9ef5ec66f979ed1',
    );
    expect(pins['darwin-arm64'].hc.sha256).toBe(
      '42627cb9328d181b80aaa82f64e4f404fd7df12f9f8c723269d7208d5ea76d09',
    );
  });

  it.each(['win32', 'darwin'] as const)('fetches only the selected %s set', async (platform) => {
    const download = serving('node');
    await fetchRuntime({
      pins: {
        'win32-x64': { node: filePin('node') },
        'darwin-arm64': { node: { ...filePin('node'), dest: 'node/node' } },
      },
      platform,
      arch: platform === 'darwin' ? 'arm64' : 'x64',
      vendorDir,
      download,
      log: () => {},
    });
    expect(readdirSync(join(vendorDir, 'node'))).toEqual([
      platform === 'win32' ? 'node.exe' : 'node',
    ]);
    expect(download).toHaveBeenCalledTimes(1);
  });

  it('rejects unsupported platforms before downloading', async () => {
    const download = serving('node');
    await expect(
      fetchRuntime({
        pins: { 'darwin-arm64': { node: filePin('node') } },
        platform: 'darwin',
        arch: 'x64',
        vendorDir,
        download,
      }),
    ).rejects.toThrow('No pinned runtime for darwin-x64');
    expect(download).not.toHaveBeenCalled();
  });
});
