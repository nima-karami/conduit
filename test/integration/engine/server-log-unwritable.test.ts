import * as fs from 'node:fs';
import { createConnection } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { emptySnapshot } from '../../../apps/engine/compose';
import type { ShellCore } from '../../../apps/engine/lifecycle/shell';
import { runServer } from '../../../apps/engine/main';
import { instanceNames } from '../../../packages/workspace/runtime/instance-names';
import { onLines, writeJsonLine } from '../../helpers/line-socket';
import { testTempDir } from '../../helpers/temp-roots';

describe('a server whose log can’t be written', () => {
  it('still starts and answers', async () => {
    const dir = testTempDir('server-log-');
    // A folder where the log should be: every write fails, on every platform.
    fs.mkdirSync(path.join(dir, 'server.log'));
    const reported = vi.spyOn(console, 'error').mockImplementation(() => {});
    onTestFinished(() => reported.mockRestore());
    const core: ShellCore = {
      start: () => new Promise(() => {}),
      beginStopping: async () => {},
      killSessions: async () => 0,
      persist: async () => {},
      idleState: async () => ({ liveTerminals: 0, pendingTimers: false, busyTokens: false }),
      snapshot: emptySnapshot,
    };
    const server = await runServer(['--user-data', dir], { core });
    onTestFinished(async () => {
      await server.close?.();
    });

    const socket = createConnection(instanceNames(dir, process.platform, tmpdir()).serverEndpoint);
    onTestFinished(() => {
      socket.destroy();
    });
    const answer = new Promise<string>((resolve, reject) => {
      socket.once('error', reject);
      onLines(socket, resolve);
    });
    writeJsonLine(socket, {
      jsonrpc: '2.0',
      id: 1,
      method: 'hello',
      params: { appVersion: '0.0.0', generation: 1 },
    });

    expect(JSON.parse(await answer)).toMatchObject({ id: 1, result: { pid: process.pid } });
    expect(reported).toHaveBeenCalled();
  });
});
