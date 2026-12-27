import { EventEmitter } from 'node:events';
import { createServer, type IncomingMessage, request, type Server } from 'node:http';
import { type AddressInfo, connect, type Socket } from 'node:net';
import { type Channel, createChannels } from '@conduit/protocol/network/channel';
import type { WebContents } from 'electron';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WebSocket } from 'ws';
import { createDesktopLocalhost } from './remote-localhost';

const electron = vi.hoisted(() => ({ sessions: new Map<string, unknown>(), app: {} as never }));
vi.mock('electron', () => ({
  get app() {
    return electron.app;
  },
  session: { fromPartition: (name: string) => electron.sessions.get(name) ?? fakeSession(name) },
}));

type Permit = (wc: unknown, permission: string, done: (yes: boolean) => void) => void;
function fakeSession(name: string) {
  const ses = {
    proxy: undefined as undefined | { proxyRules: string; proxyBypassRules: string },
    ask: undefined as undefined | Permit,
    check: undefined as undefined | ((wc: unknown, permission: string) => boolean),
    async setProxy(config: { proxyRules: string; proxyBypassRules: string }) {
      ses.proxy = config;
    },
    setPermissionRequestHandler(handler: Permit) {
      ses.ask = handler;
    },
    setPermissionCheckHandler(handler: (wc: unknown, permission: string) => boolean) {
      ses.check = handler;
    },
  };
  electron.sessions.set(name, ses);
  return ses;
}
const sessionFor = (name: string) => electron.sessions.get(name) as ReturnType<typeof fakeSession>;

type Up = { t: string; id: string; path: string; method: string; data: string } & Record<
  string,
  unknown
>;
const cleanups: (() => void)[] = [];

/** The agent's machine: answers over real channels, and records what it was asked. */
function agent() {
  const asked: { port: number; message: Up }[] = [];
  const channels: Channel[] = [];
  const state = {
    refuse: null as null | 'no_access',
    refusePort: 0,
    respond(ch: Channel, message: Up): void {
      const port = Number(ch.name.split('/')[1]);
      const say = (reply: object) => void ch.send(JSON.stringify({ id: message.id, ...reply }));
      if (message.t === 'http') {
        say({ status: 200, headers: { 'content-type': 'text/plain', 'x-from': 'agent' } });
        say({ body: btoa(`agent ${port} ${message.method} ${message.path}`), more: false });
      }
      if (message.t === 'ws-open') say({ t: 'ws-opened', protocol: 'vite-hmr' });
      if (message.t === 'ws-data')
        say({ t: 'ws-data', data: message.data, binary: message.binary });
      if (message.t === 'ws-close') say({ t: 'ws-close', code: message.code });
    },
  };
  const server = createChannels({
    first: false,
    post: (f) => client.receive(f),
    accept(ch: Channel) {
      channels.push(ch);
      let watch = false;
      ch.onMessage((body) => {
        const message = JSON.parse(body) as Up;
        // The first message of an offer asks only whether access is there.
        if (!watch && message.t === 'ws-data' && message.data === '') {
          watch = true;
          if (state.refuse) ch.close(state.refuse);
          return;
        }
        const port = Number(ch.name.split('/')[1]);
        if (port === state.refusePort) return ch.close('no_access');
        asked.push({ port, message });
        state.respond(ch, message);
      });
    },
  });
  const client = createChannels({
    first: true,
    post: (f) => server.receive(f),
    accept: () => {
      throw Error();
    },
  });
  const open = vi.fn(async (port: number) => client.open('localhost', `s/${port}`));
  return { asked, channels, state, open };
}

async function listen(server: Server) {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  cleanups.push(() => {
    server.closeAllConnections();
    server.close();
  });
  return (server.address() as AddressInfo).port;
}

