import type { Channel } from '@conduit/protocol/network/channel';
import { httpDown, localhostUp, previewUp } from '@conduit/protocol/network/channel-messages';
import { previewPagePolicy } from '@conduit/protocol/network/content-security-policy';
import {
  localhostRedirect,
  localhostRequestHeaders,
  safePath,
} from '@conduit/protocol/network/localhost-page';
import { injectSocket } from './preview-html';

export function previewOrigin(suffix: string, clientOrigin: string) {
  if (!/^[a-z0-9.-]+(?::[0-9]+)?$/i.test(suffix))
    throw Error('Browser previews are not configured');
  const client = new URL(clientOrigin);
  const host = new URL(`${client.protocol}//${crypto.randomUUID()}.${suffix}`);
  if (
    host.origin === client.origin ||
    (host.protocol !== 'https:' && !host.hostname.endsWith('.localhost'))
  )
    throw Error('Unsafe preview origin');
  return host.origin;
}

type RequestState = {
  reply: MessagePort;
  path: string;
  timer: ReturnType<typeof setTimeout>;
  status?: number;
  headers?: Record<string, string>;
  chunks: Uint8Array<ArrayBuffer>[];
  bytes: number;
  /** The reply was handed on before the body ended, which follows in pieces. */
  stream?: boolean;
};
const MAX_BYTES = 64 * 1024 * 1024;
const MAX_REQUESTS = 64;
const allowed = new Set([
  'content-type',
  'content-range',
  'accept-ranges',
  'content-language',
  'last-modified',
]);
type Development = {
  socket(data: unknown, reply: MessagePort): void;
  loading(): void;
  ready(): void;
  cookie(path: string, method: string, navigation: boolean): string;
  store(setCookie: string[], path: string): void;
  cookies(path: unknown, port: MessagePort): void;
  title(value: unknown): void;
  visible(path: string): string;
};
async function sendBody(channel: Channel, id: string, body: Blob, wanted: () => boolean) {
  const chunk = 48 * 1024;
  for (let at = 0; at < body.size || at === 0; at += chunk) {
    const bytes = new Uint8Array(await body.slice(at, at + chunk).arrayBuffer());
    if (!wanted()) return;
    const value = btoa(String.fromCharCode(...bytes));
    await channel.send(
      JSON.stringify({ t: 'http-body', id, body: value, more: at + chunk < body.size }),
    );
  }
}
export function createPreviewPort(channel: Channel, dev?: Development) {
  if (channel.kind !== (dev ? 'localhost' : 'preview')) throw Error('Expected a preview channel');
  const { port1, port2 } = new MessageChannel();
  const pending = new Map<string, RequestState>();
  /** An answer can end before its request body does, so only a cancel stops the upload. */
  const cancelled = new Set<string>();
  let buffered = 0;
  function finish(id: string, status: number) {
    const state = pending.get(id);
    if (!state) return;
    pending.delete(id);
    clearTimeout(state.timer);
    buffered -= state.bytes;
    if (state.stream) {
      state.reply.postMessage({ end: true });
      state.reply.close();
      return;
    }
    const headers: Record<string, string> = {
      'cache-control': 'no-store',
      'cross-origin-resource-policy': 'same-origin',
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'no-referrer',
      'content-security-policy': previewPagePolicy(!!dev),
    };
    const policies = copyHeaders(state, status, headers);
    if (status >= 300 && status < 400 && !headers.location) status = 502;
    const body =
      ![204, 205].includes(status) && (status < 300 || status >= 400) && state.status === status
        ? new Blob(state.chunks)
        : null;
    addPolicies(headers, policies);
    function respond(body: Blob | null) {
      state?.reply.postMessage({ status, headers, body, development: !!dev });
      state?.reply.close();
    }
    if (dev && body && /^text\/html(?:;|$)/i.test(headers['content-type'])) {
      void body.text().then((html) => {
        dev.loading();
        respond(new Blob([injectSocket(html, dev.visible(state.path))]));
      });
    } else respond(body);
  }
  /** Copies what a page may see, and returns the policies it brought with it. */
  function copyHeaders(state: RequestState, status: number, into: Record<string, string>) {
    const policies: string[] = [];
    for (const [name, value] of Object.entries(state.headers ?? {})) {
      const key = name.toLowerCase();
      if (key === 'content-security-policy' && !/[\r\n]/.test(value)) policies.push(value);
      if (dev && key === 'location' && status >= 300 && status < 400) {
        const port = Number(channel.name.split('/')[1]);
        const target = localhostRedirect(state.path, value, port);
        if (target) into.location = target;
      }
      if (allowed.has(key) && !/[\r\n]/.test(value)) into[key] = value;
    }
    return policies;
  }
  function addPolicies(headers: Record<string, string>, policies: string[]) {
    const csp = policies.join(', ');
    if (dev && csp && !/[\r\n]/.test(csp)) headers['content-security-policy'] += `, ${csp}`;
  }
  /** Gives up a request the Engine still holds, which frees its place there. */
  function abandon(id: string, status: number) {
    if (!pending.has(id)) return;
    cancelled.add(id);
    // The channel is gone, and the request with it.
    if (dev) void channel.send(JSON.stringify({ t: 'http-cancel', id })).catch(() => {});
    finish(id, status);
  }
  /** An event stream has no end to wait for, so its reply goes first and the body follows. */
  function startStream(state: RequestState, status: number) {
    const headers: Record<string, string> = {
      'cache-control': 'no-store',
      'cross-origin-resource-policy': 'same-origin',
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'no-referrer',
      'content-security-policy': previewPagePolicy(true),
    };
    addPolicies(headers, copyHeaders(state, status, headers));
    state.stream = true;
    clearTimeout(state.timer);
    state.reply.postMessage({ status, headers, stream: true, development: true });
  }
  channel.onClose(() => {
    port1.close();
    for (const id of pending.keys()) finish(id, 503);
  });
  channel.onMessage((body) => {
    const message = httpDown.parse(JSON.parse(body));
    const state = pending.get(message.id);
    if (!state) return;
    if ('error' in message) return finish(message.id, message.error === 'no_access' ? 403 : 404);
    if ('status' in message) {
      if (
        state.status ||
        message.status < 200 ||
        (message.status >= 300 &&
          message.status < 400 &&
          (!dev || ![301, 302, 303, 307, 308].includes(message.status)))
      )
        return abandon(message.id, 502);
      state.status = message.status;
      state.headers = message.headers;
      if (!dev) return;
      if (message.setCookie) dev.store(message.setCookie, state.path);
      const type = Object.entries(message.headers).find(
        ([name]) => name.toLowerCase() === 'content-type',
      )?.[1];
      if (message.status === 200 && /^text\/event-stream(?:;|$)/i.test(type ?? ''))
        startStream(state, message.status);
      return;
    }
    if (!state.status) return abandon(message.id, 502);
    const data = Uint8Array.from(atob(message.body), (c) => c.charCodeAt(0));
    if (state.stream) {
      if (data.length) state.reply.postMessage({ chunk: data });
      if (!message.more) finish(message.id, state.status);
      return;
    }
    if (buffered + data.length > MAX_BYTES) return abandon(message.id, 413);
    buffered += data.length;
    state.bytes += data.length;
    state.chunks.push(data);
    if (!message.more) finish(message.id, state.status);
  });
  port1.onmessage = ({ ports, data }) => {
    if (dev && data?.t === 'socket-ready') return dev.ready();
    if (dev && data?.t === 'title') return dev.title(data.title);
    const reply = ports[0];
    if (!reply) return;
    if (dev && data?.t === 'socket') return dev.socket(data, reply);
    if (dev && data?.t === 'cookies') return dev.cookies(data.path, reply);
    const id = crypto.randomUUID();
    const parsed = previewUp.safeParse({ id, path: data?.path, range: data?.range });
    if (
      !parsed.success ||
      (dev
        ? !['GET', 'HEAD', 'POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS'].includes(data.method)
        : data.method !== 'GET') ||
      (data.body != null && (!(data.body instanceof Blob) || data.body.size > MAX_BYTES)) ||
      !safePath(parsed.data.path) ||
      pending.size >= MAX_REQUESTS
    ) {
      reply.postMessage({ status: 403 });
      reply.close();
      return;
    }
    pending.set(id, {
      reply,
      path: parsed.data.path,
      timer: setTimeout(() => abandon(id, 504), 30000),
      chunks: [],
      bytes: 0,
    });
    reply.onmessage = ({ data }) => {
      if (data?.t === 'cancel') abandon(id, 499);
    };
    async function send() {
      if (!dev) return channel.send(JSON.stringify(parsed.data));
      const headers = localhostRequestHeaders(data.headers);
      if (data.range) headers.range = data.range;
      const cookie = dev.cookie(data.path, data.method, data.navigation === true);
      if (cookie) headers.cookie = cookie;
      const payload = localhostUp.parse({
        t: 'http',
        id,
        method: data.method,
        path: data.path,
        headers,
      });
      await channel.send(JSON.stringify(payload));
      if (!['GET', 'HEAD'].includes(data.method))
        await sendBody(channel, id, data.body ?? new Blob(), () => !cancelled.has(id));
    }
    void send()
      .catch(() => abandon(id, 503))
      .finally(() => cancelled.delete(id));
  };
  return port2;
}

