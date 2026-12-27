import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as esbuild from 'esbuild';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import packaging from '../../apps/desktop/packaging/electron-builder.json';
import pkg from '../../package.json';
import { buildTestApp, compiledVersion, parseArgs, testBuildConfig } from './mac-test-build.mjs';

const FEED = 'http://127.0.0.1:8123/';
const SHA256 = 'a'.repeat(64);
const ARGS = { version: '1.0.1', feed: FEED, cert: null, out: 'dist/mac-test/1.0.1' };

let root = '';
let temp = '';
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'mac-test-build-')));
  temp = join(root, 'temp');
  for (const dir of [
    'temp',
    'apps/desktop/packaging/vendor/node',
    'apps/engine',
    'node_modules/dep',
    'packages/client/node_modules/dep',
  ]) {
    mkdirSync(join(root, dir), { recursive: true });
  }
  writeFileSync(join(root, 'package.json'), JSON.stringify(pkg));
  writeFileSync(join(root, pkg.build.extends), JSON.stringify(packaging));
  writeFileSync(join(root, 'apps/engine/main.ts'), 'uncommitted work');
  writeFileSync(join(root, 'apps/desktop/packaging/vendor/node/node'), 'runtime');
  writeFileSync(join(root, 'node_modules/dep/index.js'), 'dependency');
  writeFileSync(join(root, 'packages/client/package.json'), '{}');
  writeFileSync(join(root, 'packages/client/node_modules/dep/index.js'), 'its own version');
  vi.stubEnv('TMPDIR', temp);
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

const serverBundle = (version: string) => `// package.json\nvar version = "${version}";\n`;