async function setup(window = 1) {
  const seen: string[] = [];
  const sent: IncomingMessage['headers'][] = [];
  const web = createServer((req, res) => {
    sent.push(req.headers);
    seen.push(`${req.method} ${req.url} ${req.headers.host}`);
    res.end('public page');
  });
  const webPort = await listen(web);
  const lookup = vi.fn(async (_host: string): Promise<string[]> => ['93.184.216.34']);
  const dial = vi.fn((_port: number, _addresses: readonly string[]) =>
    connect(webPort, '127.0.0.1'),
  );
  const localhost = createDesktopLocalhost({ lookup, connect: dial });
  cleanups.push(() => localhost.close(window));
  const remote = agent();
  const offer = await localhost.offer(window, 'm', 's', remote.open);
  if (!('partition' in offer)) throw Error(`refused: ${offer.refused}`);
  const rules = sessionFor(offer.partition).proxy;
  const port = Number(rules?.proxyRules.split(':')[1]);
  const login = localhost.login({
    isProxy: true,
    host: '127.0.0.1',
    port,
    realm: 'conduit',
    scheme: 'basic',
  });
  const auth = `Basic ${btoa(`${login?.username}:${login?.password}`)}`;

  function get(
    url: string,
    {
      method = 'GET',
      headers = {} as Record<string, string>,
      body = undefined as string | undefined,
      authorised = true,
    } = {},
  ) {
    return new Promise<{ status: number; headers: IncomingMessage['headers']; body: string }>(
      (resolve, reject) => {
        const req = request({
          host: '127.0.0.1',
          port,
          path: url,
          method,
          agent: false,
          headers: {
            host: new URL(url).host,
            ...(authorised ? { 'proxy-authorization': auth } : {}),
            ...headers,
          },
        });
        req.on('error', reject);
        req.on('response', (res) => {
          let text = '';
          res.on('data', (chunk) => {
            text += chunk;
          });
          res.on('end', () =>
            resolve({ status: res.statusCode ?? 0, headers: res.headers, body: text }),
          );
        });
        req.end(body);
      },
    );
  }
  function tunnel(target: string, authorised = true) {
    return new Promise<{ status: number; socket: Socket }>((resolve, reject) => {
      const socket = connect(port, '127.0.0.1');
      cleanups.push(() => socket.destroy());
      socket.on('error', reject);
      socket.once('data', (data) =>
        resolve({ status: Number(data.toString().split(' ')[1]), socket }),
      );
      socket.write(
        `CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\n${authorised ? `Proxy-Authorization: ${auth}\r\n` : ''}\r\n`,
      );
    });
  }
  async function websocket(target: string, headers: Record<string, string> = {}) {
    const { socket } = await tunnel(target);
    const ws = new WebSocket(`ws://${target}/hmr?x=1`, ['vite-hmr'], {
      headers,
      createConnection: () => socket,
    });
    ws.on('error', () => {});
    return { ws, socket };
  }
  return {
    localhost,
    remote,
    offer,
    port,
    auth,
    lookup,
    dial,
    seen,
    sent,
    webPort,
    get,
    tunnel,
    websocket,
  };
}

const closed = (socket: Socket) =>
  new Promise<void>((resolve) => {
    if (socket.destroyed) resolve();
    socket.once('close', () => resolve());
  });
const owner = (id: number) => ({ id }) as WebContents;

beforeEach(() => {
  electron.app = new EventEmitter() as never;
  electron.sessions.clear();
});
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
});

describe('offer', () => {
  it('gives a partition whose only way out is the proxy, loopback included', async () => {
    const s = await setup();
    const ses = sessionFor(s.offer.partition);
    expect(ses.proxy).toEqual({
      proxyRules: `127.0.0.1:${s.port}`,
      proxyBypassRules: '<-loopback>',
    });
    expect(s.offer.partition).not.toMatch(/^persist:/);
    const again = await s.localhost.offer(1, 'm', 's', s.remote.open);
    expect(again).toEqual(s.offer);
    const other = await s.localhost.offer(1, 'other', 's', s.remote.open);
    expect(other).not.toEqual(s.offer);
  });

  it('grants fullscreen and writing the clipboard, and nothing else', async () => {
    const s = await setup();
    const ses = sessionFor(s.offer.partition);
    for (const [permission, expected] of [
      ['fullscreen', true],
      ['clipboard-sanitized-write', true],
      ['media', false],
      ['geolocation', false],
      ['notifications', false],
      ['clipboard-read', false],
      ['openExternal', false],
    ] as const) {
      const done = vi.fn();
      ses.ask?.(null, permission, done);
      expect(done, permission).toHaveBeenCalledWith(expected);
      expect(ses.check?.(null, permission), permission).toBe(expected);
    }
  });

  it.each([
    ['no_access', 'no_access'],
    ['offline', 'offline'],
  ] as const)('is refused with %s', async (kind, refused) => {
    const s = await setup();
    const remote = agent();
    if (kind === 'no_access') remote.state.refuse = 'no_access';
    else remote.open.mockRejectedValue(new Error('gone'));
    expect(await s.localhost.offer(1, 'm2', 's', remote.open)).toEqual({ refused });
    expect(remote.asked).toEqual([]);
  });
});

