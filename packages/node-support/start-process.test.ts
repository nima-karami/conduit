import { once } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { afterEach, expect, it } from 'vitest';
import { execFile, spawn } from './start-process';

// Node throws for this one on every system.
const REFUSED = ['a\0b'];
const node = process.execPath;
const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

it('starts a program as node:child_process does', async () => {
  const child = spawn(node, ['-e', 'process.stdin.pipe(process.stdout)']);
  child.stdin.end('hello');
  expect(String(await once(child.stdout, 'data'))).toBe('hello');
  const { stdout } = await promisify(execFile)(node, ['-p', '1+1']);
  expect(stdout.trim()).toBe('2');
});

it('a start that throws is an error event, then a close, on a child that can be used', async () => {
  const child = spawn(node, REFUSED, { stdio: ['pipe', 'pipe', 'ignore', 'ipc'] });
  const told: string[] = [];
  child.on('error', (error: NodeJS.ErrnoException) => told.push(`error ${error.code}`));
  child.on('close', (code) => told.push(`close ${code}`));
  child.stdin?.end('hello');
  child.stdout?.on('data', () => told.push('data'));
  child.send('hello', (error) => told.push(`not sent ${error !== null}`));
  child.unref();
  expect([child.pid, child.stderr, told]).toEqual([undefined, null, []]);
  // Not once(), which rejects at an 'error' event.
  await new Promise((resolve) => child.on('close', resolve));
  expect(told.sort()).toEqual(['close null', 'error ERR_INVALID_ARG_VALUE', 'not sent true']);
});

it('execFile tells its callback, and its promise rejects', async () => {
  const error = await new Promise((resolve) => execFile(node, REFUSED, {}, resolve));
  expect(error).toMatchObject({ code: 'ERR_INVALID_ARG_VALUE' });
  await expect(promisify(execFile)(node, REFUSED)).rejects.toThrow();
});

/** In a process group of its own: a kill that goes wrong ends that whole group. */
async function probe(code: string, prefix: string[] = []) {
  const dir = mkdtempSync(join(tmpdir(), 'conduit-start-'));
  dirs.push(dir);
  const file = join(dir, 'probe.mjs');
  const subject = pathToFileURL(join(__dirname, 'start-process.ts')).href;
  writeFileSync(file, `import { spawn } from ${JSON.stringify(subject)};\n${code}`);
  const [command, ...args] = [...prefix, node, '--experimental-strip-types', '--no-warnings', file];
  const child = spawn(command, args, { detached: true, windowsHide: true });
  let output = '';
  child.stdout.on('data', (data) => {
    output += data;
  });
  child.stderr.on('data', (data) => {
    output += data;
  });
  const [exitCode, signal] = await once(child, 'close');
  return { output: output.trim(), exitCode, signal };
}

it.each([
  ['refused', "process.execPath, ['a\\0b']"],
  ['missing', "'conduit-no-such-program', []"],
])('killing a program that never started (%s) signals nothing', async (_why, start) => {
  const killed = await probe(`
    const child = spawn(${start});
    child.on('error', () => {});
    const killed = child.kill('SIGKILL');
    child.on('close', () => console.log('still here', killed));`);
  expect(killed).toEqual({ output: 'still here false', exitCode: 0, signal: null });
});

// Without a limit of its own it would use up the handles of the whole computer.
const FEW_HANDLES = ['/bin/sh', '-c', 'ulimit -n 128 && exec "$0" "$@"'];
it.skipIf(process.platform === 'win32')('says the same when no file handle is left', async () => {
  const starved = await probe(
    `import { closeSync, openSync } from 'node:fs';
    const held = [];
    const told = [];
    try { while (held.length < 500) held.push(openSync('/dev/null')); } catch (e) { told.push(e.code); }
    const child = spawn('/bin/sh', ['-c', 'exit 0']);
    child.on('error', (e) => told.push('error ' + e.code));
    child.on('close', () => { for (const f of held.splice(0)) closeSync(f); told.push('close'); });
    child.stderr.on('data', () => {});
    child.stdin.end('hello');
    told.push(child.kill('SIGKILL'));
    setTimeout(() => console.log(told.join(', ')), 100);`,
    FEW_HANDLES,
  );
  expect(starved).toEqual({
    output: 'EMFILE, false, error EMFILE, close',
    exitCode: 0,
    signal: null,
  });
});
