import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, matchesGlob } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { notPassed } from '../e2e/platform-results.mjs';

/**
 * The nightly e2e suite runs on Windows, where other platforms' scenarios SKIP and still count as
 * green. These jobs are the only place those run, so a scenario or an input missing here is lost
 * without any failure.
 */
const repo = join(__dirname, '..', '..');
const job = (name: string) =>
  parse(readFileSync(join(repo, '.github/workflows', name), 'utf8')) as {
    on: { schedule?: { cron: string }[]; pull_request: { paths: string[] } };
    env: { SCENARIOS?: string };
    jobs: Record<string, { 'runs-on': string }>;
  };
const linux = job('linux-native.yml');
const mac = job('mac-e2e.yml');
const update = job('mac-update.yml');

const scenarios = readdirSync(join(repo, 'test/e2e')).filter((f) => f.endsWith('.e2e.mjs'));

describe('platform jobs', () => {
  it('run every scenario that Windows skips and Linux can run', () => {
    const skippedOnWindows = scenarios
      .filter((f) =>
        /^if \(process\.platform (!== 'linux'|=== 'win32')\) \{\r?\n.*SKIP/m.test(
          readFileSync(join(repo, 'test/e2e', f), 'utf8'),
        ),
      )
      .map((f) => f.replace('.e2e.mjs', ''));
    expect(skippedOnWindows.length).toBeGreaterThan(0);
    expect(linux.env.SCENARIOS?.split(' ').sort()).toEqual(skippedOnWindows.sort());
    expect(linux.jobs['linux-native']['runs-on']).toBe('ubuntu-latest');
    expect(mac.jobs['mac-e2e']['runs-on']).toBe('macos-latest');
  });

  it.each([
    ['linux-native', linux],
    ['mac-e2e', mac],
    ['mac-update', update],
  ])('%s runs nightly, and names only paths that exist', (_, { on }) => {
    expect(on.schedule).toHaveLength(1);
    const tracked = (pattern: string) => {
      const base = pattern.replace(/\/[^/]*\*.*$/, '');
      if (base === pattern) return existsSync(join(repo, pattern));
      return readdirSync(join(repo, base), { recursive: true, encoding: 'utf8' }).some((f) =>
        matchesGlob(`${base}/${f.replaceAll('\\', '/')}`, pattern),
      );
    };
    expect(on.pull_request.paths.filter((pattern) => !tracked(pattern))).toEqual([]);
  });

  it.each([
    ['linux-native', linux],
    ['mac-e2e', mac],
  ])('%s runs on a pull request that changes what every scenario is built from', (_, { on }) => {
    for (const file of [
      'package-lock.json',
      'package.json',
      'build/runtime-pins.json',
      'build/fetch-runtime.mjs',
      'esbuild.mjs',
      'electron/main.ts',
      'test/e2e/harness.mjs',
      'test/e2e/platform-results.mjs',
    ]) {
      expect(
        on.pull_request.paths.some((pattern) => matchesGlob(file, pattern)),
        file,
      ).toBe(true);
    }
  });

  it('count a skipped, flaky or absent scenario as not passed', () => {
    const rows = [
      { name: 'a', status: 'PASS' },
      { name: 'b', status: 'SKIP' },
      { name: 'c', status: 'FLAKY' },
    ];
    expect(notPassed(rows, ['a'])).toEqual([]);
    expect(notPassed(rows, ['a', 'b', 'c', 'd'])).toEqual(['b: SKIP', 'c: FLAKY', 'd: no result']);
  });
});
