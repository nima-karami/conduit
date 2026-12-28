/**
 * A page an agent serves on `localhost`, shown on this computer. The page keeps its
 * address; its partition's only way out is a private proxy here, which sends loopback to the
 * agent's machine and checks every other address.
 */
import { randomBytes, randomUUID } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import {
  createServer,
  type IncomingHttpHeaders,
  type IncomingMessage,
  type OutgoingHttpHeaders,
  type ServerResponse,
  request as send,
} from 'node:http';
import { type AddressInfo, connect, isIP, type Socket } from 'node:net';
import { type Duplex, pipeline } from 'node:stream';
import { type Channel, ChannelClosed, engineInputBytes } from '@conduit/protocol/network/channel';
import { localhostDown, localhostUp } from '@conduit/protocol/network/channel-messages';
import {
  isLoopbackHost,
  isPrivateHost,
  localhostRequestHeaders,
} from '@conduit/protocol/network/localhost-page';
import type { DesktopLocalhostOffer } from '@conduit/workspace/contracts/desktop-network';
import { type AuthInfo, app, session, type WebContents, type WebPreferences } from 'electron';
import { type RawData, type WebSocket, WebSocketServer } from 'ws';
import { resolveRemotePreviewNetwork } from './remote-preview-access';
import { type GuestOpenRoute, isHttpUrl } from './webview-guard';

const PARTITION = 'conduit-localhost:';
const USERNAME = 'conduit';
const REALM = 'conduit';
const PERMITTED = new Set(['fullscreen', 'clipboard-sanitized-write']);
/** What the Engine holds on one channel before it closes it. */
const MAX_OPEN = 32;
/** A page must not use up the channels its window shares with everything else. */
const MAX_PORTS = 32;
const MAX_BUFFER = 64 * 1024 * 1024;
const BODY_CHUNK = 48 * 1024;
const HOP = /^(?:connection|keep-alive|upgrade|te|trailer|transfer-encoding|proxy-.*)$/i;

type Network = {
  lookup(host: string): Promise<readonly string[]>;
  /** Only to the addresses given: a name is never looked up a second time. */
  connect(port: number, addresses: readonly string[]): Socket;
};
const system: Network = {
  lookup: async (host) => (await lookup(host, { all: true })).map((found) => found.address),
  connect: (port, addresses) =>
    connect({
      host: 'checked.invalid',
      port,
      autoSelectFamily: true,
      lookup(_host, options, done) {
        const found = addresses.map((address) => ({ address, family: isIP(address) }));
        if (options.all) done(null, found);
        else done(null, found[0].address, found[0].family);
      },
    }),
};

type Down = ReturnType<typeof localhostDown.parse>;
/** One port of the agent's machine. A handler stays until the Engine is done with its request. */
type Link = { channel: Channel; open: Map<string, (message: Down | null) => void> };
type Grant = {
  open: (port: number) => Promise<Channel>;
  links: Map<number, Promise<Link>>;
  /** Carries nothing. The Engine closes it when access ends. */
  watch?: Channel;
};

async function checked(network: Network, host: string) {
  let addresses: readonly string[] = [host.replace(/^\[|\]$/g, '')];
  const allowed = await resolveRemotePreviewNetwork(`http://${host}`, async (name) => {
    addresses = await network.lookup(name);
    return addresses;
  });
  return allowed ? addresses : null;
}

function endToEnd(headers: IncomingHttpHeaders | Record<string, string>) {
  const kept: OutgoingHttpHeaders = {};
  for (const [name, value] of Object.entries(headers)) if (!HOP.test(name)) kept[name] = value;
  return kept;
}

function refuse(res: ServerResponse, status: number) {
  if (res.headersSent) return void res.destroy();
  res.writeHead(status, { 'content-type': 'text/plain', 'cache-control': 'no-store' });
  res.end();
}

function reject(socket: Duplex, status: number, extra = '') {
  socket.end(
    `HTTP/1.1 ${status} Refused\r\n${extra}Content-Length: 0\r\nConnection: close\r\n\r\n`,
  );
}

const validPath = (path: string) => /^\/(?!\/)[^\\\p{Cc}]*$/u.test(path);

