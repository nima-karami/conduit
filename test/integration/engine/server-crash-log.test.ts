import * as fs from 'node:fs';
import { createConnection } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it, onTestFinished } from 'vitest';
import { emptySnapshot } from '../../../apps/engine/compose';
import type { ShellCore } from '../../../apps/engine/lifecycle/shell';
import { runServer } from '../../../apps/engine/main';
import { instanceNames } from '../../../packages/workspace/runtime/instance-names';
import { readServerSecret } from '../../../packages/workspace/runtime/server-secret';
import { onLines, writeJsonLine } from '../../helpers/line-socket';
import { testTempDir } from '../../helpers/temp-roots';

const core: ShellCore = {
  start: () => new Promise(() => {}),
  beginStopping: async () => {},
  killSessions: async () => 0,
  persist: async () => {},
  idleState: async () => ({ liveTerminals: 0, pendingTimers: false, busyTokens: false }),
  snapshot: emptySnapshot,
};

async function start() {
  const dir = testTempDir('server-crash-');
  const server = await runServer(['--user-data', dir], { core });
  const file = path.join(dir, 'server.log');
  const records = () =>
    fs
      .readFileSync(file, 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((l) => JSON.parse(l))
      .filter((r) => r.severity === 'FATAL');
  const crash = () =>
    process.emit('uncaughtExceptionMonitor', new Error('secret-text'), 'uncaughtException');
  return { dir, server, file, records, crash };
}

/** Switches the server's logging, as the app does. */
async function setLogging(dir: string, logging: boolean) {
  const socket = createConnection(instanceNames(dir, process.platform, tmpdir()).serverEndpoint);
  onTestFinished(() => {
    socket.destroy();
  });
  let answered: (line: string) => void = () => {};
  onLines(socket, (line) => answered(line));
  const call = (id: number, method: string, params: object) =>
    new Promise<string>((resolve, reject) => {
      socket.once('error', reject);
      answered = resolve;
      writeJsonLine(socket, { jsonrpc: '2.0', id, method, params });
    });
  await call(1, 'hello', { appVersion: '0.0.0', generation: 1, auth: readServerSecret(dir) });
  await call(2, 'server.setLogging', { logging, logLevel: 'info' });
}

describe('the server’s record of a crash', () => {
  it('is written with type and frames, counted when it repeats, until the server closes', async () => {
    const x = await start();
    onTestFinished(async () => {
      await x.server.close?.();
    });
    for (let i = 0; i < 12; i++) x.crash();
    expect(x.records()).toHaveLength(10);
    expect(x.records()[0]).toMatchObject({ service: 'conduit-server', error: { type: 'Error' } });
    expect(fs.readFileSync(x.file, 'utf8')).not.toContain('secret-text');
    await x.server.close?.();
    expect(x.records()).toHaveLength(11);
    x.crash();
    expect(x.records()).toHaveLength(11);
  });

  it('is not written when logging is off', async () => {
    const x = await start();
    onTestFinished(async () => {
      await x.server.close?.();
    });
    await setLogging(x.dir, false);
    const before = fs.readFileSync(x.file, 'utf8');
    x.crash();
    expect(fs.readFileSync(x.file, 'utf8')).toBe(before);
  });
});
