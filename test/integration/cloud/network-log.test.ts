import { type ChildProcess, spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { Agent, request } from 'node:http';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';
import { cloudTrace, currentTrace } from '@conduit/node-support/trace';
import { createCloudCaller } from '@conduit/protocol/network/cloud-caller';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createLibraryModule } from '../../../apps/cloud/library/module';
import { createStore } from '../../../apps/cloud/library/versions';
import { startCloud } from '../../../apps/cloud/main';
import { startTestProvider } from '../../../packages/test-support/network/test-provider';
import { captureCloudLog } from '../../helpers/cloud-log';
import { startFixture } from './start-fixture';

const TRACE = 'ab'.repeat(16);
const traceparent = `00-${TRACE}-${'12'.repeat(8)}-01`;
let log: ReturnType<typeof captureCloudLog>;
let f: Awaited<ReturnType<typeof startFixture>>;
const cleanup: (() => unknown)[] = [];

beforeEach(async () => {
  log = captureCloudLog();
});
afterEach(async () => {
  for (const fn of cleanup.splice(0).reverse()) await fn();
  log.restore();
  vi.useRealTimers();
  vi.restoreAllMocks();
});
async function start(options: Parameters<typeof startFixture>[0] = {}) {
  f = await startFixture({ modules: [createLibraryModule], ...options });
  cleanup.push(f.close);
  return f;
}
type Method = 'GET' | 'POST' | 'PATCH';
function send(method: Method, url: string, headers: Record<string, string> = {}, payload?: string) {
  return f.app.inject({
    method,
    url,
    payload,
    headers: { host: 'cloud.test', 'content-type': 'application/json', ...headers },
  });
}
/** On the real listening server, so that the caller can leave in the middle of it. */
async function beginUpload() {
  const upload = request({
    port: new URL(f.url).port,
    host: '127.0.0.1',
    path: '/v2/mail/ack',
    method: 'POST',
    headers: {
      host: 'cloud.test',
      'content-type': 'application/json',
      'content-length': '100',
      traceparent,
    },
  });
  upload.on('error', () => {});
  const received = once(f.app.server, 'request');
  upload.write('{');
  const [, response] = await received;
  return { upload, closed: once(response, 'close') };
}
const signed = (token: string) => ({ authorization: `Bearer ${token}`, traceparent });
const requests = () => log.records().filter((r) => r.event.startsWith('request.'));
/** Records are written as each response closes, which can be just after the caller has it. */
const recorded = (count: number) => vi.waitFor(() => expect(requests()).toHaveLength(count));