describe('the password', () => {
  it('is asked of every request and tunnel', async () => {
    const s = await setup();
    const reply = await s.get('http://localhost:5173/', { authorised: false });
    expect(reply.status).toBe(407);
    expect(reply.headers['proxy-authenticate']).toBe('Basic realm="conduit"');
    expect((await s.get('http://public.example/', { authorised: false })).status).toBe(407);
    expect((await s.tunnel('localhost:5173', false)).status).toBe(407);
    expect(
      (await s.get('http://localhost:5173/', { headers: { 'proxy-authorization': 'Basic eDp5' } }))
        .status,
    ).toBe(407);
    expect(s.remote.asked).toEqual([]);
    expect(s.seen).toEqual([]);
  });

  it('is given only to a challenge from its own proxy', async () => {
    const s = await setup();
    const info = {
      isProxy: true,
      host: '127.0.0.1',
      port: s.port,
      realm: 'conduit',
      scheme: 'basic',
    };
    expect(s.localhost.login(info)?.password).toBeTruthy();
    for (const wrong of [{ isProxy: false }, { host: 'example.test' }, { port: s.port + 1 }])
      expect(s.localhost.login({ ...info, ...wrong })).toBeNull();
    const other = await setup();
    expect(other.localhost.login(info)).toBeNull();
  });
});

describe('the guest', () => {
  it('attaches only to a partition offered to its window', async () => {
    const s = await setup();
    const src = 'http://localhost:5173/';
    const { partition } = s.offer;
    expect(s.localhost.prepareGuest(owner(2), src, partition, {})).toBe(false);
    expect(s.localhost.prepareGuest(owner(1), src, `${partition}x`, {})).toBe(false);
    expect(s.localhost.prepareGuest(owner(1), 'file:///etc/passwd', partition, {})).toBe(false);
    expect(s.localhost.prepareGuest(owner(2), src, 'persist:webview', {})).toBe(true);
    const preferences: Electron.WebPreferences = {};
    expect(s.localhost.prepareGuest(owner(1), src, partition, preferences)).toBe(true);
    expect(preferences.partition).toBe(partition);
  });

  it('keeps WebRTC inside the proxy', async () => {
    const s = await setup();
    const host = owner(1);
    s.localhost.prepareGuest(host, 'http://localhost:5173/', s.offer.partition, {});
    const restrict = vi.fn();
    (electron.app as EventEmitter).emit(
      'web-contents-created',
      {},
      {
        getType: () => 'webview',
        hostWebContents: host,
        session: sessionFor(s.offer.partition),
        setWebRTCIPHandlingPolicy: restrict,
      },
    );
    expect(restrict).toHaveBeenCalledWith('disable_non_proxied_udp');
  });

  const loopback = [
    'http://localhost:5173/a',
    'https://app.localhost/',
    'http://127.1.2.3/',
    'http://[::1]/',
  ];
  const privately = ['http://0.0.0.0:80/', 'http://192.168.1.1/', 'http://printer.local/'];

  it('sends a loopback pop-up to a tab, never to this computer’s browser', async () => {
    const s = await setup();
    const inside = { session: sessionFor(s.offer.partition) } as unknown as WebContents;
    s.localhost.prepareGuest(owner(1), 'http://localhost:1/', s.offer.partition, {});
    for (const url of loopback) {
      expect(s.localhost.popup(inside, url, 'in-app-foreground'), url).toBe('in-app-foreground');
      expect(s.localhost.popup(inside, url, 'in-app-background'), url).toBe('in-app-background');
      // Ctrl+click asks for the system browser, which would open this computer's own localhost.
      expect(s.localhost.popup(inside, url, 'external'), url).toBe('in-app-background');
      expect(s.localhost.popup(inside, url, 'deny'), url).toBe('deny');
    }
  });

  it('opens no window on this computer’s network, and leaves other guests alone', async () => {
    const s = await setup();
    const inside = { session: sessionFor(s.offer.partition) } as unknown as WebContents;
    s.localhost.prepareGuest(owner(1), 'http://localhost:1/', s.offer.partition, {});
    for (const url of privately)
      for (const route of ['in-app-foreground', 'external'] as const)
        expect(s.localhost.popup(inside, url, route), url).toBe('deny');
    expect(s.localhost.popup(inside, 'https://example.test/', 'external')).toBe('external');
    const elsewhere = { session: {} } as unknown as WebContents;
    for (const url of [...loopback, ...privately])
      expect(s.localhost.popup(elsewhere, url, 'external'), url).toBe('external');
  });
});

