import { createCookieJar } from '@conduit/protocol/network/cookie-jar';
import { isServedHost } from '@conduit/protocol/network/localhost-page';

const native = globalThis.WebSocket;
function relay(message: unknown, ports: MessagePort[]) {
  const controller = navigator.serviceWorker?.controller;
  if (controller) controller.postMessage(message, ports);
  else if (typeof document === 'undefined')
    globalThis.postMessage({ conduitSocket: message }, ports);
  else ports[0]?.postMessage({ t: 'ws-close', code: 1006 });
}
if (typeof Worker !== 'undefined') {
  globalThis.Worker = new Proxy(Worker, {
    construct(target, args) {
      const child = new target(args[0], args[1]);
      child.addEventListener('message', (event) => {
        if (!event.data?.conduitSocket || event.ports.length !== 1) return;
        event.stopImmediatePropagation();
        relay(event.data.conduitSocket, [event.ports[0]]);
      });
      return child;
    },
  });
}
function encode(bytes: Uint8Array) {
  let text = '';
  for (let i = 0; i < bytes.length; i += 8192)
    text += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(text);
}
/** The sockets this page still has a place for at the client, which holds only so many. */
const open = new Set<RelaySocket>();
let lost: (() => void)[] = [];
// A dedicated worker's sockets have neither event; the port's own `close` covers them.
globalThis.addEventListener?.('pagehide', () => {
  lost = [...open].map((socket) => socket.leave());
  open.clear();
});
globalThis.addEventListener?.('pageshow', () => {
  for (const tell of lost.splice(0)) tell();
});
class RelaySocket extends EventTarget implements WebSocket {
  readonly CONNECTING = 0;
  readonly OPEN = 1;
  readonly CLOSING = 2;
  readonly CLOSED = 3;
  readonly extensions = '';
  readonly url: string;
  binaryType: BinaryType = 'blob';
  #protocol = '';
  #state: WebSocket['readyState'] = 0;
  #buffered = 0;
  #port: MessagePort;
  #chain = Promise.resolve();
  get readyState() {
    return this.#state;
  }
  get bufferedAmount() {
    return this.#buffered;
  }
  get protocol() {
    return this.#protocol;
  }
  onopen: WebSocket['onopen'] = null;
  onmessage: WebSocket['onmessage'] = null;
  onerror: WebSocket['onerror'] = null;
  onclose: WebSocket['onclose'] = null;
  constructor(url: URL, protocols: string[]) {
    super();
    if (
      url.hash ||
      url.username ||
      url.password ||
      new Set(protocols).size !== protocols.length ||
      protocols.some((p) => !/^[-!#$%&'*+.^_`|~a-zA-Z0-9]+$/.test(p))
    )
      throw new DOMException('Invalid socket address or protocol', 'SyntaxError');
    this.url = url.href;
    const { port1, port2 } = new MessageChannel();
    this.#port = port1;
    this.addEventListener('open', (e) => this.onopen?.(e));
    this.addEventListener('error', (e) => this.onerror?.(e));
    this.addEventListener('message', (e) => {
      if (e instanceof MessageEvent) this.onmessage?.(e);
    });
    this.addEventListener('close', (e) => {
      if (e instanceof CloseEvent) this.onclose?.(e);
    });
    port1.onmessage = ({ data: m }) => {
      switch (m.t) {
        case 'ack':
          this.#buffered = Math.max(0, this.#buffered - m.bytes);
          break;
        case 'ws-opened':
          if (this.#state !== 0) return;
          this.#state = 1;
          this.#protocol = m.protocol;
          this.dispatchEvent(new Event('open'));
          break;
        case 'ws-data': {
          if (this.#state !== 1) return;
          const bytes = m.binary ? Uint8Array.from(atob(m.data), (c) => c.charCodeAt(0)) : null;
          const data = bytes
            ? this.binaryType === 'arraybuffer'
              ? bytes.buffer
              : new Blob([bytes])
            : m.data;
          this.dispatchEvent(new MessageEvent('message', { data, origin: url.origin }));
          break;
        }
        case 'ws-close':
          open.delete(this);
          port1.close();
          this.#end(m.code, m.reason);
      }
    };
    open.add(this);
    relay({ t: 'socket', url: this.url, protocols }, [port2]);
  }
  #end(code: number, reason = '') {
    this.#state = 3;
    if (code === 1006) this.dispatchEvent(new Event('error'));
    this.dispatchEvent(new CloseEvent('close', { code, reason, wasClean: code !== 1006 }));
  }
  /** The page is being left. Returns how to tell it, should the browser bring it back. */
  leave() {
    this.#port.postMessage({ t: 'gone' });
    this.#port.close();
    this.#state = 3;
    return () => this.#end(1006);
  }
  send(input: string | ArrayBufferLike | Blob | ArrayBufferView) {
    if (this.#state === 0) throw new DOMException('Socket is connecting', 'InvalidStateError');
    if (this.#state !== 1) return;
    const value = ArrayBuffer.isView(input)
      ? new Uint8Array(input.buffer, input.byteOffset, input.byteLength).slice()
      : typeof input === 'string' || input instanceof Blob
        ? input
        : new Uint8Array(input).slice();
    this.#buffered +=
      typeof value === 'string'
        ? new TextEncoder().encode(value).length
        : value instanceof Blob
          ? value.size
          : value.length;
    this.#chain = this.#chain.then(async () => {
      const data =
        typeof value === 'string'
          ? value
          : encode(value instanceof Blob ? new Uint8Array(await value.arrayBuffer()) : value);
      this.#port.postMessage({ t: 'ws-data', binary: typeof value !== 'string', data });
    });
  }
  close(code = 1000, reason = '') {
    if (code !== 1000 && (!Number.isInteger(code) || code < 3000 || code > 4999))
      throw new DOMException('Invalid close code', 'InvalidAccessError');
    if (new TextEncoder().encode(reason).length > 123)
      throw new DOMException('Close reason too long', 'SyntaxError');
    if (this.#state >= 2) return;
    this.#state = 2;
    void this.#chain.then(() => this.#port.postMessage({ t: 'ws-close', code, reason }));
  }
}
globalThis.WebSocket = new Proxy(native, {
  get(target, key) {
    if (key === Symbol.hasInstance)
      return (value: unknown) => value instanceof RelaySocket || value instanceof native;
    return Reflect.get(target, key);
  },
  construct(target, [address, protocols]) {
    const url = new URL(address, location.href);
    if (url.protocol === 'https:') url.protocol = 'wss:';
    if (url.protocol === 'http:') url.protocol = 'ws:';
    if (
      !['ws:', 'wss:'].includes(url.protocol) ||
      (url.host !== location.host && !isServedHost(url.hostname))
    )
      return new target(address, protocols);
    return new RelaySocket(
      url,
      typeof protocols === 'string' ? [protocols] : Array.from(protocols ?? []),
    );
  },
});
/**
 * The client holds this page's only cookie jar, so `document.cookie` reads a copy of it. The
 * browser's own jar for this origin is never sent to the agent, and is not used.
 */
function relayCookies() {
  function copy(cookies: string) {
    const jar = createCookieJar(Date.now);
    for (const pair of cookies.split('; ')) jar.store([`${pair}; Path=/`], '/', { script: true });
    return jar;
  }
  const script = document.currentScript as HTMLScriptElement | null;
  let jar = copy(decodeURIComponent(script?.dataset.cookies ?? ''));
  let port: MessagePort;
  function watch() {
    const { port1, port2 } = new MessageChannel();
    port = port1;
    port1.onmessage = ({ data }) => {
      if (data.t === 'cookies') jar = copy(data.cookies);
    };
    relay({ t: 'cookies', path: location.pathname }, [port2]);
  }
  globalThis.addEventListener?.('pagehide', () => {
    port.postMessage({ t: 'gone' });
    port.close();
  });
  globalThis.addEventListener?.('pageshow', (event) => {
    if ((event as PageTransitionEvent).persisted) watch();
  });
  Object.defineProperty(Document.prototype, 'cookie', {
    get: () => jar.visible(location.pathname),
    set(value: string) {
      const line = String(value);
      jar.store([line], location.pathname, { script: true });
      port.postMessage({ t: 'set', value: line, path: location.pathname });
    },
  });
  // The other way to the browser's jar.
  Object.defineProperty(globalThis, 'cookieStore', { value: undefined });
  watch();
}
/** The browser lets the client read nothing of a page, so the page says what it is called. */
function reportTitle() {
  let told: string | undefined;
  const tell = (title: string) => {
    if (title !== told) relay({ t: 'title', title }, []);
    told = title;
  };
  const read = () => tell(document.title.slice(0, 200));
  // Sent before the page has a title, so the last page's doesn't stay.
  tell('');
  new MutationObserver(read).observe(document.head ?? document.documentElement, {
    subtree: true,
    childList: true,
    characterData: true,
  });
  globalThis.addEventListener?.('pagehide', () => tell(''));
  globalThis.addEventListener?.('pageshow', read);
}
if (typeof document !== 'undefined') {
  // Only the frame a tab shows names it, not one the page embeds.
  if (globalThis.parent?.location?.pathname === '/__conduit/bootstrap.html') reportTitle();
  if (typeof Document !== 'undefined') relayCookies();
  relay({ t: 'socket-ready' }, []);
}
