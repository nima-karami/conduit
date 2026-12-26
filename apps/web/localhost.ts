import type { Channel } from '@conduit/protocol/network/channel';
import { localhostDown, localhostUp } from '@conduit/protocol/network/channel-messages';
import { createCookieJar } from '@conduit/protocol/network/cookie-jar';
import { isServedHost, safePath } from '@conduit/protocol/network/localhost-page';
import type { LocalhostCookies } from './localhost-cookies';
import { createPreviewPort } from './preview';

const MAX_BYTES = 1024 * 1024;
const MAX_SOCKETS = 16;
const MAX_WATCHERS = 64;
const MAX_TITLE = 200;
function target(value: unknown, origin: string, port: number) {
  if (typeof value !== 'string' || value.length > 32768 || !URL.canParse(value)) return;
  const url = new URL(value);
  if (
    !['ws:', 'wss:'].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.hash ||
    !safePath(url.pathname)
  )
    return;
  if (url.host === new URL(origin).host) return { port, path: url.pathname + url.search };
  if (!isServedHost(url.hostname)) return;
  const destination = Number(url.port || (url.protocol === 'wss:' ? 443 : 80));
  if (destination > 0) return { port: destination, path: url.pathname + url.search };
}
export function createLocalhostPort(
  channel: Channel,
  origin: string,
  open: (port: number) => Promise<Channel>,
  warning: () => void,
  /** `owner` is the session as this client names it: with the machine it dialed, which no peer chooses. */
  {
    owner,
    jars,
    titled,
  }: { owner: string; jars: LocalhostCookies; titled?: (title: string) => void },
) {
  const [session, port] = channel.name.split('/');
  if (channel.kind !== 'localhost' || !session || !Number(port))
    throw Error('Expected a localhost channel');
  const active = new Set<() => void>();
  // A session id alone is chosen by its machine, so two machines can use the same one.
  function jarFor(of: number) {
    const key = JSON.stringify([owner, of]);
    let jar = jars.get(key);
    if (!jar) {
      jar = createCookieJar(Date.now);
      jars.set(key, jar);
    }
    return jar;
  }
  const jar = jarFor(Number(port));
  /** The documents that are told when `document.cookie` changes. */
  const watchers = new Map<MessagePort, string>();
  const tell = () => {
    for (const [reply, path] of watchers)
      reply.postMessage({ t: 'cookies', cookies: jar.visible(path) });
  };
  function cookies(path: unknown, reply: MessagePort) {
    if (closed || typeof path !== 'string' || !path.startsWith('/')) return reply.close();
    watchers.set(reply, path);
    // A page that is gone says nothing, so the oldest makes room.
    for (const [oldest] of watchers) {
      if (watchers.size <= MAX_WATCHERS) break;
      oldest.close();
      watchers.delete(oldest);
    }
    const drop = () => {
      watchers.delete(reply);
      reply.close();
    };
    reply.addEventListener('close', drop);
    reply.onmessage = ({ data }) => {
      if (data?.t === 'gone') return drop();
      if (data?.t !== 'set' || typeof data.value !== 'string') return;
      if (typeof data.path !== 'string' || !data.path.startsWith('/')) return;
      watchers.set(reply, data.path);
      jar.store([data.value], data.path, { script: true });
      tell();
    };
    reply.postMessage({ t: 'cookies', cookies: jar.visible(path) });
  }
  let closed = false;
  let warned = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  channel.onClose(() => {
    closed = true;
    clearTimeout(timer);
    for (const finish of active) finish();
    for (const reply of watchers.keys()) reply.close();
    watchers.clear();
  });
  function socket(data: unknown, reply: MessagePort) {
    const id = crypto.randomUUID();
    let ch: Channel | undefined;
    let done = false;
    let opened = false;
    let queued = 0;
    const deadline = setTimeout(() => finish(), 30000);
    function finish(code = 1006, reason?: string) {
      if (done) return;
      done = true;
      clearTimeout(deadline);
      active.delete(finish);
      reply.postMessage({ t: 'ws-close', code, ...(reason ? { reason } : {}) });
      reply.close();
      ch?.close();
    }
    if (
      closed ||
      active.size >= MAX_SOCKETS ||
      !data ||
      typeof data !== 'object' ||
      !('url' in data) ||
      !('protocols' in data)
    )
      return finish();
    const dest = target(data.url, origin, Number(port));
    if (!dest) return finish();
    // Ports of one host are one site to a browser, so this is not a cross-site request.
    const cookie = jarFor(dest.port).header(dest.path, {
      crossSite: false,
      method: 'GET',
      navigation: false,
    });
    const request = localhostUp.safeParse({
      t: 'ws-open',
      id,
      path: dest.path,
      protocols: data.protocols,
      ...(cookie ? { cookie } : {}),
    });
    if (!request.success) return finish();
    active.add(finish);
    // A page says so as it is left. Where the browser has `close`, a page that crashed is heard too.
    const early: unknown[] = [];
    let take: (data: unknown) => void = (data) => void early.push(data);
    reply.onmessage = ({ data }) => (data?.t === 'gone' ? finish() : take(data));
    reply.addEventListener('close', () => finish());
    void open(dest.port)
      .then(async (link) => {
        if (done) return link.close();
        ch = link;
        if (ch.kind !== 'localhost' || ch.name !== `${session}/${dest.port}`) return finish();
        ch.onClose(() => finish());
        ch.onMessage((body) => {
          if (done || body.length > MAX_BYTES + 2048) return finish();
          const result = localhostDown.safeParse(JSON.parse(body));
          if (!result.success || result.data.id !== id || !('t' in result.data)) return finish();
          const { id: _id, ...msg } = result.data;
          if (msg.t === 'ws-close') return finish(opened ? msg.code : 1006, msg.reason);
          if (msg.t === 'ws-opened') {
            if (opened) return finish();
            opened = true;
            clearTimeout(deadline);
          } else if (!opened || new TextEncoder().encode(msg.data).length > MAX_BYTES)
            return finish();
          reply.postMessage(msg);
        });
        take = (raw) => {
          const data = raw as { t?: string } | null;
          if (done || !ch || !data || !['ws-close', 'ws-data'].includes(data.t ?? ''))
            return finish();
          const message = localhostUp.safeParse({ ...data, id });
          if (!message.success) return finish();
          const msg = message.data;
          let bytes = 0;
          if (msg.t === 'ws-data') {
            if (!opened || msg.data.length > MAX_BYTES) return finish();
            if (msg.binary) {
              try {
                atob(msg.data);
              } catch {
                return finish();
              }
            }
            bytes = new TextEncoder().encode(msg.data).length;
            queued += bytes;
            if (queued > MAX_BYTES) return finish();
          } else if (msg.t === 'ws-close') {
            if (
              (msg.code !== 1000 && msg.code < 3000) ||
              new TextEncoder().encode(msg.reason ?? '').length > 123
            )
              return finish();
          } else return finish();
          void ch
            .send(JSON.stringify(msg))
            .then(() => {
              queued -= bytes;
              if (bytes && !done)
                reply.postMessage({
                  t: 'ack',
                  bytes: msg.t === 'ws-data' && msg.binary ? atob(msg.data).length : bytes,
                });
            })
            .catch(() => finish());
        };
        for (const data of early.splice(0)) take(data);
        if (!done) await link.send(JSON.stringify(request.data));
      })
      .catch(() => finish());
  }
  return createPreviewPort(channel, {
    socket,
    cookies,
    // The page chooses these words and nothing more: no control or direction marks, and not many.
    title(value) {
      if (typeof value !== 'string') return;
      titled?.(
        value
          .replace(/[\p{Cc}\p{Bidi_Control}]+/gu, ' ')
          .trim()
          .slice(0, MAX_TITLE),
      );
    },
    // Only the page's own requests reach the worker, so none of them is cross-site.
    cookie: (path, method, navigation) =>
      jar.header(path, { crossSite: false, method, navigation }),
    store(setCookie, path) {
      jar.store(setCookie, path);
      tell();
    },
    visible: (path) => jar.visible(path),
    loading() {
      clearTimeout(timer);
      if (!warned)
        timer = setTimeout(() => {
          warned = true;
          warning();
        }, 4000);
    },
    ready() {
      clearTimeout(timer);
    },
  });
}