describe('loopback addresses', () => {
  it("reach the agent's machine and never this one", async () => {
    const s = await setup();
    for (const host of ['localhost', '127.0.0.1', '[::1]', 'app.localhost']) {
      const reply = await s.get(`http://${host}:${s.webPort}/a?b=1`);
      expect(reply.body, host).toBe(`agent ${s.webPort} GET /a?b=1`);
      expect(reply.headers['x-from']).toBe('agent');
    }
    expect(s.seen).toEqual([]);
    expect(s.dial).not.toHaveBeenCalled();
    expect(s.lookup).not.toHaveBeenCalled();
  });

  it('opens one channel for each port', async () => {
    const s = await setup();
    await s.get('http://localhost:5173/');
    await s.get('http://localhost:5173/b');
    await s.get('http://localhost:9000/');
    expect(s.remote.open.mock.calls.map(([port]) => port)).toEqual([1, 5173, 9000]);
  });

  it('sends no credentials of this computer', async () => {
    const s = await setup();
    await s.get('http://localhost:5173/', { headers: { accept: 'text/html', authorization: 'x' } });
    expect(s.remote.asked[0].message.headers).toEqual({ accept: 'text/html' });
  });

  it('sends a body as http-body messages', async () => {
    const s = await setup();
    s.remote.state.respond = (ch, message) => {
      if (message.t !== 'http-body' || message.more) return;
      void ch.send(JSON.stringify({ id: message.id, status: 204, headers: {} }));
      void ch.send(JSON.stringify({ id: message.id, body: '', more: false }));
    };
    const body = 'x'.repeat(100_000);
    const reply = await s.get('http://localhost:5173/api', { method: 'POST', body });
    expect(reply.status).toBe(204);
    const [first, ...chunks] = s.remote.asked.map(({ message }) => message);
    expect(first).toMatchObject({ t: 'http', method: 'POST', path: '/api' });
    expect(chunks.every((chunk) => chunk.t === 'http-body')).toBe(true);
    expect(chunks.map((chunk) => atob(chunk.body as string)).join('')).toBe(body);
  });

  it('hands a redirect back to the page', async () => {
    const s = await setup();
    s.remote.state.respond = (ch, { id }) => {
      const headers = { location: `http://localhost:${s.webPort}/next` };
      void ch.send(JSON.stringify({ id, status: 302, headers }));
      void ch.send(JSON.stringify({ id, body: '', more: false }));
    };
    const reply = await s.get('http://localhost:5173/');
    expect(reply.status).toBe(302);
    expect(reply.headers.location).toBe(`http://localhost:${s.webPort}/next`);
    expect(s.seen).toEqual([]);
  });

  it('never lets the other machine ask for the password', async () => {
    const s = await setup();
    s.remote.state.respond = (ch, { id }) => {
      const headers = { 'proxy-authenticate': 'Basic realm="x"' };
      void ch.send(JSON.stringify({ id, status: 407, headers }));
      void ch.send(JSON.stringify({ id, body: '', more: false }));
    };
    const reply = await s.get('http://localhost:5173/');
    expect(reply.status).toBe(502);
    expect(reply.headers['proxy-authenticate']).toBeUndefined();
  });

  it('refuses one port without ending the others', async () => {
    const s = await setup();
    s.remote.state.refusePort = 7000;
    expect((await s.get('http://localhost:7000/')).status).toBe(502);
    expect((await s.get('http://localhost:5173/')).status).toBe(200);
  });

  it('stays within what one channel may hold', async () => {
    const s = await setup();
    s.remote.state.respond = () => {};
    const waiting = Array.from({ length: 32 }, () =>
      s.get('http://localhost:5173/').catch(() => {}),
    );
    await vi.waitFor(() => expect(s.remote.asked).toHaveLength(32));
    expect((await s.get('http://localhost:5173/')).status).toBe(503);
    expect(s.remote.asked).toHaveLength(32);
    s.localhost.close(1);
    await Promise.all(waiting);
  });

  it('counts requests that wait for the same channel', async () => {
    const s = await setup();
    s.remote.state.respond = () => {};
    const open = s.remote.open.getMockImplementation();
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    s.remote.open.mockImplementation(async (port) => {
      await gate;
      return (open as NonNullable<typeof open>)(port);
    });
    const waiting = Array.from({ length: 40 }, () =>
      s.get('http://localhost:5173/').then(
        (reply) => reply.status,
        () => 0,
      ),
    );
    // Held back until every request waits on the one channel.
    await new Promise((resolve) => setTimeout(resolve, 200));
    release();
    await vi.waitFor(() => expect(s.remote.asked.length).toBeGreaterThanOrEqual(32));
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(s.remote.asked).toHaveLength(32);
    s.localhost.close(1);
    expect((await Promise.all(waiting)).filter((status) => status === 503)).toHaveLength(8);
  });

  it('stays within a number of ports', async () => {
    const s = await setup();
    for (let port = 2000; port < 2032; port++)
      expect((await s.get(`http://localhost:${port}/`)).status, `${port}`).toBe(200);
    expect((await s.get('http://localhost:3000/')).status).toBe(503);
    expect((await s.get('http://localhost:2000/')).status).toBe(200);
  });

  it('carries a socket through a tunnel, both ways', async () => {
    const s = await setup();
    const { ws } = await s.websocket(`localhost:${s.webPort}`);
    const got: unknown[] = [];
    ws.on('message', (data, binary) => got.push(binary ? [...(data as Buffer)] : String(data)));
    await new Promise((resolve) => ws.once('open', resolve));
    expect(ws.protocol).toBe('vite-hmr');
    expect(s.remote.asked[0].message).toMatchObject({
      t: 'ws-open',
      path: '/hmr?x=1',
      protocols: ['vite-hmr'],
    });
    ws.send('hello');
    ws.send(Uint8Array.of(0, 255));
    await vi.waitFor(() => expect(got).toEqual(['hello', [0, 255]]));
    const code = new Promise((resolve) => ws.once('close', resolve));
    ws.close(4000);
    expect(await code).toBe(4000);
    // This end can be closed before the proxy's, which tells the agent's machine only then.
    await vi.waitFor(() =>
      expect(s.remote.asked.at(-1)?.message).toMatchObject({ t: 'ws-close', code: 4000 }),
    );
    expect(s.seen).toEqual([]);
  });

  it('opens the socket with the cookies the request came with', async () => {
    const s = await setup();
    const { ws } = await s.websocket(`localhost:${s.webPort}`, { cookie: 'sid=abc; other=1' });
    await new Promise((resolve) => ws.once('open', resolve));
    expect(s.remote.asked[0].message).toMatchObject({ t: 'ws-open', cookie: 'sid=abc; other=1' });
    ws.close();
  });

  it('fails a socket that the agent machine could not open', async () => {
    const s = await setup();
    s.remote.state.respond = (ch, { id }) =>
      void ch.send(JSON.stringify({ t: 'ws-close', id, code: 1006 }));
    const { ws } = await s.websocket('localhost:5173');
    const open = vi.fn();
    ws.on('open', open);
    await new Promise((resolve) => ws.once('close', resolve));
    expect(open).not.toHaveBeenCalled();
  });

  it('closes a socket whose message one channel message cannot hold', async () => {
    const s = await setup();
    const { ws } = await s.websocket('localhost:5173');
    await new Promise((resolve) => ws.once('open', resolve));
    ws.send(new Uint8Array(1024 * 1024));
    expect(await new Promise((resolve) => ws.once('close', resolve))).toBe(1009);
    expect(s.remote.asked.map(({ message }) => message.t)).not.toContain('ws-data');
  });

  it('refuses TLS, which the agent machine does not speak', async () => {
    const s = await setup();
    const { status, socket } = await s.tunnel('localhost:5173');
    expect(status).toBe(200);
    socket.write(Uint8Array.of(0x16, 3, 1, 0, 5, 1, 0, 0, 1, 0));
    await closed(socket);
    expect(s.remote.asked).toEqual([]);
    expect(s.dial).not.toHaveBeenCalled();
  });
});

