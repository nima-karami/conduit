import { execFileSync, spawn } from 'node:child_process';
import { expect, onTestFinished } from 'vitest';

const RESCUE_S = 3;

/**
 * A pipe that nobody writes to: opening it like a file waits for ever, and nothing else runs meanwhile. A process of
 * its own ends the wait, so that a test fails and doesn't hang.
 */
export function silentPipe(file: string): void {
  execFileSync('mkfifo', [file]);
  const script = `while sleep ${RESCUE_S}; do : 3<>"$1"; done`;
  const rescue = spawn('sh', ['-c', script, 'sh', file], { stdio: 'ignore' });
  onTestFinished(() => void rescue.kill());
}

/** What `work` gives, and that it never waited for a pipe. */
export async function withoutWaiting<T>(work: () => T | Promise<T>): Promise<T> {
  const start = performance.now();
  const result = await work();
  expect(performance.now() - start).toBeLessThan((RESCUE_S - 1) * 1000);
  return result;
}
