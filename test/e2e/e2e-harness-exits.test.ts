import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it, onTestFinished } from 'vitest';
import { EXIT_WATCHDOG } from './smoke-select.mjs';

const harness = pathToFileURL(join(__dirname, 'harness-exits.mjs')).href;

/** A scenario whose teardown takes a moment and notes each time it is started. */
function scenario(body: string, teardown = 'setTimeout(() => process.exit(code), 100);') {
  const dir = mkdtempSync(join(tmpdir(), 'conduit-exits-'));
  const log = join(dir, 'teardowns');
  const script = `
    import { appendFileSync } from 'node:fs';
    import { exitOnCrash } from ${JSON.stringify(harness)};
    exitOnCrash((code) => {
      appendFileSync(${JSON.stringify(log)}, 'teardown\\n');
      ${teardown}
    });
    ${body}
  `;
  const child = spawn(process.execPath, ['--input-type=module', '-e', script]);
  onTestFinished(() => {
    child.kill('SIGKILL');
    rmSync(dir, { recursive: true, force: true });
  });
  const ended = new Promise<number | null>((resolve) => child.on('exit', resolve));
  const teardowns = () => readFileSync(log, 'utf8').trim().split('\n').length;
  return { child, ended, teardowns };
}

describe('the end of a scenario', () => {
  // Windows ends a killed process without telling it.
  it.skipIf(process.platform === 'win32').each(['SIGTERM', 'SIGINT', 'SIGHUP'] as const)(
    'runs the teardown when the scenario is told to stop (%s)',
    async (signal) => {
      const s = scenario("setInterval(() => {}, 1000); console.log('ready');");
      await new Promise((resolve) => s.child.stdout.once('data', resolve));
      s.child.kill(signal);
      expect(await s.ended).toBe(EXIT_WATCHDOG);
      expect(s.teardowns()).toBe(1);
    },
  );

  it('comes when the runner is gone and its output pipes are closed', async () => {
    const s = scenario("setInterval(() => console.log('waiting'), 10);");
    await new Promise((resolve) => s.child.stdout.once('data', resolve));
    s.child.stdout.destroy();
    s.child.stderr.destroy();
    expect(await s.ended).toBe(2);
    expect(s.teardowns()).toBe(1);
  });

  it('reports a crash once when teardown fails too', async () => {
    const s = scenario("throw new Error('boom');", "throw new Error('teardown broke');");
    let said = '';
    s.child.stderr.on('data', (chunk) => {
      said += chunk;
    });
    expect(await s.ended).toBe(2);
    expect(s.teardowns()).toBe(1);
    expect(said.match(/\[harness\] uncaught/g)).toHaveLength(1);
  });
});