describe('every other address', () => {
  it.each(['10.0.0.1', '192.168.1.1', '169.254.169.254', '[fd00::1]', '0.0.0.0', 'printer.local'])(
    'refuses %s',
    async (host) => {
      const s = await setup();
      expect((await s.get(`http://${host}/`)).status).toBe(403);
      expect((await s.tunnel(`${host}:443`)).status).toBe(403);
      expect(s.dial).not.toHaveBeenCalled();
      expect(s.remote.asked).toEqual([]);
    },
  );

  it.each(['127.0.0.1', '::1', '192.168.1.1', '::ffff:127.0.0.1'])(
    'refuses a public name that resolves to %s',
    async (address) => {
      const s = await setup();
      s.lookup.mockResolvedValue(['93.184.216.34', address]);
      expect((await s.get('http://name.example/')).status).toBe(403);
      expect((await s.tunnel('name.example:443')).status).toBe(403);
      expect(s.dial).not.toHaveBeenCalled();
    },
  );

  it('connects to the address it checked, not to the name again', async () => {
    const s = await setup();
    const reply = await s.get('http://name.example:8080/a?b=1');
    expect(reply.body).toBe('public page');
    expect(s.dial).toHaveBeenLastCalledWith(8080, ['93.184.216.34']);
    expect(s.seen).toEqual(['GET /a?b=1 name.example:8080']);
    expect(s.sent[0]).not.toHaveProperty('proxy-authorization');
    const { status, socket } = await s.tunnel('name.example:443');
    expect(status).toBe(200);
    expect(s.dial).toHaveBeenLastCalledWith(443, ['93.184.216.34']);
    const answer = new Promise<string>((resolve) => socket.once('data', (d) => resolve(String(d))));
    socket.write('GET /tunnel HTTP/1.1\r\nHost: t\r\n\r\n');
    expect(await answer).toContain('public page');
    expect(s.remote.asked).toEqual([]);
  });
});

