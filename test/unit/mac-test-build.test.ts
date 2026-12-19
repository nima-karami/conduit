import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import pkg from '../../package.json';
import { buildTestApp, parseArgs, testBuildConfig } from '../../tools/mac-test-build.mjs';

const FEED = 'http://127.0.0.1:8123/';
const SHA256 = 'a'.repeat(64);
const ARGS = { version: '1.0.1', feed: FEED, cert: null, out: 'dist/mac-test/1.0.1' };

let root = '';
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'mac-test-build-'));
  mkdirSync(join(root, 'build'));
  writeFileSync(join(root, 'package.json'), JSON.stringify(pkg));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe('Conduit Test build', () => {
  it('needs a version, a feed and a certificate choice', () => {
    const base = ['--version', '1.0.1', '--feed', FEED];
    expect(parseArgs([...base, '--unsigned'])).toEqual(ARGS);
    expect(parseArgs([...base, '--cert', '/t.p12']).cert).toBe('/t.p12');
    expect(() => parseArgs(base)).toThrow(/--cert/);
    expect(() => parseArgs([...base, '--cert', '/t.p12', '--unsigned'])).toThrow(/--cert/);
    expect(() => parseArgs(['--version', '1', '--feed', FEED, '--unsigned'])).toThrow(/version/);
    expect(() => parseArgs(['--version', '1.0.1', '--feed', 'x', '--unsigned'])).toThrow(/feed/);
  });

  it('has its own identity, profile and feed, and keeps the rest of the real config', () => {
    const config = testBuildConfig(pkg.build, ARGS);
    expect(config).toMatchObject({
      appId: 'com.nimakarami.conduit.test',
      productName: 'Conduit Test',
      extraMetadata: { name: 'conduit-test', version: '1.0.1' },
      publish: { provider: 'generic', url: FEED },
      afterPack: pkg.build.afterPack,
    });
    expect(config.publish).not.toHaveProperty('owner');
    expect(config.mac.extraResources).toEqual(pkg.build.mac.extraResources);
    expect(config.mac.artifactName).toBe('Conduit-Test-${version}-mac-arm64.${ext}');
    expect(config.directories).toEqual({ ...pkg.build.directories, output: ARGS.out });
  });

  it('leaves package.json alone and passes no real credential to the builder', () => {
    const before = readFileSync(join(root, 'package.json'), 'utf8');
    let seen: Record<string, string | undefined> = {};
    let version = '';
    buildTestApp(ARGS, {
      root,
      platform: 'darwin',
      env: { PATH: '/bin', CSC_LINK: 'x', MAC_CSC_LINK: 'x', CONDUIT_MAC_KEYCHAIN: '/real' },
      build: (file, env) => {
        version = JSON.parse(readFileSync(file, 'utf8')).extraMetadata.version;
        seen = env;
      },
    });
    expect(version).toBe('1.0.1');
    expect(seen).toEqual({ PATH: '/bin', CSC_IDENTITY_AUTO_DISCOVERY: 'false' });
    expect(readFileSync(join(root, 'package.json'), 'utf8')).toBe(before);
  });

  it('refuses the real certificate, or one that is not marked as throwaway', () => {
    const cert = join(root, 'cert.p12');
    const deps = { root, platform: 'darwin', env: {}, build: () => {} };
    const sidecar = { sha256: SHA256, password: 'p'.repeat(32) };
    writeFileSync(`${cert}.json`, JSON.stringify(sidecar));
    expect(() => buildTestApp({ ...ARGS, cert }, deps)).toThrow(/throwaway/);
    writeFileSync(`${cert}.json`, JSON.stringify({ ...sidecar, throwaway: true }));
    writeFileSync(join(root, 'build/mac-signing.json'), JSON.stringify({ sha256: SHA256 }));
    expect(() => buildTestApp({ ...ARGS, cert }, deps)).toThrow(/release certificate/);
  });

  it('runs only on a Mac', () => {
    const deps = { root, platform: 'linux', env: {}, build: () => {} };
    expect(() => buildTestApp(ARGS, deps)).toThrow(/Mac/);
  });
});