function createProxy(network: Network) {
  const password = randomBytes(24).toString('base64url');
  const authorization = `Basic ${Buffer.from(`${USERNAME}:${password}`).toString('base64')}`;
  const sockets = new Set<Duplex>();
  /** The loopback port each tunnel was opened to. The Host header inside it decides nothing. */
  const tunnels = new WeakMap<Duplex, number>();
  const protocols = new WeakMap<IncomingMessage, string>();
  let grant: Grant | null = null;
  let disposed = false;

  function track(socket: Duplex) {
    sockets.add(socket);
    socket.on('error', () => {});
    socket.once('close', () => sockets.delete(socket));
  }

  /** Ends what was granted. The server keeps its port, so nothing else can take it over. */
  function shut() {
    const ended = grant;
    grant = null;
    ended?.watch?.close();
    for (const link of ended?.links.values() ?? [])
      void link.then(
        ({ channel }) => channel.close(),
        () => {},
      );
    for (const socket of sockets) socket.destroy();
  }

  function wire(current: Grant, port: number, channel: Channel): Link {
    const link: Link = { channel, open: new Map() };
    channel.onClose(() => {
      current.links.delete(port);
      for (const handle of link.open.values()) handle(null);
      link.open.clear();
    });
    channel.onMessage((body) => {
      let message: Down;
      try {
        message = localhostDown.parse(JSON.parse(body));
      } catch {
        return channel.close('invalid');
      }
      link.open.get(message.id)?.(message);
    });
    return link;
  }

  /** Null when this page already uses as many ports as it may. */
  async function linkFor(port: number): Promise<Link | null> {
    const current = grant;
    if (!current) throw new ChannelClosed('no_access');
    let pending = current.links.get(port);
    if (!pending) {
      if (current.links.size >= MAX_PORTS) return null;
      pending = current.open(port).then((channel) => {
        if (grant !== current) {
          channel.close();
          throw new ChannelClosed('no_access');
        }
        return wire(current, port, channel);
      });
      current.links.set(port, pending);
      pending.catch(() => current.links.delete(port));
    }
    return pending;
  }

  async function toAgent(req: IncomingMessage, res: ServerResponse, port: number, path: string) {
    const method = req.method ?? 'GET';
    if (method === 'CONNECT' || method === 'TRACE') return refuse(res, 405);
    if (!validPath(path)) return refuse(res, 400);
    // The page gets a 502.
    const link = await linkFor(port).catch(() => undefined);
    if (!link) return refuse(res, link === null ? 503 : 502);
    if (link.open.size >= MAX_OPEN) return refuse(res, 503);
    const id = randomUUID();
    // Gone while the channel opened: nothing was asked yet.
    if (res.destroyed) return;
    const flat: Record<string, string> = {};
    for (const [name, value] of Object.entries(req.headers))
      if (value !== undefined) flat[name] = Array.isArray(value) ? value.join(', ') : value;
    const head = localhostUp.safeParse({
      t: 'http',
      id,
      method,
      path,
      // This partition is the cookie jar, so its Cookie header is the page's own.
      headers: {
        ...localhostRequestHeaders(flat),
        ...(req.headers.cookie ? { cookie: req.headers.cookie } : {}),
      },
    });
    if (!head.success) return refuse(res, 431);
    const done = () => link.open.delete(id);
    /** Whether the Engine is finished with this request, or was told to be. */
    let ended = false;
    let cancelled = false;
    res.once('close', () => {
      if (ended || !done()) return;
      cancelled = true;
      // The channel is gone, and the request with it.
      void link.channel.send(JSON.stringify({ t: 'http-cancel', id })).catch(() => {});
    });
    link.open.set(id, (message) => {
      if (!message || 'error' in message) ended = true;
      if (!message) return refuse(res, 502);
      if ('t' in message) return;
      if ('error' in message) {
        done();
        return refuse(res, message.error === 'no_access' ? 403 : 502);
      }
      if ('status' in message) {
        // A 407 would read as this proxy asking for its password.
        if (res.headersSent || message.status < 200 || message.status === 407)
          return refuse(res, 502);
        try {
          const { 'set-cookie': _joined, ...rest } = message.headers;
          res.writeHead(message.status, {
            ...endToEnd(rest),
            ...(message.setCookie ? { 'set-cookie': message.setCookie } : {}),
          });
          res.flushHeaders();
        } catch {
          refuse(res, 502);
        }
        return;
      }
      if (!message.more) {
        ended = true;
        done();
      }
      if (res.writableEnded || res.destroyed) return;
      if (!res.headersSent) return refuse(res, 502);
      res.write(Buffer.from(message.body, 'base64'));
      if (res.writableLength > MAX_BUFFER) res.destroy();
      else if (!message.more) res.end();
    });
    try {
      await link.channel.send(JSON.stringify(head.data));
      if (method === 'GET' || method === 'HEAD') return;
      const part = async (bytes: Buffer, more: boolean) => {
        if (cancelled) return;
        const body = bytes.toString('base64');
        await link.channel.send(JSON.stringify({ t: 'http-body', id, body, more }));
      };
      for await (const chunk of req)
        for (let at = 0; at < chunk.length; at += BODY_CHUNK)
          await part(chunk.subarray(at, at + BODY_CHUNK), true);
      await part(Buffer.alloc(0), false);
    } catch {
      // A body cut short is never completed: the Engine's own time limit ends the request.
      refuse(res, 502);
    }
  }

  async function forward(req: IncomingMessage, res: ServerResponse, url: URL) {
    const addresses = await checked(network, url.hostname);
    if (!addresses || !grant) return refuse(res, 403);
    if (res.destroyed) return;
    const upstream = send({
      method: req.method,
      path: url.pathname + url.search,
      headers: { ...endToEnd(req.headers), host: url.host },
      createConnection() {
        const socket = network.connect(Number(url.port || 80), addresses);
        track(socket);
        return socket;
      },
    });
    upstream.on('error', () => refuse(res, 502));
    upstream.on('response', (reply) => {
      if (reply.statusCode === 407) return refuse(res, 502);
      res.writeHead(reply.statusCode ?? 502, endToEnd(reply.headers));
      pipeline(reply, res, () => {});
    });
    res.on('close', () => upstream.destroy());
    req.pipe(upstream);
  }

  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: engineInputBytes.localhost,
    handleProtocols: (_offered, req) => protocols.get(req) || false,
  });

  function relay(link: Link, id: string, client: WebSocket) {
    let queued = 0;
    const post = (message: object) =>
      link.channel.send(JSON.stringify({ ...message, id })).catch(() => client.terminate());
    client.on('error', () => {});
    client.on('message', (data: RawData, binary) => {
      const message = {
        t: 'ws-data',
        id,
        data: (data as Buffer).toString(binary ? 'base64' : 'utf8'),
        binary,
      };
      const bytes = Buffer.byteLength(JSON.stringify(message));
      if (bytes > engineInputBytes.localhost) return client.close(1009);
      queued += bytes;
      if (queued > engineInputBytes.localhost) client.pause();
      void post(message).finally(() => {
        queued -= bytes;
        if (queued <= engineInputBytes.localhost) client.resume();
      });
    });
    client.on('close', (code, reason) => {
      if (!link.open.has(id)) return;
      const sendable = code === 1000 || (code >= 3000 && code <= 4999) ? code : 1000;
      void post({ t: 'ws-close', code: sendable, reason: reason.toString().slice(0, 123) });
    });
  }

  async function upgrade(req: IncomingMessage, socket: Duplex, head: Buffer) {
    const port = tunnels.get(socket);
    const path = req.url ?? '';
    if (port === undefined || req.headers.upgrade?.toLowerCase() !== 'websocket')
      return reject(socket, 400);
    if (!validPath(path)) return reject(socket, 400);
    // The page gets a 502.
    const link = await linkFor(port).catch(() => undefined);
    if (!link) return reject(socket, link === null ? 503 : 502);
    if (link.open.size >= MAX_OPEN) return reject(socket, 503);
    if (socket.destroyed) return;
    const id = randomUUID();
    const open = localhostUp.safeParse({
      t: 'ws-open',
      id,
      path,
      cookie: req.headers.cookie,
      protocols: (req.headers['sec-websocket-protocol'] ?? '')
        .split(',')
        .map((name) => name.trim())
        .filter(Boolean),
    });
    if (!open.success) return reject(socket, 400);
    let client: WebSocket | undefined;
    link.open.set(id, (message) => {
      if (!message) return client ? client.terminate() : void socket.destroy();
      if (!('t' in message)) {
        link.open.delete(id);
        return void socket.destroy();
      }
      switch (message.t) {
        case 'ws-opened':
          if (client || socket.destroyed) return;
          protocols.set(req, message.protocol);
          wss.handleUpgrade(req, socket, head, (accepted) => {
            client = accepted;
            relay(link, id, accepted);
          });
          return;
        case 'ws-data':
          if (!client || client.readyState !== client.OPEN) return;
          client.send(message.binary ? Buffer.from(message.data, 'base64') : message.data);
          if (client.bufferedAmount > MAX_BUFFER) client.terminate();
          return;
        case 'ws-close':
          link.open.delete(id);
          if (!client) return void socket.destroy();
          try {
            client.close(message.code, message.reason);
          } catch {
            // 1006 and its like say how a socket ended and cannot be sent in a frame.
            client.terminate();
          }
      }
    });
    socket.once('close', () => {
      if (client || !link.open.has(id)) return;
      // The channel is gone, and the socket with it.
      void link.channel.send(JSON.stringify({ t: 'ws-close', id, code: 1000 })).catch(() => {});
    });
    await link.channel.send(JSON.stringify(open.data)).catch(() => socket.destroy());
  }

  async function tunnel(req: IncomingMessage, socket: Duplex, head: Buffer) {
    if (req.headers['proxy-authorization'] !== authorization)
      return reject(socket, 407, `Proxy-Authenticate: Basic realm="${REALM}"\r\n`);
    const url = URL.parse(`http://${req.url}`);
    const current = grant;
    if (!current || !url) return reject(socket, 403);
    const port = Number(url.port || 80);
    const established = 'HTTP/1.1 200 Connection Established\r\n\r\n';
    if (isLoopbackHost(url.hostname)) {
      tunnels.set(socket, port);
      socket.write(established);
      if (head.length) socket.unshift(head);
      tunnelled.emit('connection', socket);
      return;
    }
    const addresses = await checked(network, url.hostname);
    if (!addresses || grant !== current || socket.destroyed) return reject(socket, 403);
    const upstream = network.connect(port, addresses);
    track(upstream);
    // A clean end lets what is still buffered reach the page.
    upstream.once('close', (failed) => (failed ? socket.destroy() : socket.end()));
    socket.once('close', () => upstream.destroy());
    upstream.once('connect', () => {
      socket.write(established);
      if (head.length) upstream.write(head);
      socket.pipe(upstream).pipe(socket);
    });
  }

  const tunnelled = createServer((req, res) => {
    const port = tunnels.get(req.socket);
    if (port === undefined) return refuse(res, 400);
    void toAgent(req, res, port, req.url ?? '').catch(() => refuse(res, 502));
  });
  tunnelled.on('upgrade', (req, socket, head) => {
    void upgrade(req, socket, head).catch(() => socket.destroy());
  });
  // Anything that is not plain HTTP, TLS above all: the Engine speaks only that on loopback.
  tunnelled.on('clientError', (_error, socket) => socket.destroy());

  const server = createServer((req, res) => {
    if (req.headers['proxy-authorization'] !== authorization) {
      res.writeHead(407, { 'proxy-authenticate': `Basic realm="${REALM}"` });
      return void res.end();
    }
    if (!grant) return refuse(res, 403);
    const url = URL.parse(req.url ?? '');
    if (url?.protocol !== 'http:') return refuse(res, 400);
    const work = isLoopbackHost(url.hostname)
      ? toAgent(req, res, Number(url.port || 80), url.pathname + url.search)
      : forward(req, res, url);
    void work.catch(() => refuse(res, 502));
  });
  server.on('connection', track);
  server.on('connect', (req, socket, head) => {
    void tunnel(req, socket, head).catch(() => socket.destroy());
  });
  // Sockets come through tunnels. One asked of the proxy itself has no checked destination.
  server.on('upgrade', (_req, socket) => socket.destroy());

  async function refusal(open: Grant['open']): Promise<'no_access' | 'offline' | null> {
    const current: Grant = { open, links: new Map() };
    try {
      // The Engine decides access only once a message arrives. This one names no socket, so it does
      // nothing there, and the channel then stays to say when access ends.
      const watch = await open(1);
      current.watch = watch;
      watch.onClose(() => {
        if (grant === current) shut();
      });
      grant = current;
      await watch.send(JSON.stringify({ t: 'ws-data', id: randomUUID(), data: '', binary: false }));
      if (disposed) shut();
      return grant === current ? null : 'offline';
    } catch (error) {
      current.watch?.close();
      if (grant === current) shut();
      return error instanceof ChannelClosed && error.code === 'no_access' ? 'no_access' : 'offline';
    }
  }

  return {
    password,
    port: () => (server.address() as AddressInfo | null)?.port,
    live: () => grant !== null,
    async listen() {
      if (server.listening) return;
      await new Promise<void>((resolve, fail) => {
        server.once('error', fail);
        server.listen(0, '127.0.0.1', resolve);
      });
    },
    refusal,
    dispose() {
      disposed = true;
      shut();
      server.close();
    },
  };
}

