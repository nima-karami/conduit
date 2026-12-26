import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { programOutput } from './program-output';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'programs '));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** A program of this system that runs `script` with node. */
function program(script: string) {
  const js = join(dir, 'program.js');
  writeFileSync(js, script);
  const windows = process.platform === 'win32';
  const file = join(dir, windows ? 'program.cmd' : 'program');
  writeFileSync(
    file,
    windows
      ? `@"${process.execPath}" "${js}" %*\r\n`
      : `#!/bin/sh\nexec "${process.execPath}" "${js}" "$@"\n`,
  );
  chmodSync(file, 0o755);
  return file;
}

it('returns what a program printed, whichever way it ended', async () => {
  const file = program(
    'console.log(process.argv[2]); console.error("Not logged in"); process.exit(1)',
  );
  const output = await programOutput(file, ['--version'], 10_000);
  expect(output).toContain('--version');
  expect(output).toContain('Not logged in');
});

it('a program that never ends is stopped at the limit', async () => {
  const file = program('setInterval(() => {}, 1000)');
  const start = Date.now();
  expect(await programOutput(file, [], 300)).toBeNull();
  expect(Date.now() - start).toBeLessThan(5000);
});

it('one that waits for input gets none, and one that isn’t there is no answer', async () => {
  const file = program('process.stdin.resume().on("end", () => console.log("ended"))');
  expect(await programOutput(file, [], 10_000)).toContain('ended');
  expect(await programOutput(join(dir, 'missing'), [], 1000)).toBeNull();
});