describe('the end', () => {
  it('comes with lost access: sockets close and nothing more passes', async () => {
    const s = await setup();
    const { ws, socket } = await s.websocket('localhost:5173');
    await new Promise((resolve) => ws.once('open', resolve));
    const publicTunnel = (await s.tunnel('name.example:443')).socket;
    s.remote.channels[0].close('no_access');
    await Promise.all([closed(socket), closed(publicTunnel)]);
    expect((await s.get('http://localhost:5173/')).status).toBe(403);
    expect((await s.get('http://name.example/')).status).toBe(403);
    expect(s.localhost.prepareGuest(owner(1), 'http://localhost/', s.offer.partition, {})).toBe(
      false,
    );
    const channelsClosed = s.remote.channels.map((ch) => ch.send('x').catch(() => 'closed'));
    expect(await Promise.all(channelsClosed)).toEqual(['closed', 'closed']);
  });

  it('is undone by a new offer on the same proxy', async () => {
    const s = await setup();
    s.remote.channels[0].close('no_access');
    await vi.waitFor(async () => expect((await s.get('http://localhost:5173/')).status).toBe(403));
    expect(await s.localhost.offer(1, 'm', 's', s.remote.open)).toEqual(s.offer);
    expect((await s.get('http://localhost:5173/')).status).toBe(200);
  });

  it('comes with the window: the proxy is gone', async () => {
    const s = await setup();
    await s.get('http://localhost:5173/');
    s.localhost.close(1);
    await expect(s.get('http://localhost:5173/')).rejects.toMatchObject({ code: 'ECONNREFUSED' });
    const channelsClosed = s.remote.channels.map((ch) => ch.send('x').catch(() => 'closed'));
    expect(await Promise.all(channelsClosed)).toEqual(['closed', 'closed']);
  });
});

