import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { afterEach, expect, it } from 'vitest';
import { ServerClient } from '../../../apps/desktop/main/engine/server-client';
import { compose, emptySnapshot } from '../../../apps/engine/compose';
import type { ShellCore } from '../../../apps/engine/lifecycle/shell';
import { PipeTransport, RpcFault, type RpcHandler } from '../../../apps/engine/transport/pipe';
import { createLogFile } from '../../../packages/node-support/log-file';
import { currentTrace } from '../../../packages/node-support/trace';
import { instanceNames } from '../../../packages/workspace/runtime/instance-names';
import { onLines, writeJsonLine } from '../../helpers/line-socket';
import { testTempDir } from '../../helpers/temp-roots';

const SECRET = 'trace-test-secret-'.padEnd(43, 'x');
const closing: (() => unknown)[] = [];
afterEach(async () => {
  for (const close of closing.splice(0).reverse()) await close();
});

type Written = {
  message: string;
  trace_id?: string;
  attributes?: Record<string, unknown>;
};

async function setup(dispatch: RpcHandler) {
  const dir = testTempDir('trace-');
  const platform = process.platform === 'win32' ? 'win32' : 'posix';
  const names = instanceNames(dir, platform, tmpdir(), {
    home: '/home/conduit-test',
    uid: 1000,
    runtimeDir: '',
  });
  const logOf = (service: 'conduit-app' | 'conduit-server') => {
    const file = path.join(dir, `${service}.log`);
    const log = createLogFile({ path: file, source: { service, version: '1', instance: 'i' } });
    const records = () =>
      readFileSync(file, 'utf8')
        .split('\n')
        .flatMap((line) => (line ? [JSON.parse(line) as Written] : []));
    return { write: log.write, records };
  };
  const server = logOf('conduit-server');
  const app = logOf('conduit-app');
  const transport = new PipeTransport(names.serverEndpoint, platform);
  const core: ShellCore = {
    start: () => new Promise(() => {}),
    beginStopping: async () => {},
    killSessions: async () => 0,
    persist: async () => {},
    idleState: async () => ({ liveTerminals: 0, pendingTimers: false, busyTokens: false }),
    snapshot: emptySnapshot,
  };
  const shell = compose({
    transport,
    core,
    version: '1',
    instance: names.instance,
    logPath: '/log',
    exit: () => {},
    writeLog: server.write,
    secret: SECRET,
    dispatch,
  });
  await transport.listen(shell.handle);
  closing.push(() => transport.close());
  async function client() {
    const made = new ServerClient({
      endpoint: names.serverEndpoint,
      appVersion: '1',
      readSecret: () => SECRET,
      log: (level, msg, data) =>
        app.write({ ts: Date.now(), level, scope: 'server', msg, ...(data ? { data } : {}) }),
    });
    closing.push(() => made.close());
    await made.open();
    return made;
  }
  return { shell, server, app, client, endpoint: names.serverEndpoint };
}

it('gives a failed call the same trace id in both logs, and two calls two ids', async () => {
  const { server, app, client } = await setup(async (request) => {
    await wait(request.method === 'projects.create' ? 20 : 1);
    throw new RpcFault('not_found', 'a text that stays out of the logs');
  });
  const c = await client();
  await Promise.allSettled([
    c.call('projects.create' as never, {} as never),
    c.call('projects.rename' as never, {} as never),
  ]);
  const idOf = (records: Written[], method: string) =>
    records.find((r) => r.attributes?.method === method)?.trace_id;
  for (const method of ['projects.create', 'projects.rename']) {
    expect(idOf(app.records(), method)).toMatch(/^[0-9a-f]{32}$/);
    expect(idOf(server.records(), method)).toBe(idOf(app.records(), method));
  }
  expect(idOf(app.records(), 'projects.create')).not.toBe(idOf(app.records(), 'projects.rename'));
  expect(app.records()[0]).toMatchObject({
    severity: 'WARN',
    message: 'server-client: call failed',
  });
  expect(JSON.stringify([app.records(), server.records()])).not.toContain('stays out');
  expect(currentTrace()).toBeUndefined();
});

it('serves an older app, ignores a bad id, and drops the id from work that outlives its request', async () => {
  const seen: (string | undefined)[] = [];
  let later: Promise<void> | undefined;
  const { shell, server, endpoint } = await setup((request) => {
    seen.push(currentTrace());
    // What a session opened by this request does long after it.
    if (request.method === 'start')
      later = wait(30).then(() => shell.log('info', 'written by the session'));
    return { result: {} };
  });
  const { createConnection } = await import('node:net');
  const socket = createConnection(endpoint);
  closing.push(() => socket.destroy());
  const replies: unknown[] = [];
  onLines(socket, (line) => replies.push(JSON.parse(line)));
  const send = (id: number, method: string, extra: object, params: object = {}) =>
    writeJsonLine(socket, { jsonrpc: '2.0', id, method, params, ...extra });
  send(1, 'hello', {}, { appVersion: '1', generation: 1, auth: SECRET });
  send(2, 'older', {});
  send(3, 'bad', { trace_id: 'not an id' });
  send(4, 'bad', { trace_id: { toString: 1 } });
  send(5, 'start', { trace_id: 'c'.repeat(32) });
  await expect.poll(() => replies.length).toBe(5);
  expect(replies.every((reply) => 'result' in (reply as object))).toBe(true);
  expect(seen).toEqual([undefined, undefined, undefined, 'c'.repeat(32)]);
  await later;
  const written = server.records().find((r) => r.message === 'written by the session');
  expect(written).toBeDefined();
  expect(written).not.toHaveProperty('trace_id');
});
