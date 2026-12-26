import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { createChannels } from '@conduit/protocol/network/channel';
import type { DeviceCertificate } from '@conduit/protocol/network/identity';
import { expect, it, onTestFinished, vi } from 'vitest';
import { WebSocketServer } from 'ws';
import { acceptChannel } from './accept';
import { createLocalhost } from './localhost';

const marker = 'MARKER-cookie-value';
const machine = randomUUID(),
  device = randomUUID(),
  person = randomUUID();

it('writes neither Cookie nor Set-Cookie to any log, error or audit text', async () => {
  const written: unknown[] = [];
  const keep = (...parts: unknown[]) => {
    written.push(parts.map((part) => (part instanceof Error ? part.stack : JSON.stringify(part))));
    return true;
  };
  for (const level of ['log', 'info', 'warn', 'error', 'debug', 'trace'] as const)
    vi.spyOn(console, level).mockImplementation(keep);
  vi.spyOn(process.stderr, 'write').mockImplementation(keep);
  vi.spyOn(process.stdout, 'write').mockImplementation(keep);
  onTestFinished(() => void vi.restoreAllMocks());

  const server = createServer((_req, res) => {
    res.writeHead(200, { 'set-cookie': [`s=${marker}`] });
    res.end();
  });
  const upgraded: (string | undefined)[] = [];
  const sockets = new WebSocketServer({ server });
  sockets.on('connection', (_socket, req) => upgraded.push(req.headers.cookie));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  onTestFinished(() => {
    for (const socket of sockets.clients) socket.terminate();
    server.close();
  });
  const { port } = server.address() as { port: number };

  let allowed = true;
  const access: Parameters<typeof acceptChannel>[0]['access'] = {
    blocked: () => null,
    reaches: () => true,
    decide: () => (allowed ? { ok: true, files: 'owner' } : { ok: false, error: 'no_access' }),
    apply: async () => ({ ok: true, value: undefined }),
    onChanged: () => () => {},
  };
  const from: DeviceCertificate = {
    iss: 'https://cloud.test',
    sub: device,
    person,
    kind: 'client',
    sign: { kty: 'EC', crv: 'P-256', x: 'A'.repeat(43), y: 'B'.repeat(43) },
    encrypt: { kty: 'EC', crv: 'P-256', x: 'A'.repeat(43), y: 'B'.repeat(43) },
    iat: 0,
    exp: Date.now() + 86_400_000,
    serial: randomUUID(),
  };
  const engine = createChannels({
    first: false,
    post: (f) => client.receive(f),
    accept: (channel) =>
      acceptChannel(
        {
          machine,
          access,
          resolve: () => [{ kind: 'session', session: 'abc', machine }],
          open: (ch) => createLocalhost(ch, () => false),
          dropped: keep,
          refusedAudit: keep,
        },
        from,
        channel,
      ),
  });
  const client = createChannels({
    first: true,
    post: (f) => engine.receive(f),
    accept: () => {
      throw Error();
    },
  });
  const ask = async (cookie: string, extra: object = {}) => {
    const channel = client.open('localhost', `abc/${port}`);
    const replies: string[] = [];
    channel.onMessage((body) => void replies.push(body));
    const ended = new Promise<void>((resolve) => channel.onClose(() => resolve()));
    const request = { t: 'http', id: randomUUID(), method: 'GET', path: '/', ...extra };
    await channel.send(JSON.stringify({ ...request, headers: { cookie } })).catch(() => {});
    return { replies, ended };
  };

  /** A WebSocket open carries its Cookie in the message, not among request headers. */
  const socket = async (cookie: string, extra: object = {}) => {
    const channel = client.open('localhost', `abc/${port}`);
    const replies: string[] = [];
    channel.onMessage((body) => void replies.push(body));
    const ended = new Promise<void>((resolve) => channel.onClose(() => resolve()));
    const open = { t: 'ws-open', id: randomUUID(), path: '/', protocols: [], cookie, ...extra };
    await channel.send(JSON.stringify(open)).catch(() => {});
    return { replies, ended };
  };
  const opened = await socket(`s=${marker}`);
  await vi.waitFor(() => expect(opened.replies.at(-1)).toContain('ws-opened'));
  expect(upgraded).toEqual([`s=${marker}`]);
  const broken = await socket(`s=${marker}\r\ninjected: 1`);
  await vi.waitFor(() => expect(broken.replies.at(-1)).toContain('ws-close'));
  await (await socket(`s=${marker}`, { unknown: true })).ended;

  const good = await ask(`s=${marker}`);
  await vi.waitFor(() => expect(good.replies.at(-1)).toContain('"more":false'));
  expect(good.replies[0]).toContain(marker);
  // Node refuses this value by throwing, an unknown field fails the schema, and a lost right is audited.
  await (await ask(`s=${marker}\r\ninjected: 1`)).ended;
  await (await ask(`s=${marker}`, { unknown: true })).ended;
  allowed = false;
  await (await ask(`s=${marker}`)).ended;
  await (await socket(`s=${marker}`)).ended;

  expect(written.length).toBeGreaterThan(0);
  expect(JSON.stringify(written)).not.toContain(marker);
});
