import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { testTempDir } from '../../helpers/temp-roots';

const cli = resolve('tools/verification/test-plan.mjs');
let cwd: string;
const git = (...args: string[]) =>
  execFileSync('git', args, { cwd, env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' } });
function file(name: string, source = '') {
  const path = join(cwd, name);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, source);
}
const icon = 'packages/client/icons.tsx';
const suite = 'packages/client/icons.test.ts';
const policy = 'apps/engine/conduit-mcp/remote-routing.ts';
const session = 'apps/engine/sessions/start.ts';
const smoke = 'test/integration/engine/server-runtime.test.ts';
const network = 'apps/web/client.test.ts';
function run(...args: string[]) {
  return spawnSync(process.execPath, [cli, ...args], { cwd, encoding: 'utf8' });
}
function plan(...args: string[]) {
  const result = run(...args, '--plan', '--json');
  expect(result.status, result.stderr).toBe(0);
  return JSON.parse(result.stdout);
}
const changes = ['--changed', '--base', 'HEAD'];
describe('test planning from a Git checkout', () => {
  beforeEach(() => {
    cwd = testTempDir('conduit-plan-');
    git('init', '-q');
    file('.gitignore', '.autoloop/\n');
    file(icon);
    file(suite, "import './icons';");
    file(policy);
    file(network);
    file(session);
    file(smoke);
    git('add', '.');
    git(
      '-c',
      'user.name=fixture',
      '-c',
      'user.email=fixture@example.invalid',
      '-c',
      'commit.gpgsign=false',
      'commit',
      '-qm',
      'fixture',
    );
  });
  it('unions staged, working and untracked tests and keeps both sides of renames', () => {
    expect(plan(...changes).lanes).toEqual([]);
    file(icon, 'export const color="red";');
    git('add', icon);
    expect(plan(...changes)).toMatchObject({ suites: [suite], remote: [], full: false });
    file(session, 'export const id=1;');
    const extra = 'apps/web/new.test.ts';
    file(extra);
    expect(plan(...changes)).toMatchObject({
      suites: [extra, suite, smoke],
      scenarios: ['cwd'],
      remote: ['windows'],
    });
    renameSync(join(cwd, icon), join(cwd, `${icon}x`));
    const renamed = plan(...changes);
    expect(renamed.full).toBe(true);
    expect(renamed.files).toEqual(expect.arrayContaining([icon, `${icon}x`]));
  });
  it('requires real network proof for remote routing edits, even with no import edge', () => {
    const result = plan('--focus', policy);
    expect(result.suites).toContain(network);
    expect(result.remote).toEqual(expect.arrayContaining(['two-machines', 'compatibility']));
    expect(result.lanes).toContain('network');
  });
  it('detects failures outside the selected suites and missing reports', () => {
    file(icon, 'export const a=1;');
    const report = '.autoloop/units.json';
    const compare = () => run(...changes, '--shadow', report);
    const row = (path: string, status: string) => ({ name: join(cwd, path), status });
    file(report, JSON.stringify({ testResults: [row(suite, 'passed')] }));
    expect(compare().status).toBe(0);
    file(report, JSON.stringify({ testResults: [row(suite, 'passed'), row(network, 'failed')] }));
    expect(compare().status).toBe(1);
    file(report, JSON.stringify({ testResults: [row(network, 'passed')] }));
    expect(compare().status).toBe(1);
  });
  it('checks local documentation links without launching product tests', () => {
    file('docs/guide.md', `[valid](../${icon})`);
    expect(run(...changes).status).toBe(0);
    file('docs/guide.md', '[broken](./missing.md)');
    expect(run(...changes).status).toBe(1);
  });
});
