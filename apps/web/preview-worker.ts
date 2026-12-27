/// <reference lib="webworker" />
declare const SOCKET_SOURCE: string;
/** What a request may send, and what a stream may hold unread: preview.ts bounds an answer alike. */
const MAX_BYTES = 64 * 1024 * 1024;
const worker = globalThis as unknown as ServiceWorkerGlobalScope;
let binding: Promise<MessagePort | undefined> | undefined;
async function recover() {
  const windows = await worker.clients.matchAll({ type: 'window', includeUncontrolled: true });
  const owner = windows.find(
    (client) => client.url === `${worker.location.origin}/__conduit/bootstrap.html`,
  );
  if (!owner) return;
  return new Promise<MessagePort | undefined>((resolve) => {
    const { port1, port2 } = new MessageChannel();
    const timeout = setTimeout(() => {
      port1.close();
      resolve(undefined);
    }, 5000);
    port1.onmessage = ({ data, ports }) => {
      clearTimeout(timeout);
      port1.close();
      resolve(data === 'bound' && ports.length === 1 ? ports[0] : undefined);
    };
    owner.postMessage('preview-port', [port2]);
  });
}
async function clientPort() {
  // No port is an answer too: the next request asks again.
  binding ??= recover().catch(() => undefined);
  const current = binding;
  const port = await current;
  if (!port && current === binding) binding = undefined;
  return port;
}
worker.addEventListener('message', (event) => {
  if (
    event.origin !== worker.location.origin ||
    !event.source ||
    !('url' in event.source) ||
    new URL(event.source.url).origin !== worker.location.origin
  )
    return;
  if ((event.data?.t === 'socket' || event.data?.t === 'cookies') && event.ports.length === 1)
    event.waitUntil(clientPort().then((port) => port?.postMessage(event.data, [event.ports[0]])));
  if (event.data?.t === 'title') {
    const title = String(event.data.title);
    event.waitUntil(clientPort().then((port) => port?.postMessage({ t: 'title', title })));
  }
  if (event.data?.t === 'socket-ready')
    event.waitUntil(clientPort().then((port) => port?.postMessage({ t: 'socket-ready' })));
});
worker.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (url.origin !== worker.location.origin) {
    event.respondWith(Response.error());
    return;
  }
  if (url.pathname === '/__conduit/socket.js') {
    event.respondWith(
      new Response(SOCKET_SOURCE, {
        headers: { 'content-type': 'application/javascript', 'cache-control': 'no-store' },
      }),
    );
    return;
  }
  if (url.pathname.startsWith('/__conduit/')) return;
  event.respondWith(
    clientPort().then(async (client) => {
      if (!client) return new Response(null, { status: 403 });
      const request = event.request;
      // Not asked of `request.body`: Chromium leaves it out for requests that have one.
      const body = ['GET', 'HEAD'].includes(request.method) ? undefined : await request.blob();
      if (body && body.size > MAX_BYTES) return new Response(null, { status: 413 });
      const headers: Record<string, string> = {};
      request.headers.forEach((value, name) => {
        if (!/^(cookie|authorization|origin|referer|proxy-authorization)$/i.test(name))
          headers[name] = value;
      });
      return new Promise<Response>((resolve) => {
        const { port1, port2 } = new MessageChannel();
        let stream: ReadableStreamDefaultController<Uint8Array> | undefined;
        const giveUp = () => {
          clearTimeout(timer);
          // Messages already on their way would feed a stream that is over.
          port1.onmessage = null;
          port1.postMessage({ t: 'cancel' });
          port1.close();
        };
        const timer = setTimeout(() => {
          giveUp();
          resolve(new Response(null, { status: 504 }));
        }, 31000);
        // Chromium reports a page that gave up only through the stream's `cancel`.
        const aborted = () => {
          giveUp();
          stream?.error();
          resolve(Response.error());
        };
        request.signal.addEventListener('abort', aborted, { once: true });
        port1.onmessage = ({ data }) => {
          clearTimeout(timer);
          if (stream) {
            if (data.chunk) {
              stream.enqueue(data.chunk);
              if ((stream.desiredSize ?? 0) >= 0) return;
              giveUp();
              return stream.error(new Error('The page does not read its stream'));
            }
            port1.close();
            return stream.close();
          }
          if (data.stream) {
            const body = new ReadableStream<Uint8Array>(
              {
                start(controller) {
                  stream = controller;
                },
                cancel: giveUp,
              },
              // So `desiredSize` counts bytes rather than chunks.
              new ByteLengthQueuingStrategy({ highWaterMark: MAX_BYTES }),
            );
            return resolve(new Response(body, { status: data.status, headers: data.headers }));
          }
          port1.close();
          const body =
            data.development && event.request.destination === 'worker' && data.body
              ? new Blob([SOCKET_SOURCE, ';\n', data.body])
              : data.body;
          resolve(new Response(body, { status: data.status, headers: data.headers }));
        };
        client.postMessage(
          {
            method: request.method,
            navigation: request.mode === 'navigate',
            headers,
            body,
            path: url.pathname + url.search,
            range: event.request.headers.get('range') ?? undefined,
          },
          [port2],
        );
      });
    }),
  );
});

export {};