describe('a record for each request that is refused, fails or is slow', () => {
  it('writes nothing for a request that succeeds', async () => {
    await start();
    expect((await send('GET', '/v2/health')).statusCode).toBe(200);
    await new Promise((resolve) => setImmediate(resolve));
    expect(requests()).toEqual([]);
  });

  it.each([
    [
      'an early hook',
      'GET',
      '/v2/health',
      { origin: 'https://wrong.test' },
      'GET health',
      403,
      'no_access',
    ],
    ['a signed-out reply', 'GET', '/v2/account', {}, 'GET account', 401, 'signed_out'],
    [
      'a Library hook',
      'GET',
      '/v2/library/x/current',
      {},
      'GET library/:network/current',
      401,
      'signed_out',
    ],
    ['the batch hook', 'POST', '/v2/mail/batch', {}, 'POST mail/batch', 401, 'signed_out'],
    ['an unknown address', 'GET', '/v2/code/secret', {}, 'unmatched', 404, 'not_found'],
  ] as const)(
    'records a refusal by %s once',
    async (_, method, url, headers, route, status, result) => {
      await start();
      const reply = await send(method, url, { ...headers, traceparent });
      expect(reply.statusCode).toBe(status);
      await recorded(1);
      expect(requests()[0]).toMatchObject({
        event: 'request.refused',
        severity: 'INFO',
        trace_id: TRACE,
        attributes: { route, status, durationMs: expect.any(Number), result },
      });
    },
  );

  it('records a body over the limit, and answers as before', async () => {
    await start();
    const reply = await send('POST', '/v2/mail/ack', signed(f.a.token), ' '.repeat(2 ** 20 + 1));
    expect(reply.json()).toEqual({ ok: false, error: 'invalid' });
    await recorded(1);
    expect(requests()[0].attributes).toMatchObject({ route: 'POST mail/ack', result: 'invalid' });
  });

  it('takes a malformed traceparent as none, and answers the same', async () => {
    await start();
    for (const header of [
      'nonsense',
      `00-${'0'.repeat(32)}-${'1'.repeat(16)}-01`,
      `${traceparent}-more`,
    ]) {
      const reply = await send('GET', '/v2/account', { traceparent: header });
      expect(reply.statusCode).toBe(401);
    }
    await recorded(3);
    for (const record of requests()) expect(record).not.toHaveProperty('trace_id');
  });

  it('records a fault and its cause under one trace id', async () => {
    await start();
    f.ctx.db.exec('DROP TABLE activity');
    const reply = await send(
      'POST',
      `/v2/${f.net}/roles`,
      signed(f.a.token),
      JSON.stringify({ name: 'x', permissions: [], maxLevel: 'view' }),
    );
    expect(reply.statusCode).toBe(503);
    await recorded(1);
    expect(requests()[0]).toMatchObject({
      event: 'request.failed',
      severity: 'ERROR',
      trace_id: TRACE,
      attributes: { route: 'POST networks/:id/roles', result: 'cloud_unreachable', status: 503 },
    });
    expect(log.of('handler.fault')).toEqual([
      expect.objectContaining({
        trace_id: TRACE,
        error: expect.objectContaining({ code: 'ERR_SQLITE_ERROR' }),
      }),
    ]);
  });

  it('records a slow request that succeeded', async () => {
    await start();
    let at = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => at);
    const prepare = f.ctx.db.prepare.bind(f.ctx.db);
    // Only this route reads the migrations, so nothing else moves the clock.
    vi.spyOn(f.ctx.db, 'prepare').mockImplementation((sql) => {
      if (sql.includes('FROM migrations')) at += 3000;
      return prepare(sql);
    });
    expect((await send('GET', '/v2/health')).statusCode).toBe(200);
    await recorded(1);
    expect(requests()[0]).toMatchObject({
      event: 'request.slow',
      severity: 'WARN',
      attributes: { route: 'GET health', result: 'ok', status: 200, durationMs: 3000 },
    });
    for (let i = 0; i < 2; i++) await send('GET', '/v2/account');
    // One route with two quick requests and one slow one.
    vi.mocked(f.ctx.db.prepare).mockImplementation(prepare);
    for (let i = 0; i < 2; i++) await send('GET', '/v2/health');
    await f.close();
    expect(log.of('health.summary')[0].attributes?.routes).toContainEqual({
      route: 'GET health',
      count: 3,
      faults: 0,
      p50Ms: 1,
      p95Ms: 5000,
    });
  });

  it('records a request that its caller gave up on after a long wait', async () => {
    await start();
    let at = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => at);
    const { upload, closed } = await beginUpload();
    at = 30_000;
    upload.destroy();
    await closed;
    expect(requests()).toEqual([
      expect.objectContaining({
        event: 'request.slow',
        trace_id: TRACE,
        attributes: { route: 'POST mail/ack', result: 'aborted', durationMs: 30_000 },
      }),
    ]);
  });

  it('takes a write refused during a backup as a refusal, not a fault', async () => {
    await start();
    const target = join(tmpdir(), `cloud-log-backup-${randomUUID()}`);
    cleanup.push(() => rm(target, { recursive: true, force: true }));
    const pending = f.backup(target);
    const reply = await send('POST', '/v2/mail/ack', signed(f.a.token), '{}');
    await pending;
    expect(reply.statusCode).toBe(503);
    await recorded(1);
    expect(requests()[0]).toMatchObject({
      event: 'request.refused',
      attributes: { route: 'POST mail/ack', result: 'cloud_unreachable', status: 503 },
    });
    await f.close();
    expect(log.of('health.summary')[0].attributes).toMatchObject({ refused: 1, faults: 0 });
  });

  it('takes a request that comes during a stop as a refusal, not a fault', async () => {
    const stopping = Promise.withResolvers<void>();
    const goOn = Promise.withResolvers<void>();
    cleanup.push(goOn.resolve);
    await start({
      modules: [
        () => ({
          migrations: [],
          async close() {},
          register(app) {
            app.addHook('preClose', async () => {
              stopping.resolve();
              await goOn.promise;
            });
          },
        }),
      ],
    });
    // The server takes no new connection by then, so this needs one that is already open.
    const agent = new Agent({ keepAlive: true, maxSockets: 1 });
    cleanup.push(() => agent.destroy());
    const status = async () => {
      const call = request(`${f.url}/v2/health`, { agent, headers: { host: 'cloud.test' } }).end();
      const [response] = await once(call, 'response');
      response.resume();
      await once(response, 'end');
      return response.statusCode;
    };
    expect(await status()).toBe(200);
    const closed = f.close();
    await stopping.promise;
    expect(await status()).toBe(503);
    goOn.resolve();
    await closed;
    expect(requests()).toEqual([
      expect.objectContaining({
        event: 'request.refused',
        attributes: expect.objectContaining({ result: 'cloud_unreachable', status: 503 }),
      }),
    ]);
  });

  it('writes the open counts of repeats at a stop', async () => {
    await start();
    for (let i = 0; i < 13; i++) await send('GET', '/v2/account');
    await recorded(10);
    await f.close();
    expect(requests()).toHaveLength(11);
    expect(requests().at(-1)?.attributes).toMatchObject({ route: 'GET account', repeats: 3 });
  });

  it('leaves the same trace id in the caller’s record and its own', async () => {
    const server = createServer();
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as { port: number };
    await new Promise((resolve) => server.close(resolve));
    const data = await mkdtemp(join(tmpdir(), 'cloud-log-'));
    const origin = `http://127.0.0.1:${port}`;
    const cloud = await startCloud({ origin, data, port, providers: {} });
    cleanup.push(() => rm(data, { recursive: true, force: true }), cloud.close);
    const failed: (string | undefined)[] = [];
    const hooks = cloudTrace(() => failed.push(currentTrace()));
    const caller = createCloudCaller({ origin, token: async () => 'x'.repeat(43), ...hooks });
    expect((await caller.call('GET account')).ok).toBe(false);
    await recorded(1);
    expect(failed).toHaveLength(1);
    expect(requests()[0].trace_id).toBe(failed[0]);
  });
});

