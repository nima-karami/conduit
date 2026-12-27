import { spawn, spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { build } from 'esbuild';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { recordCrashes } from '../../../packages/node-support/record-crashes';
import { testTempDir } from '../../helpers/temp-roots';

const bundle = fs.mkdtempSync(path.join(os.tmpdir(), 'crash-bundle-'));
const script = path.join(bundle, 'crashing.js');
afterAll(() => fs.rmSync(bundle, { recursive: true, force: true }));
beforeAll(async () => {
  await build({
    entryPoints: [path.join(__dirname, '../../fixtures/crashing-process.ts')],
    bundle: true,
    platform: 'node',
    outfile: script,
    logLevel: 'error',
  });
});

function run(how: 'throw' | 'reject', recording: 'none' | 'exceptions' | 'rejections') {
  const log = path.join(testTempDir('crash-log-'), 'server.log');
  const child = spawnSync(process.execPath, [script, log, how, recording], { encoding: 'utf8' });
  const text = fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : '';
  return {
    ...child,
    text,
    records: text
      .split('\n')
      .filter(Boolean)
      .map((l) => JSON.parse(l)),
  };
}

describe('recordCrashes', () => {
  it.each(['throw', 'reject'] as const)(
    'leaves one FATAL record when a %s ends the process, which ends as before',
    (how) => {
      const without = run(how, 'none');
      const x = run(how, 'exceptions');
      expect(without.status).not.toBe(0);
      expect(x.status).toBe(without.status);
      expect(x.records).toHaveLength(1);
      expect(x.records[0]).toMatchObject({
        severity: 'FATAL',
        event: 'process.uncaught_error',
        error: { type: 'RangeError' },
      });
      expect(x.records[0].error.frames.join()).toContain('crashing.js:');
      expect(x.text).not.toContain('secret-text');
    },
  );

  it('records a rejection once and lets the process go on, when asked to listen', () => {
    const x = run('reject', 'rejections');
    expect(x.status).toBe(0);
    expect(x.stdout).toBe('went on');
    expect(x.records.map((r) => r.severity)).toEqual(['FATAL']);
    // Still printed, as Electron does without a listener.
    expect(x.stderr).toContain('secret-text');
  });

  it.each([
    ['ends without it', 'none', ''],
    ['goes on with it', 'exceptions', 'went on'],
  ])('a process whose error output is gone %s', async (_, recording, said) => {
    const log = path.join(testTempDir('crash-log-'), 'server.log');
    const child = spawn(process.execPath, [script, log, 'unheard', recording]);
    child.stderr.destroy();
    let out = '';
    child.stdout.on('data', (chunk) => {
      out += chunk;
    });
    await new Promise((resolve) => child.once('close', resolve));
    expect(out).toBe(said);
  });

  it('never throws when the write does, and stops when told to', () => {
    const stderr = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    let calls = 0;
    const stop = recordCrashes(() => {
      calls++;
      throw new Error('disk');
    });
    process.emit('uncaughtExceptionMonitor', new Error('x'), 'uncaughtException');
    stop();
    process.emit('uncaughtExceptionMonitor', new Error('x'), 'uncaughtException');
    expect(calls).toBe(1);
    expect(stderr).toHaveBeenCalledOnce();
    stderr.mockRestore();
  });
});