describe('a request the page gives up', () => {
  /** Answers an event stream that stays open, and ends everything else. */
  function streaming(s: Awaited<ReturnType<typeof setup>>) {
    const plain = s.remote.state.respond;
    s.remote.state.respond = (ch, message) => {
      if (message.t !== 'http' || message.path !== '/events') return plain(ch, message);
      const headers = { 'content-type': 'text/event-stream' };
      void ch.send(JSON.stringify({ id: message.id, status: 200, headers }));
      void ch.send(JSON.stringify({ id: message.id, body: btoa('data: one'), more: true }));
    };
  }
  /** Reads until the first bytes, then walks away. */
  function reload(s: Awaited<ReturnType<typeof setup>>) {
    const auth = s.auth;
    return new Promise<void>((resolve, reject) => {
      const req = request({
        host: '127.0.0.1',
        port: s.port,
        path: 'http://localhost:5173/events',
        agent: false,
        headers: { 'proxy-authorization': auth },
      });
      req.on('error', () => {});
      req.on('response', (res) => {
        if (res.statusCode !== 200) return reject(Error(`status ${res.statusCode}`));
        res.once('data', () => {
          req.destroy();
          resolve();
        });
      });
      req.end();
    });
  }
  const messages = (s: Awaited<ReturnType<typeof setup>>, t: string) =>
    s.remote.asked.map(({ message }) => message).filter((message) => message.t === t);

  it('is cancelled on the agent machine, forty reloads in a row', async () => {
    const s = await setup();
    streaming(s);
    for (let i = 0; i < 40; i++) await reload(s);
    await vi.waitFor(() => expect(messages(s, 'http-cancel')).toHaveLength(40));
    expect(messages(s, 'http-cancel').map((m) => m.id)).toEqual(
      messages(s, 'http').map((m) => m.id),
    );
    expect((await s.get('http://localhost:5173/')).status).toBe(200);
  });

  it('is not cancelled once the answer has ended', async () => {
    const s = await setup();
    await s.get('http://localhost:5173/');
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(messages(s, 'http-cancel')).toEqual([]);
  });

  it('gets no more of its body after the cancel', async () => {
    const s = await setup();
    s.remote.state.respond = () => {};
    const req = request({
      host: '127.0.0.1',
      port: s.port,
      method: 'POST',
      path: 'http://localhost:5173/api',
      agent: false,
      headers: { 'proxy-authorization': s.auth },
    });
    req.on('error', () => {});
    req.write('x'.repeat(100_000));
    await vi.waitFor(() => expect(messages(s, 'http-body').length).toBeGreaterThan(0));
    req.destroy();
    await vi.waitFor(() => expect(messages(s, 'http-cancel')).toHaveLength(1));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(s.remote.asked.at(-1)?.message.t).toBe('http-cancel');
    expect(messages(s, 'http-body').every((m) => m.more === true)).toBe(true);
  });

  it('is cancelled when its answer is refused here', async () => {
    const s = await setup();
    s.remote.state.respond = (ch, { t, id }) => {
      if (t === 'http') void ch.send(JSON.stringify({ id, status: 407, headers: {} }));
    };
    expect((await s.get('http://localhost:5173/')).status).toBe(502);
    await vi.waitFor(() => expect(messages(s, 'http-cancel')).toHaveLength(1));
  });
});

describe('cookies', () => {
  it('pass both ways, one Set-Cookie header to a cookie', async () => {
    const s = await setup();
    s.remote.state.respond = (ch, { id }) => {
      const headers = { 'set-cookie': 'joined=1, other=2' };
      const setCookie = ['a=1; Path=/', 'b=2; HttpOnly'];
      void ch.send(JSON.stringify({ id, status: 200, headers, setCookie }));
      void ch.send(JSON.stringify({ id, body: '', more: false }));
    };
    const reply = await s.get('http://localhost:5173/', { headers: { cookie: 'a=1; b=2' } });
    expect(s.remote.asked[0].message.headers).toEqual({ cookie: 'a=1; b=2' });
    expect(reply.headers['set-cookie']).toEqual(['a=1; Path=/', 'b=2; HttpOnly']);
  });
});