export function mountPreview(
  frame: HTMLIFrameElement,
  suffix: string,
  channel: Channel,
  path: string,
  createPort?: (origin: string) => MessagePort,
  warn?: () => void,
) {
  // Only the page itself reads what follows a '#'; it is never sent on.
  if (!safePath(path.split('#')[0])) throw Error('Invalid preview path');
  const origin = previewOrigin(suffix, location.origin);
  const port = createPort ? createPort(origin) : createPreviewPort(channel);
  let disposed = false;
  const timeout = setTimeout(() => {
    dispose();
    warn?.();
  }, 15000);
  const listener = (event: MessageEvent) => {
    if (
      event.source !== frame.contentWindow ||
      event.origin !== origin ||
      event.data !== 'preview-ready'
    )
      return;
    clearTimeout(timeout);
    window.removeEventListener('message', listener);
    frame.contentWindow?.postMessage({ path }, origin, [port]);
  };
  window.addEventListener('message', listener);
  // Forms only for a localhost page, which brings its own port.
  frame.sandbox.value = `allow-scripts allow-same-origin${createPort ? ' allow-forms' : ''}`;
  frame.referrerPolicy = 'no-referrer';
  frame.src = `${origin}/__conduit/bootstrap.html`;
  function dispose() {
    if (disposed) return;
    disposed = true;
    clearTimeout(timeout);
    window.removeEventListener('message', listener);
    frame.removeAttribute('src');
    port.close();
    channel.close();
  }
  channel.onClose(() => {
    if (disposed) return;
    dispose();
    warn?.();
  });
  return dispose;
}

export function previewSuffix(policy: string | null) {
  const frames = policy
    ?.split(';')
    .map((value) => value.trim())
    .filter((rule) => rule.startsWith('frame-src '));
  return frames?.length === 1
    ? (/^frame-src https:\/\/\*\.([a-z0-9-]+(?:\.[a-z0-9-]+)+)$/i.exec(frames[0])?.[1] ?? null)
    : null;
}
