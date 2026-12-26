import { afterEach, expect, it, vi } from 'vitest';

const origin = 'https://preview.example.org';
const ports: MessagePort[] = [];
afterEach(() => {
  for (const port of ports.splice(0)) port.close();
  vi.unstubAllGlobals();
});
async function restart() {
  vi.resetModules();
  const events = new Map<string, (event: unknown) => void>();
  const wrong = vi.fn();
  const forwarded = vi.fn();
  const sent = vi.fn();
  const bind = vi.fn((message: string, transfers: MessagePort[]) => {
    expect(message).toBe('preview-port');
    const { port1, port2 } = new MessageChannel();
    ports.push(port1, port2);
    port1.onmessage = ({ data, ports: [reply] }) => {
      forwarded(data.headers);
      sent(data);
      if (!reply) return;
      reply.postMessage({ status: 200, body: 'ok' });
      reply.close();
    };
    transfers[0].postMessage('bound', [port2]);
  });
  vi.stubGlobal('location', new URL(origin));
  vi.stubGlobal('clients', {
    matchAll: async () => [
      { url: `${origin}/index.html`, postMessage: wrong },
      { url: `${origin}/__conduit/bootstrap.html`, postMessage: bind },
    ],
  });
  vi.stubGlobal('addEventListener', (name: string, cb: (event: unknown) => void) =>
    events.set(name, cb),
  );
  await import('./preview-worker');
  const get = (url: string, headers?: HeadersInit) =>
    new Promise<Response>((resolve) =>
      events.get('fetch')?.({ request: new Request(url, { headers }), respondWith: resolve }),
    );
  return { get, bind, wrong, events, forwarded, sent };
}
it('recovers from a fresh worker twice, asking only the bootstrap, once per worker', async () => {
  for (let i = 0; i < 2; i++) {
    const s = await restart();
    expect((await s.get(`${origin}/index.html`)).status).toBe(200);
    expect((await s.get(`${origin}/image.png`)).status).toBe(200);
    expect(s.bind).toHaveBeenCalledTimes(1);
    expect(s.wrong).not.toHaveBeenCalled();
  }
});
it('blocks other origins and ignores unsolicited and replacement ports', async () => {
  const s = await restart();
  expect((await s.get('https://other.example.org/')).type).toBe('error');
  expect(s.bind).not.toHaveBeenCalled();
  const postMessage = vi.fn();
  const waitUntil = vi.fn();
  const socket = {
    origin,
    data: { t: 'socket-ready' },
    source: { url: `${origin}/app` },
    ports: [],
    waitUntil,
  };
  const message = s.events.get('message');
  message?.({ ...socket, origin: 'https://other.example.org' });
  message?.({ ...socket, source: { url: 'https://other.example.org/app' } });
  expect(waitUntil).not.toHaveBeenCalled();
  message?.(socket);
  expect(waitUntil).toHaveBeenCalledOnce();
  await waitUntil.mock.calls[0][0];
  const offer = () =>
    s.events.get('message')?.({
      origin,
      data: 'bind',
      source: { url: `${origin}/__conduit/bootstrap.html` },
      ports: [{ postMessage }, { postMessage }],
    });
  offer();
  expect(postMessage).not.toHaveBeenCalled();
  await s.get(`${origin}/index.html`);
  offer();
  expect(postMessage).not.toHaveBeenCalled();
});

it('drops cookies and authorization before sending preview requests to the port', async () => {
  const worker = await restart();
  await worker.get(`${origin}/app`, {
    Cookie: 'test=value',
    Authorization: 'test',
    Accept: 'text/plain',
  });
  expect(worker.forwarded).toHaveBeenCalledWith({ accept: 'text/plain' });
});

