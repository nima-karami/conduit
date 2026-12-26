import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { quickSteps } from '../../tools/verification/verify-quick.mjs';
import { jobSteps, stepIndex } from '../helpers/gh-workflow-steps';

const ROOT = join(__dirname, '../..');

function read(rel: string) {
  return readFileSync(join(ROOT, rel), 'utf8');
}

function runIndex(steps: ReturnType<typeof jobSteps>, needle: string | RegExp): number {
  return stepIndex(steps, (s) => {
    const run = s.run ?? '';
    return typeof needle === 'string' ? run.includes(needle) : needle.test(run);
  });
}

describe('tray helper packaging and CI', () => {
  it('maps the vendored tray binary into runtime/tray for Windows installs', () => {
    const packaging = JSON.parse(read('apps/desktop/packaging/electron-builder.json'));
    expect(packaging.win.extraResources).toContainEqual({
      from: 'apps/desktop/packaging/vendor/tray',
      to: 'runtime/tray',
    });
    expect(packaging.win.extraResources).toContainEqual({
      from: 'apps/desktop/assets/tray/licenses',
      to: 'licenses/tray',
    });
  });

  it('runs tray:check in verify and tray:build before electron-builder dist', () => {
    const scripts = JSON.parse(read('package.json')).scripts;
    expect(scripts.verify).toContain('npm run tray:check');
    expect(scripts.dist).toMatch(/npm run tray:build/);
    expect(scripts.dist.indexOf('tray:build')).toBeLessThan(
      scripts.dist.indexOf('electron-builder'),
    );
  });

  it('verify workflow runs Rust tray helper checks after unit tests', () => {
    const steps = jobSteps(read('.github/workflows/verify.yml'), 'verify');
    const unit = runIndex(steps, /^\s*npm run test:unit -- --reporter=default --reporter=json /m);
    expect(unit).toBeGreaterThan(-1);
    const tray = stepIndex(steps, (s) => s.name === 'Rust tray helper checks');
    expect(tray).toBeGreaterThan(-1);
    expect(steps[tray].run).toBe('npm run tray:check');
    expect(tray).toBeGreaterThan(unit);
  });

  it('release workflow builds tray after fetch-runtime and asserts Authenticode after electron-builder', () => {
    const steps = jobSteps(read('.github/workflows/release.yml'), 'build-and-publish');
    const fetch = runIndex(steps, 'node apps/desktop/packaging/fetch-runtime.mjs');
    const tray = runIndex(steps, 'npm run tray:build');
    const builder = runIndex(steps, 'electron-builder');
    const auth = stepIndex(steps, (s) => s.name === 'Assert tray helper Authenticode signature');
    expect(fetch).toBeGreaterThan(-1);
    expect(tray).toBeGreaterThan(fetch);
    expect(builder).toBeGreaterThan(tray);
    expect(auth).toBeGreaterThan(builder);
    const ghCscLink = '$' + '{{ secrets.CSC_LINK }}';
    expect(steps[auth].env?.CSC_LINK).toBe(ghCscLink);
    expect(steps[auth].run).toContain('Get-AuthenticodeSignature');
    expect(steps[auth].run).toContain('$env:CSC_LINK');
    const cache = stepIndex(steps, (s) => (s.uses ?? '').includes('actions/cache'));
    expect(cache).toBeGreaterThan(-1);
    expect(read('.github/workflows/release.yml')).toContain('restore-keys:');
  });

  it('e2e Windows shards build the tray helper after the app bundle', () => {
    const steps = jobSteps(read('.github/workflows/e2e.yml'), 'shard');
    const build = runIndex(steps, 'npm run build');
    const tray = runIndex(steps, 'npm run tray:build');
    expect(build).toBeGreaterThan(-1);
    expect(tray).toBeGreaterThan(build);
    expect(read('.github/workflows/e2e.yml')).toContain('restore-keys:');
  });

  it('caches the shared Cargo target on Windows CI', () => {
    expect(read('.github/workflows/release.yml')).toContain('.git/tray-target');
    expect(read('.github/workflows/e2e.yml')).toContain('.git/tray-target');
  });

  it('ignores the crate-local target for direct Cargo invocations', () => {
    expect(read('.gitignore')).toMatch(/apps\/desktop\/tray\/target\/?/);
  });

  it('adds tray:check to verify:quick when the Desktop tray changes', () => {
    const steps = quickSteps({
      files: ['apps/desktop/tray/src/model.rs'],
      base: 'abc',
      cwd: ROOT,
    });
    expect(steps.some((s) => s.name === 'tray:check')).toBe(true);
  });

  it('does not add tray:check to verify:quick when only other code changes', () => {
    const steps = quickSteps({
      files: ['packages/ui/count.ts', 'tools/build/tray-check.mjs'],
      base: 'abc',
      cwd: ROOT,
    });
    expect(steps.some((s) => s.name === 'tray:check')).toBe(false);
  });

  // The helper calls TaskDialogIndirect (Common Controls v6 only); without the manifest it can't start.
  it('embeds a Common Controls v6 manifest in the helper', () => {
    expect(read('apps/desktop/tray/res/conduit-tray.rc')).toMatch(
      /^1 RT_MANIFEST "conduit-tray.manifest"$/m,
    );
    expect(read('apps/desktop/tray/res/conduit-tray.manifest')).toMatch(
      /name="Microsoft.Windows.Common-Controls" version="6.0.0.0"/,
    );
  });

  // A clean Windows has no VC++ redistributable, so the helper must not import VCRUNTIME140.dll.
  it('links the helper CRT statically', () => {
    expect(read('apps/desktop/tray/.cargo/config.toml')).toContain('target-feature=+crt-static');
  });
});
