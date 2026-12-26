import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { expect, it } from 'vitest';

const behavior = pathToFileURL(
  resolve(__dirname, '../../tools/storybook/checks/behavior.mjs'),
).href;

const fakeServer = `
  const { spawn } = require('node:child_process');
  const worker = spawn(process.execPath, ['--eval', 'console.log("ready"); setInterval(() => {}, 1000)'], {
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  process.once('SIGTERM', () => worker.once('exit', () => process.exit(0)));
  worker.stdout.once('data', () => {
    console.log('group', process.pid, worker.pid);
    if (process.env.CONDUIT_SIGNAL_PROBE_FIRST === '1') console.log('http://127.0.0.1:6006');
  });
`;

function stopGroup(group: number) {
  try {
    process.kill(-group, 'SIGTERM');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error;
  }
}

it.skipIf(process.platform === 'win32').each([
  ['SIGINT', 130],
  ['SIGTERM', 143],
] as const)('stops both dev-server process groups on %s', async (signal, expectedCode) => {
  const wrapper = spawn(
    process.execPath,
    [
      '--input-type=module',
      '--eval',
      `
      import { spawn } from 'node:child_process';
      import { liveDevServers } from ${JSON.stringify(behavior)};
      let starts = 0;
      await liveDevServers(() => {
        const first = ++starts === 1;
        const child = spawn(process.execPath, ['--eval', ${JSON.stringify(fakeServer)}], {
          detached: true,
          stdio: ['ignore', 'pipe', 'pipe'],
          env: { ...process.env, CONDUIT_SIGNAL_PROBE_FIRST: first ? '1' : '0' },
        });
        child.stdout.on('data', (chunk) => process.stdout.write(chunk));
        return child;
      });
    `,
    ],
    { stdio: ['ignore', 'pipe', 'pipe'] },
  );
  const exited = once(wrapper, 'exit');
  const groups: number[] = [];
  let output = '';
  let diagnostics = '';
  wrapper.stderr?.on('data', (chunk) => {
    diagnostics += String(chunk);
  });
  try {
    await Promise.race([
      new Promise<void>((resolve) =>
        wrapper.stdout?.on('data', (chunk) => {
          output += String(chunk);
          groups.splice(
            0,
            groups.length,
            ...[...output.matchAll(/group (\d+) \d+/g)].map((match) => Number(match[1])),
          );
          if (groups.length === 2) resolve();
        }),
      ),
      exited.then(() => {
        throw new Error(`Behavior runner exited before both groups started: ${diagnostics}`);
      }),
    ]);
    wrapper.kill(signal);
    expect(await exited).toEqual([expectedCode, null]);
    for (const group of groups) {
      expect(() => process.kill(-group, 0)).toThrow(expect.objectContaining({ code: 'ESRCH' }));
    }
  } finally {
    for (const group of groups) stopGroup(group);
    if (wrapper.exitCode === null && wrapper.signalCode === null) wrapper.kill('SIGKILL');
    await exited;
  }
});
