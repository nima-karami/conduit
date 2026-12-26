import { spawnSync } from 'node:child_process';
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
    });
  });
  it('includes every platform, both Engines and all suites on full runs', () => {
    const result = plan('--all');
    expect(result.remote).toEqual(['windows', 'macos', 'linux', 'two-machines', 'compatibility']);
    expect(result.suites).toContain('tools/verification/test-plan.test.ts');
    expect(result.lanes).toEqual(expect.arrayContaining(['verify', 'stories', 'network']));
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
