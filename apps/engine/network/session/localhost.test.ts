import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer, type ServerResponse } from 'node:http';
import { expect, it, onTestFinished, vi } from 'vitest';
import { WebSocketServer } from 'ws';
import { createLocalhost } from './localhost';

const who = { person: randomUUID(), via: 'client', device: randomUUID() } as const;
const id = randomUUID();
it.each(['//192.168.1.1/', 'http://192.168.1.1/', '/\\192.168.1.1/', '/\r\n'])(
  'refuses a LAN address or invalid target %s',
  async (path) => {
    const close = vi.fn();
    const proxy = createLocalhost({ name: 'abc/12345', send: async () => {}, close }, () => false);
    await proxy.handle(
      { kind: 'localhost', body: { t: 'http', id, method: 'GET', path, headers: {} } },
      who,
    );
    expect(close).toHaveBeenCalledWith('invalid');
    proxy.dispose(null);
  },
);
it('refuses the engine’s own listener before making a request', async () => {
  const close = vi.fn();
  const proxy = createLocalhost(
    { name: 'abc/12345', send: async () => {}, close },
    (port) => port === 12345,
  );
  await proxy.handle(
    { kind: 'localhost', body: { t: 'ws-open', id, path: '/', protocols: [] } },
    who,
  );
  expect(close).toHaveBeenCalledWith('no_access');
  proxy.dispose(null);
});
it('streams a loopback response without forwarding authorization or following redirects', async ({
  onTestFinished,
}) => {
  const server = createServer((req, res) => {
    res.writeHead(302, { location: '/other' });
    res.end(req.headers.authorization ?? 'public');
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  onTestFinished(() => {
    server.close();
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw Error('No port');
  const replies: unknown[] = [];
  const proxy = createLocalhost(
    {
      name: `abc/${address.port}`,
      send: async (text) => {
        replies.push(JSON.parse(text));
      },
      close: vi.fn(),
    },
    () => false,
  );
  onTestFinished(() => proxy.dispose(null));
  await proxy.handle(
    {
      kind: 'localhost',
      body: {
        t: 'http',
        id,
        method: 'GET',
        path: '/',
        headers: { cookie: 'private', authorization: 'private' },
      },
    },
    who,
  );
  await vi.waitFor(() => expect(replies).toContainEqual({ id, body: '', more: false }));
  expect(replies[0]).toMatchObject({ id, status: 302 });
  expect(replies[0]).not.toHaveProperty('setCookie');
  expect(replies[1]).toMatchObject({ id, body: Buffer.from('public').toString('base64') });
});

it.each([true, false])('reports the WebSocket handshake once (available=%s)', async (available) => {
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw Error('No port');
  if (!available) await new Promise<void>((resolve) => server.close(() => resolve()));
  const replies: unknown[] = [];
  const proxy = createLocalhost(
    {
      name: `abc/${address.port}`,
      send: async (text) => {
        replies.push(JSON.parse(text));
      },
      close: vi.fn(),
    },
    () => false,
  );
  onTestFinished(() => {
    proxy.dispose(null);
    if (available) {
      for (const socket of server.clients) socket.terminate();
      server.close();
    }
  });
  await proxy.handle(
    { kind: 'localhost', body: { t: 'ws-open', id, path: '/', protocols: ['hmr'] } },
    who,
  );
  await vi.waitFor(() =>
    expect(replies).toEqual([
      available
        ? { t: 'ws-opened', protocol: 'hmr', id }
        : { t: 'ws-close', code: 1006, reason: 'Connection failed', id },
    ]),
  );
});
it('reports 1006 even when protocol negotiation fails before opening a socket', async () => {
  const replies: unknown[] = [];
  const proxy = createLocalhost(
    {
      name: 'abc/12345',
      send: async (text) => {
        replies.push(JSON.parse(text));
      },
      close: vi.fn(),
    },
    () => false,
  );
  try {
    await proxy.handle(
      { kind: 'localhost', body: { t: 'ws-open', id, path: '/', protocols: ['bad protocol'] } },
      who,
    );
    expect(replies).toEqual([{ t: 'ws-close', id, code: 1006, reason: 'Connection failed' }]);
  } finally {
    proxy.dispose(null);
  }
});

it('keeps other streams alive after an early HTTP rejection and late socket frames', async ({
  onTestFinished,
}) => {
  const server = createServer((_, res) => {
    res.writeHead(413);
    res.end();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw Error();
  const close = vi.fn(),
    send = vi.fn(async (_body: string) => {});
  const proxy = createLocalhost({ name: `abc/${address.port}`, close, send }, () => false);
  onTestFinished(() => {
    proxy.dispose(null);
    server.close();
  });
  await proxy.handle(
    { kind: 'localhost', body: { t: 'http', id, path: '/', method: 'POST', headers: {} } },
    who,
  );
  await vi.waitFor(() =>
    expect(send).toHaveBeenCalledWith(JSON.stringify({ id, body: '', more: false })),
  );
  await proxy.handle(
    { kind: 'localhost', body: { t: 'http-body', id, body: '', more: false } },
    who,
  );
  const socket = randomUUID();
  await proxy.handle(
    { kind: 'localhost', body: { t: 'ws-open', id: socket, path: '/', protocols: [] } },
    who,
  );
  await vi.waitFor(() =>
    expect(send.mock.calls.some(([s]) => JSON.parse(s).t === 'ws-close')).toBe(true),
  );
  await proxy.handle(
    { kind: 'localhost', body: { t: 'ws-data', id: socket, data: '', binary: false } },
    who,
  );
  await proxy.handle({ kind: 'localhost', body: { t: 'ws-close', id: socket, code: 1000 } }, who);
  expect(close).not.toHaveBeenCalled();
});

type Sent = { id: string; status?: number; body?: string; more?: boolean } & Record<
  string,
  unknown
>;
async function listening(handler: Parameters<typeof createServer>[1]) {
  const server = createServer(handler);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  onTestFinished(() => {
    server.closeAllConnections();
    server.close();
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw Error('No port');
  return address.port;
}
function proxyTo(port: number, idle?: number) {
  const replies: Sent[] = [];
  const close = vi.fn();
  const proxy = createLocalhost(
    {
      name: `abc/${port}`,
      send: async (text) => {
        replies.push(JSON.parse(text));
      },
      close,
    },
    () => false,
    idle,
  );
  onTestFinished(() => proxy.dispose(null));
  const send = (body: Record<string, unknown>) =>
    proxy.handle({ kind: 'localhost', body: body as never }, who);
  const get = (id: string, path = '/', headers: Record<string, string> = {}) =>
    send({ t: 'http', id, method: 'GET', path, headers });
  return { send, get, replies, close };
}
async function events() {
  const open = new Set<string>();
  const port = await listening((req, res) => {
    if (!req.url?.startsWith('/events')) return res.end('page');
    open.add(req.url);
    res.on('close', () => open.delete(req.url ?? ''));
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write('data: one\n\n');
  });
  return { open, ...proxyTo(port) };
}
const started = (replies: Sent[], id: string) =>
  vi.waitFor(() => expect(replies.some((r) => r.id === id && r.body)).toBe(true));

it('takes forty reloads of a page with an open event stream on one channel', async () => {
  const s = await events();
  for (let i = 0; i < 40; i++) {
    const stream = randomUUID();
    await s.get(stream, `/events?${i}`);
    await started(s.replies, stream);
    await s.send({ t: 'http-cancel', id: stream });
  }
  await vi.waitFor(() => expect(s.open.size).toBe(0));
  const page = randomUUID();
  await s.get(page);
  await vi.waitFor(() => expect(s.replies).toContainEqual({ id: page, body: '', more: false }));
  expect(s.close).not.toHaveBeenCalled();
});

it('frees a cancelled place at once and says nothing more about that request', async () => {
  const s = await events();
  const streams = Array.from({ length: 32 }, () => randomUUID());
  for (const [i, stream] of streams.entries()) await s.get(stream, `/events?${i}`);
  for (const stream of streams) await started(s.replies, stream);
  await s.send({ t: 'http-cancel', id: streams[0] });
  const count = s.replies.length;
  await s.get(randomUUID(), '/events?next');
  expect(s.close).not.toHaveBeenCalled();
  await vi.waitFor(() => expect(s.open.size).toBe(32));
  expect(s.replies.slice(count).filter((r) => r.id === streams[0])).toEqual([]);
});

it('ignores a cancel for a request it does not hold', async () => {
  const s = await events();
  const page = randomUUID();
  await s.get(page);
  await vi.waitFor(() => expect(s.replies).toContainEqual({ id: page, body: '', more: false }));
  await s.send({ t: 'http-cancel', id: page });
  await s.send({ t: 'http-cancel', id: randomUUID() });
  expect(s.close).not.toHaveBeenCalled();
});

it('passes Cookie in and Set-Cookie out as a list, and no other credential', async () => {
  let asked: Record<string, unknown> = {};
  const port = await listening((req, res) => {
    asked = req.headers;
    res.writeHead(200, { 'set-cookie': ['a=1; Path=/', 'b=2, with comma'], cookie: 'not=mine' });
    res.end();
  });
  const s = proxyTo(port);
  await s.get(randomUUID(), '/', {
    Cookie: 'session=abc; other=1',
    'set-cookie': 'forged=1',
    authorization: 'x',
  });
  await vi.waitFor(() => expect(s.replies.at(-1)).toMatchObject({ more: false }));
  expect(asked.cookie).toBe('session=abc; other=1');
  expect(asked).not.toHaveProperty('set-cookie');
  expect(asked).not.toHaveProperty('authorization');
  expect(s.replies[0].setCookie).toEqual(['a=1; Path=/', 'b=2, with comma']);
  expect(s.replies[0].headers).not.toHaveProperty('set-cookie');
  expect(s.replies[0].headers).not.toHaveProperty('cookie');
});

it('sets the Cookie of a WebSocket open on the upgrade request and nowhere else', async () => {
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw Error('No port');
  const asked: (string | undefined)[] = [];
  server.on('connection', (_socket, req) => asked.push(req.headers.cookie));
  const s = proxyTo(address.port);
  onTestFinished(() => {
    for (const socket of server.clients) socket.terminate();
    server.close();
  });
  const open = (cookie?: string) =>
    s.send({ t: 'ws-open', id: randomUUID(), path: '/', protocols: ['hmr'], cookie });
  await open('session=abc; other=1');
  await vi.waitFor(() => expect(s.replies).toHaveLength(1));
  await open();
  await vi.waitFor(() => expect(s.replies).toHaveLength(2));
  expect(asked).toEqual(['session=abc; other=1', undefined]);
  expect(s.replies).toMatchObject([
    { t: 'ws-opened', protocol: 'hmr' },
    { t: 'ws-opened', protocol: 'hmr' },
  ]);
});

it('ends an answer that stays silent, but not an event stream that has begun', async () => {
  let stream: ServerResponse | undefined;
  const port = await listening((req, res) => {
    if (req.url === '/silent') return;
    res.writeHead(req.url === '/failed' ? 500 : 200, {
      'content-type': req.url === '/page' ? 'text/plain' : 'text/event-stream; charset=utf-8',
    });
    res.write('one');
    if (req.url === '/events') stream = res;
  });
  const s = proxyTo(port, 200);
  const ids = { events: randomUUID(), page: randomUUID(), failed: randomUUID() };
  for (const [path, request] of Object.entries(ids)) await s.get(request, `/${path}`);
  const silent = randomUUID();
  await s.get(silent, '/silent');
  const lost = (request: string) => ({ id: request, error: 'machine_offline' });
  await vi.waitFor(() => {
    for (const request of [ids.page, ids.failed, silent])
      expect(s.replies).toContainEqual(lost(request));
  });
  // Those were silent for the whole limit, and the stream has been silent for as long.
  expect(s.replies).not.toContainEqual(lost(ids.events));
  stream?.end('two');
  await vi.waitFor(() =>
    expect(s.replies).toContainEqual({ id: ids.events, body: '', more: false }),
  );
});