describe('health.summary', () => {
  it('comes every 5 minutes and at a stop, and counts the requests made', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    await start();
    await send('GET', '/v2/health');
    await send('GET', '/v2/health');
    await send('GET', '/v2/account');
    // Fails this route only: the ticks that the fake clock runs must not add faults.
    f.ctx.db.exec("CREATE TRIGGER fail BEFORE INSERT ON roles BEGIN SELECT RAISE(ABORT,'no'); END");
    await send(
      'POST',
      `/v2/${f.net}/roles`,
      signed(f.a.token),
      JSON.stringify({ name: 'x', permissions: [], maxLevel: 'view' }),
    );
    const { upload, closed } = await beginUpload();
    upload.destroy();
    await closed;
    await recorded(2);
    expect(log.of('health.summary')).toEqual([]);

    vi.advanceTimersByTime(300_000);
    const [summary] = log.of('health.summary');
    expect(summary.attributes).toMatchObject({
      requests: 5,
      refused: 1,
      faults: 1,
      aborted: 1,
      relayConnections: 0,
      droppedFields: 0,
      droppedLines: 0,
      errorGroups: [{ group: log.of('handler.fault')[0].error?.group, count: 1 }],
    });
    for (const name of ['rssMb', 'heapMb', 'loopDelayP99Ms', 'databaseMb', 'freeDiskMb'])
      expect(summary.attributes?.[name]).toEqual(expect.any(Number));
    expect(summary.attributes?.routes).toContainEqual({
      route: 'GET health',
      count: 2,
      faults: 0,
      p50Ms: expect.any(Number),
      p95Ms: expect.any(Number),
    });
    expect(summary.attributes?.routes).toContainEqual(
      expect.objectContaining({ route: 'POST networks/:id/roles', count: 1, faults: 1 }),
    );

    await f.close();
    const last = log.of('health.summary').at(-1);
    expect(log.of('health.summary')).toHaveLength(2);
    expect(last?.attributes).toMatchObject({ requests: 0, routes: [] });
  });

  it('writes the relay’s bytes each hour and at a stop, and nothing else', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    let at = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => at);
    await start();
    at += 3_600_000;
    vi.advanceTimersByTime(3_600_000);
    at += 1000;
    await f.close();
    expect(log.of('traffic.summary').map((r) => r.attributes)).toEqual([
      { seconds: 3600, relayBytes: 0 },
      { seconds: 1, relayBytes: 0 },
    ]);
  });

  it('has timers that do not keep the process alive', async () => {
    const timers = vi.spyOn(globalThis, 'setInterval');
    await start();
    for (const every of [300_000, 3_600_000]) {
      const summary = timers.mock.calls.findIndex(([, ms]) => ms === every);
      expect(timers.mock.results[summary]?.value.hasRef()).toBe(false);
    }
  });
});

