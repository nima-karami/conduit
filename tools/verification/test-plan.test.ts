import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';

function plan(...args: string[]) {
  const result = spawnSync(
    process.execPath,
    ['tools/verification/test-plan.mjs', '--plan', '--json', ...args],
    { encoding: 'utf8', maxBuffer: 4 * 1024 * 1024 },
  );
  if (result.status !== 0) throw Error(result.stderr);
  return JSON.parse(result.stdout);
}

describe('test plan CLI', () => {
  it('focuses an exact test without unrelated jobs', () => {
    const target = 'packages/client/icons.test.ts';
    expect(plan('--focus', target)).toMatchObject({
      mode: 'focus',
      suites: [target],
      stories: [],
      remote: [],
      full: false,
      lanes: ['vitest'],
      jobs: {
        installation: false,
        'linux-native': false,
        'mac-e2e': false,
        'mac-remote': false,
        'mac-update': false,
      },
    });
  });
  it('includes every platform, both Engines and all suites on full runs', () => {
    const result = plan('--all');
    expect(result.remote).toEqual(['windows', 'macos', 'linux', 'two-machines', 'compatibility']);
    expect(result.suites).toContain('tools/verification/test-plan.test.ts');
    expect(Object.values(result.jobs)).toEqual([true, true, true, true, true]);
    expect(Object.keys(result.jobReasons)).toEqual(Object.keys(result.jobs));
    expect(result.lanes).toEqual(expect.arrayContaining(['verify', 'stories', 'network']));
  });
  it('previews the platform jobs even when an owned scenario needs full unit selection', () => {
    const cwd = mkdtempSync(join(tmpdir(), 'conduit-test-plan-'));
    const git = (...args: string[]) => execFileSync('git', args, { cwd, stdio: 'ignore' });
    try {
      git('init', '-q');
      git(
        '-c',
        'user.name=Fixture',
        '-c',
        'user.email=fixture@example.invalid',
        'commit',
        '--allow-empty',
        '-qm',
        'Base',
      );
      const scenario = 'test/e2e/scenarios/app-platform/paste-linux.e2e.mjs';
      for (const file of [scenario, 'apps/engine/workbench/channel.test.ts']) {
        mkdirSync(join(cwd, dirname(file)), { recursive: true });
        writeFileSync(join(cwd, file), '');
      }
      const result = execFileSync(
        process.execPath,
        [join(__dirname, 'test-plan.mjs'), '--changed', '--base', 'HEAD', '--plan', '--json'],
        { cwd, encoding: 'utf8' },
      );
      expect(JSON.parse(result)).toMatchObject({
        full: true,
        jobs: {
          installation: false,
          'linux-native': true,
          'mac-e2e': false,
          'mac-remote': false,
          'mac-update': false,
        },
      });
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });

  it('widens when history is missing', () => {
    const result = plan('--changed', '--base', 'missing-branch-for-selector');
    expect(result.full).toBe(true);
    expect(result.reasons.join(' ')).toMatch(/base/);
  });
  it.each([
    ['--all', '--changed'],
    ['--focus', '../outside'],
    ['--focus', 'unknown-file.xyz'],
    ['--base', 'HEAD', '--all'],
    ['--changed', '--base', '--help'],
  ])('rejects invalid scopes %s', (...args) => {
    expect(() => plan(...args)).toThrow(/scope|focus|base|argument/i);
  });
});
