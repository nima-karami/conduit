// Node's own name for its global `WebSocket`, whose type takes the upgrade's headers.
import { type ClientRequest, request, WebSocket } from 'node:http';
import type { Channel } from '@conduit/protocol/network/channel';
import type { localhostDown } from '@conduit/protocol/network/channel-messages';
import type { SessionStream } from './accept';
import { isEnginePort } from './own-ports';

type Reply = ReturnType<typeof localhostDown.parse>;
type Upstream = InstanceType<typeof WebSocket>;
const blockedHeaders = new Set([
  'host',
  'cookie',
  'set-cookie',
  'connection',
  'upgrade',
  'keep-alive',
  'proxy-authorization',
  'proxy-authenticate',
  'authorization',
  'origin',
  'referer',
  'content-length',
  'transfer-encoding',
  'te',
  'trailer',
  'forwarded',
]);
/** `pass` names the one blocked header this direction carries. */
function headersOf(headers: Record<string, string | string[] | undefined>, pass?: 'cookie') {
  const allowed: Record<string, string> = Object.create(null);
  for (const [raw, value] of Object.entries(headers)) {
    const name = raw.toLowerCase();
    if (
      (name === pass || !blockedHeaders.has(name)) &&
      !name.startsWith('x-forwarded-') &&
      !name.startsWith('proxy-') &&
      typeof value === 'string'
    )
      allowed[name] = value;
  }
  return allowed;
}
// Both bounds are those of the message that carries them.
function cookiesOf(lines: string[] | undefined) {
  const fits = lines?.filter((line) => line.length <= 16_384).slice(0, 64);
  return fits?.length ? fits : undefined;
}
const LIMIT = 32;
const MAX_BUFFER = 1024 * 1024;
const TIMEOUT = 30000;