it('gives each place that writes its own event', async () => {
  await start();
  // A proxy that sends no address.
  await send('POST', '/v2/auth/passkey/options', {}, '{}');
  expect(log.of('proxy.fault')[0]?.error?.code).toBe('MISSING_PROXY_ADDRESS');
  createStore(f.ctx, f.network).save('version', 1, { n: 1, commit: '0'.repeat(64) } as never);
  await send('GET', `/v2/library/${f.network}/versions/1/tree`, signed(f.a.token));
  expect(log.of('library.fault')).toEqual([
    expect.objectContaining({
      trace_id: TRACE,
      attributes: {
        route: 'GET library/:network/versions/:n/tree',
        exit: 128,
        step: 'ls-tree',
        reason: 'git operation failed',
      },
    }),
  ]);
  f.ctx.db.exec('DROP TABLE sessions');
  f.tick();
  expect(log.of('tick.fault').length).toBeGreaterThan(0);
});

it('keeps a marker out of every line', async () => {
  const MARK = 'zqxmarker5217';
  const provider = await startTestProvider();
  cleanup.push(provider.close);
  await start({
    mailer: async (to) => {
      throw Object.assign(new Error(`cannot send to ${to} ${MARK}`), { code: MARK, name: MARK });
    },
  });
  const person = { ...signed(f.a.token), 'x-marker': MARK };
  const post = (url: string, body: object, headers: Record<string, string> = person) =>
    send('POST', url, headers, JSON.stringify(body));
  const role = { name: MARK, permissions: [], maxLevel: 'view' };
  // Succeeds: a name, and a path in the Library.
  expect((await post(`/v2/${f.net}/roles`, role)).statusCode).toBe(200);
  const change = {
    id: randomUUID(),
    base: 0,
    reason: MARK,
    files: [
      { kind: 'put', path: `skills/${MARK}/SKILL.md`, content: { text: MARK }, previous: null },
    ],
  };
  expect((await post(`/v2/library/${f.network}/changes`, change)).statusCode).toBe(200);
  // Refused: a query, a header, a body and an address.
  await send('GET', `/v2/${MARK}?code=${MARK}`, { 'x-marker': MARK, traceparent: MARK });
  await send('GET', `/v2/account?q=${MARK}`, { authorization: `Bearer ${MARK}`, origin: MARK });
  await post(`/v2/${f.net}/roles`, { [MARK]: MARK });
  await send('POST', '/v2/mail/ack', person, `{"${MARK}`);
  // Fails: an error whose text and name hold it, a git step on a path that holds it, and a mailer.
  f.ctx.db.exec(
    `CREATE TRIGGER fail BEFORE INSERT ON roles BEGIN SELECT RAISE(ABORT,'${MARK}'); END`,
  );
  const another = { ...role, name: `${MARK} 2` };
  expect((await post(`/v2/${f.net}/roles`, another)).statusCode).toBe(503);
  createStore(f.ctx, f.network).save('version', 1, { n: 1, commit: MARK } as never);
  await send(
    'GET',
    `/v2/library/${f.network}/versions/1/file?path=skills/${MARK}/SKILL.md`,
    person,
  );
  const members = (await f.a.call(`GET ${f.net}/roles`)).value;
  await post(`/v2/${f.net}/invites`, {
    role: members.find((r: { name: string }) => r.name === 'Member').id,
    email: `${MARK}@example.org`,
    shares: [],
  });
  // A provider's answers: one that signs in, and one that is refused.
  const data = await mkdtemp(join(tmpdir(), 'cloud-mark-'));
  const config = { issuer: provider.issuer, clientId: 'c', clientSecret: 's' };
  const signIn = await startCloud({
    origin: 'https://localhost',
    data,
    port: 0,
    providers: { google: config },
  });
  cleanup.push(() => rm(data, { recursive: true, force: true }), signIn.close);
  for (const email of [`${MARK}@example.org`, MARK]) {
    provider.addUser({ id: MARK, name: MARK, email });
    const host = { host: 'localhost', 'x-forwarded-for': '192.0.2.1' };
    const begun = await signIn.app.inject({ url: '/v2/auth/google/start', headers: host });
    const redirect = await fetch(String(begun.headers.location), { redirect: 'manual' });
    const back = new URL(String(redirect.headers.get('location')));
    await signIn.app.inject({
      url: back.pathname + back.search,
      headers: { ...host, cookie: `__Host-state=${begun.cookies[0].value}` },
    });
  }
  await f.close();

  // It would see one: the lines of every kind of call are here, and so is a planted one.
  const events = new Set(log.records().map((r) => r.event));
  for (const event of [
    'request.refused',
    'request.failed',
    'handler.fault',
    'library.fault',
    'invites.fault',
    'health.summary',
  ])
    expect(events).toContain(event);
  const leaked = () => log.text().toLowerCase().includes(MARK);
  expect(leaked()).toBe(false);
  process.stdout.write(`${MARK.toUpperCase()}\n`);
  expect(leaked()).toBe(true);
});

