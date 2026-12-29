import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

/** They may use Node's own, each because it catches a start that throws. */
const OWN = new Set([
  'packages/node-support/start-process.ts',
  // Every git command goes through its one start, and this package can't depend on node-support.
  'packages/git/git-exec.ts',
  // Their promise rejects, which every caller handles.
  'packages/runtime/hc-cli.ts',
  'packages/runtime/runtime-dir/prepare.ts',
]);
const IMPORT = /import (?!type )([^;]*?) from 'node:child_process'/g;

function startsItself(source: string) {
  return [...source.matchAll(IMPORT)].some(([, names]) =>
    /(?<!type )\b(spawn|exec|execFile|fork)\b|\*/.test(names),
  );
}

it('starts programs through start-process.ts, where a failed start never throws', () => {
  const files = execFileSync('git', ['ls-files', 'apps', 'packages'], { encoding: 'utf8' })
    .split('\n')
    .filter(
      (f) => /\.tsx?$/.test(f) && !/\.(test|fake)\.tsx?$|^apps\/cloud\/|test-support/.test(f),
    );
  expect(files.length).toBeGreaterThan(500);
  const found = files.filter((f) => startsItself(readFileSync(f, 'utf8')));
  expect(found.filter((f) => !OWN.has(f))).toEqual([]);
});

it.each([
  ["import { spawn } from 'node:child_process'", true],
  ["import { type ChildProcess, execFile } from 'node:child_process'", true],
  ["import * as processes from 'node:child_process'", true],
  ["import type { ChildProcess } from 'node:child_process'", false],
  ["import { execFileSync, spawnSync } from 'node:child_process'", false],
])('%s', (source, expected) => {
  expect(startsItself(source)).toBe(expected);
});