export function createLocalhost(
  channel: Pick<Channel, 'name' | 'send' | 'close'>,
  ownPort: (port: number) => boolean,
  idle = TIMEOUT,
): SessionStream {
  const port = Number(channel.name.split('/')[1]);
  const http = new Map<string, ClientRequest>();
  const sockets = new Map<string, Upstream>();
  const connecting = new Map<Upstream, ReturnType<typeof setTimeout>>();
  let disposed = false;
  let buffered = 0;
  async function send(reply: Reply) {
    if (disposed) return;
    const text = JSON.stringify(reply);
    const bytes = Buffer.byteLength(text);
    if (buffered + bytes > MAX_BUFFER) return channel.close('limit');
    buffered += bytes;
    try {
      await channel.send(text);
    } catch {
      channel.close('machine_offline');
    } finally {
      buffered -= bytes;
    }
  }
  function dispose() {
    disposed = true;
    for (const req of http.values()) req.destroy();
    http.clear();
    for (const timer of connecting.values()) clearTimeout(timer);
    connecting.clear();
    for (const socket of sockets.values()) socket.close();
    sockets.clear();
  }
  return {
    dispose,
    restrict() {
      if (isEnginePort(port) || ownPort(port)) channel.close('no_access');
    },
    async handle(frame) {
      if (disposed || frame.kind !== 'localhost') return;
      const message = frame.body;
      const { id } = message;
      if (
        !Number.isInteger(port) ||
        port < 1 ||
        port > 65535 ||
        isEnginePort(port) ||
        ownPort(port)
      )
        return channel.close('no_access');
      if ('path' in message) {
        // Origin-form requests only. The caller cannot supply a host, even via a scheme-relative URL.
        if (!/^\/(?!\/)/.test(message.path) || /[\\\p{Cc}]/u.test(message.path))
          return channel.close('invalid');
        if (http.has(id) || sockets.has(id)) return channel.close('invalid');
        if (http.size + sockets.size >= LIMIT) return channel.close('limit');
      }
      switch (message.t) {
        case 'http': {
          if (['CONNECT', 'TRACE'].includes(message.method)) return channel.close('invalid');
          const req = request({
            host: '127.0.0.1',
            port,
            method: message.method,
            path: message.path,
            headers: headersOf(message.headers, 'cookie'),
            agent: false,
            timeout: idle,
          });
          http.set(id, req);
          const fail = () => {
            if (http.get(id) === req && http.delete(id))
              void send({ id, error: 'machine_offline' });
          };
          req.on('error', fail);
          req.on('timeout', () => req.destroy(new Error('Loopback timeout')));
          req.on('response', async (res) => {
            // An event stream may be quiet for as long as it likes: the page cancels it.
            const type = res.headers['content-type']?.split(';')[0].trim().toLowerCase();
            if (res.statusCode === 200 && type === 'text/event-stream') req.setTimeout(0);
            try {
              await send({
                id,
                status: res.statusCode ?? 502,
                headers: headersOf(res.headers),
                setCookie: cookiesOf(res.headers['set-cookie']),
              });
              for await (const chunk of res) {
                if (disposed || http.get(id) !== req) break;
                await send({ id, body: Buffer.from(chunk).toString('base64'), more: true });
              }
              if (http.get(id) === req && http.delete(id))
                await send({ id, body: '', more: false });
            } catch {
              fail();
            } finally {
              req.destroy();
            }
          });
          if (['GET', 'HEAD'].includes(message.method)) req.end();
          else req.flushHeaders();
          return;
        }
        case 'http-cancel': {
          const req = http.get(id);
          // Removed first, so its own error or end says nothing about a request nobody holds.
          http.delete(id);
          req?.destroy();
          return;
        }
        case 'http-body': {
          const req = http.get(id);
          if (!req || req.destroyed || req.writableEnded) return;
          const bytes = Buffer.from(message.body, 'base64');
          if (bytes.length > MAX_BUFFER) return channel.close('limit');
          await new Promise<void>((resolve) =>
            req.write(bytes, (error) => {
              if (error) req.destroy(error);
              resolve();
            }),
          );
          if (req.destroyed || http.get(id) !== req) return;
          if (!message.more) req.end();
          return;
        }
        case 'ws-open': {
          let socket: Upstream;
          try {
            const { protocols, cookie } = message;
            socket = new WebSocket(`ws://127.0.0.1:${port}${message.path}`, {
              protocols,
              headers: cookie ? { cookie } : {},
            });
          } catch {
            return send({ t: 'ws-close', id, code: 1006, reason: 'Connection failed' });
          }
          sockets.set(id, socket);
          socket.binaryType = 'arraybuffer';
          const timer = setTimeout(() => {
            finish(1006, 'Connection failed');
            socket.close();
          }, TIMEOUT);
          connecting.set(socket, timer);
          timer.unref();
          let opened = false;
          function finish(code: number, reason: string) {
            clearTimeout(timer);
            connecting.delete(socket);
            if (sockets.get(id) !== socket) return;
            sockets.delete(id);
            void send({
              t: 'ws-close',
              id,
              code: opened && code >= 1000 && code <= 4999 ? code : 1006,
              reason: opened ? reason : 'Connection failed',
            });
          }
          socket.onopen = () => {
            clearTimeout(timer);
            connecting.delete(socket);
            if (sockets.get(id) !== socket) return;
            opened = true;
            void send({ t: 'ws-opened', id, protocol: socket.protocol });
          };
          socket.onmessage = (event) => {
            if (sockets.get(id) !== socket) return;
            const binary = typeof event.data !== 'string';
            void send({
              t: 'ws-data',
              id,
              data: binary ? Buffer.from(event.data).toString('base64') : event.data,
              binary,
            });
          };
          socket.onerror = () => finish(1006, 'Connection failed');
          socket.onclose = (event) => finish(event.code, event.reason);
          return;
        }
        case 'ws-data': {
          const socket = sockets.get(id);
          if (!socket || socket.readyState !== WebSocket.OPEN) return;
          if (socket.bufferedAmount + Buffer.byteLength(message.data) > MAX_BUFFER)
            return channel.close('limit');
          socket.send(message.binary ? Buffer.from(message.data, 'base64') : message.data);
          return;
        }
        case 'ws-close': {
          const socket = sockets.get(id);
          if (!socket) return;
          socket.close(
            message.code === 1000 || message.code >= 3000 ? message.code : 1000,
            message.reason,
          );
        }
      }
    },
  };
}