describe('the built server', () => {
  const run = (child: ChildProcess) => {
    const lines: string[] = [];
    createInterface({ input: child.stdout as NodeJS.ReadableStream }).on('line', (l) =>
      lines.push(l),
    );
    const records = () => lines.map((line) => JSON.parse(line));
    return { lines, records, exit: once(child, 'close') };
  };
  let out: string;
  beforeAll(async () => {
    out = await mkdtemp(join(tmpdir(), 'cloud-build-'));
    const built = spawnSync(
      process.execPath,
      ['tools/build/build-network.mjs', 'server', '--out', out],
      { encoding: 'utf8' },
    );
    if (built.status) throw Error(built.stderr);
    // Ends the running server in the way it is told to.
    await writeFile(
      join(out, 'crash.mjs'),
      `import fs from 'node:fs';
       import { syncBuiltinESMExports } from 'node:module';
       process.stdin.once('data', (way) => {
         const error = new RangeError('private-text');
         const write = { 'no log': () => { throw error; }, hang: () => { for (;;); } }[way];
         if (write) {
           fs.writeSync = write;
           syncBuiltinESMExports();
         }
         if (String(way) === 'reject') void Promise.reject(error);
         else throw error;
       });`,
    );
  }, 60_000);
  afterAll(() => rm(out, { recursive: true, force: true }));
  const serve = async (config: object, preload: string[] = []) => {
    const file = join(out, `${randomUUID()}.json`);
    await writeFile(file, JSON.stringify(config));
    const child = spawn(process.execPath, [...preload, join(out, 'server.mjs'), '--config', file]);
    cleanup.push(() => void child.kill('SIGKILL'));
    // Under systemd both streams end up in the one journal.
    let stderr = '';
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    return { child, stderr: () => stderr, ...run(child) };
  };

  it('says why it could not start, without the text', async () => {
    const server = await serve({ origin: 'private-text' });
    expect(await server.exit).toEqual([1, null]);
    expect(server.records()).toEqual([
      expect.objectContaining({
        event: 'cloud.start_failed',
        severity: 'FATAL',
        error: expect.objectContaining({ type: 'ZodError' }),
      }),
    ]);
    expect(server.lines.join()).not.toContain('private-text');
  });

  const crashing = async () => {
    // Short: the path of its control socket may hold about 100 characters.
    const data = await mkdtemp(join(out, 'd'));
    const server = await serve({ origin: 'http://127.0.0.1:1', data, port: 0, providers: {} }, [
      '--import',
      pathToFileURL(join(out, 'crash.mjs')).href,
    ]);
    await vi.waitFor(() => expect(server.lines.length).toBeGreaterThan(0), 15_000);
    expect(server.records()[0].event).toBe('cloud.ready');
    return server;
  };

  it.each(['throw', 'reject'])(
    'writes its port and version, and records what ends it: %s',
    async (way) => {
      const { version } = JSON.parse(readFileSync('package.json', 'utf8'));
      const server = await crashing();
      expect(server.records()[0]).toMatchObject({
        event: 'cloud.ready',
        version,
        attributes: { port: expect.any(Number) },
      });
      server.child.stdin?.write(way);
      expect(await server.exit).toEqual([1, null]);
      expect(server.records().at(-1)).toMatchObject({
        event: 'process.uncaught_error',
        severity: 'FATAL',
        error: { type: 'RangeError' },
      });
      expect(server.lines.join() + server.stderr()).not.toContain('private-text');
    },
  );

  it.each([
    ['no log', [1, null]],
    ['hang', [null, 'SIGKILL']],
  ])('still ends when the last record can’t be written: %s', async (way, ending) => {
    const server = await crashing();
    server.child.stdin?.write(way);
    expect(await server.exit).toEqual(ending);
    expect(server.lines.join() + server.stderr()).not.toContain('private-text');
  });
});