export function createDesktopLocalhost(network: Network = system) {
  type Entry = {
    window: number;
    proxy: ReturnType<typeof createProxy>;
    pending?: Promise<DesktopLocalhostOffer>;
  };
  const entries = new Map<string, Entry>();
  /** Every partition that was ever one of these pages'. */
  const sessions = new WeakSet<Electron.Session>();

  async function start(
    partition: string,
    entry: Entry,
    open: (port: number) => Promise<Channel>,
  ): Promise<DesktopLocalhostOffer> {
    if (entry.proxy.live()) return { partition };
    await entry.proxy.listen();
    const ses = session.fromPartition(partition);
    sessions.add(ses);
    ses.setPermissionRequestHandler((_contents, permission, done) =>
      done(PERMITTED.has(permission)),
    );
    ses.setPermissionCheckHandler((_contents, permission) => PERMITTED.has(permission));
    await ses.setProxy({
      proxyRules: `127.0.0.1:${entry.proxy.port()}`,
      // Chromium otherwise connects to loopback by itself.
      proxyBypassRules: '<-loopback>',
    });
    if (entries.get(partition) !== entry) {
      entry.proxy.dispose();
      return { refused: 'offline' };
    }
    const refused = await entry.proxy.refusal(open);
    return refused ? { refused } : { partition };
  }

  return {
    offer(
      window: number,
      machine: string,
      id: string,
      open: (port: number) => Promise<Channel>,
    ): Promise<DesktopLocalhostOffer> {
      const partition = `${PARTITION}${window}:${machine}:${id}`;
      let entry = entries.get(partition);
      if (!entry) {
        entry = { window, proxy: createProxy(network) };
        entries.set(partition, entry);
      }
      const current = entry;
      current.pending ??= start(partition, current, open).finally(() => {
        current.pending = undefined;
      });
      return current.pending;
    },
    prepareGuest(
      owner: WebContents,
      src: string,
      partition: string,
      preferences: WebPreferences,
    ): boolean {
      if (!partition.startsWith(PARTITION)) return true;
      const entry = entries.get(partition);
      if (!entry || entry.window !== owner.id || !entry.proxy.live() || !isHttpUrl(src))
        return false;
      preferences.partition = partition;
      const ses = session.fromPartition(partition);
      // As for a remote preview: the guest is created right after will-attach-webview.
      const bind = (_event: unknown, guest: WebContents) => {
        if (
          guest.getType() !== 'webview' ||
          guest.hostWebContents !== owner ||
          guest.session !== ses
        )
          return;
        app.removeListener('web-contents-created', bind);
        guest.setWebRTCIPHandlingPolicy('disable_non_proxied_udp');
      };
      app.on('web-contents-created', bind);
      queueMicrotask(() => app.removeListener('web-contents-created', bind));
      return true;
    },
    /**
     * Where a pop-up goes, given where the gate would send it. From one of these pages `localhost`
     * is the agent's machine, so it only ever becomes a tab; this computer's network gets nothing.
     */
    popup(guest: WebContents, url: string, route: GuestOpenRoute): GuestOpenRoute {
      const host = URL.parse(url)?.hostname;
      if (!sessions.has(guest.session) || !host) return route;
      if (isLoopbackHost(host)) return route === 'external' ? 'in-app-background' : route;
      return isPrivateHost(host) ? 'deny' : route;
    },
    login(info: AuthInfo): { username: string; password: string } | null {
      if (!info.isProxy || info.host !== '127.0.0.1') return null;
      for (const { proxy } of entries.values())
        if (proxy.port() === info.port) return { username: USERNAME, password: proxy.password };
      return null;
    },
    close(window: number): void {
      for (const [partition, entry] of entries) {
        if (entry.window !== window) continue;
        entries.delete(partition);
        entry.proxy.dispose();
      }
    },
  };
}