/** Stands in for npm and electron-builder: compiles package.json's version in, then packs it. */
function fakeBuild({ compiled = (version: string) => version, fail = '' } = {}) {
  const seen = { projects: [] as string[], env: {} as Record<string, string | undefined> };
  const step = (name: string, project: string) => {
    seen.projects.push(project);
    if (fail === name) throw new Error(`${name} failed`);
  };
  return {
    seen,
    deps: {
      root,
      platform: 'darwin',
      env: { PATH: '/bin' } as Record<string, string | undefined>,
      run: () =>
        [
          'package.json',
          'apps/desktop/packaging/electron-builder.json',
          'apps/engine/main.ts',
          'packages/client/package.json',
          'deleted.ts',
          '',
        ].join('\0'),
      compile(project: string) {
        step('compile', project);
        expect(readFileSync(join(project, 'apps/engine/main.ts'), 'utf8')).toBe('uncommitted work');
        expect(existsSync(join(project, 'apps/desktop/packaging/vendor/node/node'))).toBe(true);
        expect(existsSync(join(project, 'node_modules/dep/index.js'))).toBe(true);
        expect(
          readFileSync(join(project, 'packages/client/node_modules/dep/index.js'), 'utf8'),
        ).toBe('its own version');
        const { version } = JSON.parse(readFileSync(join(project, 'package.json'), 'utf8'));
        mkdirSync(join(project, 'out/server'), { recursive: true });
        writeFileSync(join(project, 'out/server/main.js'), serverBundle(compiled(version)));
      },
      pack(project: string, configFile: string, env: Record<string, string | undefined>) {
        step('pack', project);
        seen.env = env;
        const { directories } = JSON.parse(readFileSync(configFile, 'utf8'));
        const server = join(
          directories.output,
          'mac-arm64/Conduit Test.app/Contents/Resources/runtime/server',
        );
        mkdirSync(server, { recursive: true });
        copyFileSync(join(project, 'out/server/main.js'), join(server, 'main.js'));
      },
    },
  };
}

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
    const config = testBuildConfig(packaging, ARGS);
    expect(config).toMatchObject({
      appId: 'com.nimakarami.conduit.test',
      productName: 'Conduit Test',
      extraMetadata: { name: 'conduit-test' },
      publish: { provider: 'generic', url: FEED },
      afterPack: packaging.afterPack,
    });
    expect(config.publish).not.toHaveProperty('owner');
    expect(config.extraResources).toEqual(packaging.extraResources);
    expect(config.mac.extraResources).toEqual(packaging.mac.extraResources);
    expect(config.mac.artifactName).toBe('Conduit-Test-${version}-mac-arm64.${ext}');
    expect(config.directories).toEqual({ ...packaging.directories, output: ARGS.out });
  });

  it('compiles the test version in, from a copy of the working tree', () => {
    const builder = fakeBuild();
    buildTestApp(ARGS, builder.deps);
    const server = join(
      root,
      ARGS.out,
      'mac-arm64/Conduit Test.app/Contents/Resources/runtime/server/main.js',
    );
    expect(readFileSync(server, 'utf8')).toBe(serverBundle('1.0.1'));
    expect(builder.seen.projects).toHaveLength(2);
    for (const project of builder.seen.projects) expect(project.startsWith(temp)).toBe(true);
  });

  it.each(['', 'compile', 'pack'])('leaves the checkout alone (failing step: "%s")', (fail) => {
    const before = readFileSync(join(root, 'package.json'), 'utf8');
    const build = () => buildTestApp(ARGS, fakeBuild({ fail }).deps);
    if (fail) expect(build).toThrow(`${fail} failed`);
    else build();
    expect(readFileSync(join(root, 'package.json'), 'utf8')).toBe(before);
    expect(existsSync(join(root, 'out'))).toBe(false);
    expect(readdirSync(temp)).toEqual([]);
    expect(readFileSync(join(root, 'node_modules/dep/index.js'), 'utf8')).toBe('dependency');
  });

  it('fails when the packed server has another version, or none it can read', () => {
    const stale = fakeBuild({ compiled: () => '0.81.1' });
    expect(() => buildTestApp(ARGS, stale.deps)).toThrow(/server.*0\.81\.1.*1\.0\.1/);
    const unreadable = fakeBuild({ compiled: () => '' });
    expect(() => buildTestApp(ARGS, unreadable.deps)).toThrow(/version/);
  });

  // The packed-server check reads this from esbuild's output.
  it('can read the version that esbuild compiles in', async () => {
    const built = await esbuild.build({
      stdin: {
        contents: "import { version } from './package.json'; console.log(version);",
        resolveDir: join(__dirname, '../..'),
      },
      bundle: true,
      platform: 'node',
      format: 'cjs',
      target: 'es2022',
      write: false,
    });
    expect(compiledVersion(built.outputFiles[0].text)).toBe(pkg.version);
  });

  it('passes no real credential to the builder', () => {
    const { seen, deps } = fakeBuild();
    deps.env = { PATH: '/bin', CSC_LINK: 'x', MAC_CSC_LINK: 'x', CONDUIT_MAC_KEYCHAIN: '/real' };
    buildTestApp(ARGS, deps);
    expect(seen.env).toEqual({ PATH: '/bin', CSC_IDENTITY_AUTO_DISCOVERY: 'false' });
  });

  it('refuses the real certificate, or one that is not marked as throwaway', () => {
    const cert = join(root, 'cert.p12');
    const { deps } = fakeBuild();
    const sidecar = { sha256: SHA256, password: 'p'.repeat(32) };
    writeFileSync(`${cert}.json`, JSON.stringify(sidecar));
    expect(() => buildTestApp({ ...ARGS, cert }, deps)).toThrow(/throwaway/);
    writeFileSync(`${cert}.json`, JSON.stringify({ ...sidecar, throwaway: true }));
    writeFileSync(
      join(root, 'apps/desktop/packaging/mac-signing.json'),
      JSON.stringify({ sha256: SHA256 }),
    );
    expect(() => buildTestApp({ ...ARGS, cert }, deps)).toThrow(/release certificate/);
  });

  it('runs only on a Mac', () => {
    const deps = { ...fakeBuild().deps, platform: 'linux' };
    expect(() => buildTestApp(ARGS, deps)).toThrow(/Mac/);
  });
});