it('forwards a cookie port, and passes on that a request was given up', async () => {
  const s = await restart();
  const replies: unknown[] = [];
  const abort = new AbortController();
  s.bind.mockImplementation((_message: string, transfers: MessagePort[]) => {
    const { port1, port2 } = new MessageChannel();
    ports.push(port1, port2);
    port1.onmessage = ({ data, ports: [reply] }) => {
      if (data.t === 'cookies') return void replies.push(data);
      replies.push({ navigation: data.navigation });
      reply.onmessage = (e) => void replies.push(e.data);
      ports.push(reply);
      if (data.path === '/events') {
        reply.postMessage({ status: 200, headers: {}, stream: true });
        reply.postMessage({ chunk: new TextEncoder().encode('data: one') });
      }
    };
    transfers[0].postMessage('bound', [port2]);
  });
  const { port1, port2 } = new MessageChannel();
  ports.push(port1, port2);
  s.events.get('message')?.({
    origin,
    data: { t: 'cookies', path: '/' },
    source: { url: `${origin}/index.html` },
    ports: [port2],
    waitUntil: () => {},
  });
  await vi.waitFor(() => expect(replies).toContainEqual({ t: 'cookies', path: '/' }));
  const response = await s.get(`${origin}/events`);
  const reader = response.body?.getReader();
  expect(new TextDecoder().decode((await reader?.read())?.value)).toBe('data: one');
  await reader?.cancel();
  await vi.waitFor(() => expect(replies).toContainEqual({ t: 'cancel' }));
  expect(replies).toContainEqual({ navigation: false });
  replies.length = 0;
  void new Promise((resolve) =>
    s.events.get('fetch')?.({
      request: new Request(`${origin}/slow`, { signal: abort.signal }),
      respondWith: resolve,
    }),
  );
  await vi.waitFor(() => expect(replies).toContainEqual({ navigation: false }));
  abort.abort();
  await vi.waitFor(() => expect(replies).toContainEqual({ t: 'cancel' }));
});

it.each([
  [64, false],
  [65, true],
])('holds %i MiB of a stream nobody reads, or gives it up', async (count, given) => {
  const s = await restart();
  const up: unknown[] = [];
  const sent = Promise.withResolvers<void>();
  s.bind.mockImplementation((_message: string, transfers: MessagePort[]) => {
    const { port1, port2 } = new MessageChannel();
    ports.push(port1, port2);
    port1.onmessage = ({ ports: [reply] }) => {
      ports.push(reply);
      reply.onmessage = (e) => void up.push(e.data);
      reply.postMessage({ status: 200, headers: {}, stream: true });
      const chunk = new Uint8Array(1024 * 1024);
      for (let i = 0; i < count; i++) reply.postMessage({ chunk });
      reply.postMessage({ end: true });
      sent.resolve();
    };
    transfers[0].postMessage('bound', [port2]);
  });
  const response = await s.get(`${origin}/events`);
  await sent.promise;
  await new Promise((resolve) => setTimeout(resolve, 500));
  if (given) {
    expect(up).toContainEqual({ t: 'cancel' });
    await expect(response.arrayBuffer()).rejects.toThrow();
  } else {
    expect(up).toEqual([]);
    expect((await response.arrayBuffer()).byteLength).toBe(count * 1024 * 1024);
  }
});

it('carries the body of a form that navigates, also where the request shows no body stream', async () => {
  const worker = await restart();
  const form = new Request(`${origin}/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: 'name=sam',
  });
  // Chromium hands a service worker no `body` for some requests that have one.
  Object.defineProperty(form, 'body', { value: undefined });
  Object.defineProperty(form, 'mode', { value: 'navigate' });
  await new Promise<Response>((resolve) =>
    worker.events.get('fetch')?.({ request: form, respondWith: resolve }),
  );
  expect(worker.sent).toHaveBeenCalledWith(
    expect.objectContaining({ method: 'POST', navigation: true }),
  );
  expect(await worker.sent.mock.calls[0][0].body.text()).toBe('name=sam');
});

it('passes a title to its client as a string and nothing beside it', async () => {
  const worker = await restart();
  const told = vi.fn();
  worker.bind.mockImplementation((_, transfers) => {
    const { port1, port2 } = new MessageChannel();
    ports.push(port1, port2);
    port1.onmessage = ({ data }) => told(data);
    transfers[0].postMessage('bound', [port2]);
  });
  worker.events.get('message')?.({
    origin,
    data: { t: 'title', title: 7, path: '/x' },
    source: { url: `${origin}/app` },
    ports: [],
    waitUntil: () => {},
  });
  await vi.waitFor(() => expect(told).toHaveBeenCalledExactlyOnceWith({ t: 'title', title: '7' }));
});
