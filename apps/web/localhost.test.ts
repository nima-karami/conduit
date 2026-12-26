import { type Channel, createChannels } from '@conduit/protocol/network/channel';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { createLocalhostPort } from './localhost';
import type { LocalhostCookies } from './localhost-cookies';
import { injectSocket } from './preview-html';

const origin = 'https://first.preview.example';
const jars: LocalhostCookies = new Map();
function setup() {
  const received = vi.fn();
  const server = createChannels({
    first: false,
    post: (f) => client.receive(f),
    accept(ch: Channel) {
      ch.onMessage((body) => {
        received(JSON.parse(body), ch);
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
  const open = vi.fn(async (port: number) => client.open('localhost', `one/${port}`));
  const channel = client.open('localhost', 'one/5173');
  const warning = vi.fn();
  const port = createLocalhostPort(channel, origin, open, warning, { owner: 'mine/one', jars });
  const socket = (url: string) => {
    const { port1, port2 } = new MessageChannel();
    const reply = vi.fn();
    port1.onmessage = (e) => reply(e.data);
    port.postMessage(
      { t: 'socket', url, protocols: ['vite-hmr'], id: 'untrusted', session: 'two' },
      [port2],
    );
    return { socket: port1, reply };
  };
  return {
    open,
    received,
    socket,
    port,
    warning,
    close() {
      channel.close();
      port.close();
    },
  };
}
it('a Vite page receives reload over the relay and preserves the selected protocol, binary messages and close reason', async () => {
  const s = setup();
  const { socket, reply } = s.socket('wss://first.preview.example/hmr?x=1');
  await vi.waitFor(() => expect(s.received).toHaveBeenCalledTimes(1));
  const [{ id }, ch] = s.received.mock.calls[0];
  expect(s.open).toHaveBeenCalledWith(5173);
  expect(id).not.toBe('untrusted');
  expect(s.received.mock.calls[0][0]).toEqual({
    t: 'ws-open',
    path: '/hmr?x=1',
    protocols: ['vite-hmr'],
    id,
  });
  for (const message of [
    { t: 'ws-opened', protocol: 'vite-hmr' },
    { t: 'ws-data', binary: false, data: '{"type":"full-reload"}' },
    { t: 'ws-data', binary: true, data: 'AP8=' },
  ])
    await ch.send(JSON.stringify({ ...message, id }));
  await vi.waitFor(() => expect(reply).toHaveBeenCalledTimes(3));
  expect(reply.mock.calls.map(([m]) => m)).toEqual([
    { t: 'ws-opened', protocol: 'vite-hmr' },
    { t: 'ws-data', binary: false, data: '{"type":"full-reload"}' },
    { t: 'ws-data', binary: true, data: 'AP8=' },
  ]);
  socket.postMessage({ t: 'ws-close', code: 4000, reason: 'done', id: 'forged' });
  await vi.waitFor(() => expect(s.received).toHaveBeenCalledTimes(2));
  expect(s.received.mock.calls[1][0]).toEqual({ t: 'ws-close', code: 4000, reason: 'done', id });
  socket.close();
  s.close();
});
it.each([
  'wss://other.preview.example/',
  'ws://192.168.1.1/',
  'ws://engine/',
  'ws://host@localhost:80/',
  'ws://localhost:9000//other',
])('refuses a socket outside the preview at %s', async (url) => {
  const s = setup();
  const { socket, reply } = s.socket(url);
  await vi.waitFor(() => expect(reply).toHaveBeenCalledWith({ t: 'ws-close', code: 1006 }));
  expect(s.open).not.toHaveBeenCalled();
  socket.close();
  s.close();
});
it('fails closed when the engine denies a reserved port', async () => {
  const s = setup();
  s.open.mockRejectedValueOnce(Error());
  const { socket, reply } = s.socket('ws://localhost:9999/');
  await vi.waitFor(() => expect(reply).toHaveBeenCalledWith({ t: 'ws-close', code: 1006 }));
  expect(s.open).toHaveBeenCalledWith(9999);
  socket.close();
  s.close();
});
it('injects the external socket script first, keeping the doctype and strict CSP', () => {
  const html = '<!doctype html><html><body>Vite</body></html>';
  expect(injectSocket(html)).toBe(
    '<!doctype html><script src="/__conduit/socket.js"></script><html><body>Vite</body></html>',
  );
});
it('rejects a seventeenth socket and oversized and malformed binary messages', async () => {
  const s = setup();
  const sockets = Array.from({ length: 17 }, () => s.socket('ws://localhost:5173/'));
  try {
    await vi.waitFor(() => expect(s.received).toHaveBeenCalledTimes(16));
    expect(s.open).toHaveBeenCalledTimes(16);
    await vi.waitFor(() =>
      expect(sockets[16].reply).toHaveBeenCalledWith({ t: 'ws-close', code: 1006 }),
    );
    for (const [i, data] of ['A'.repeat(1024 * 1024 + 1), 'bad!'].entries()) {
      const [{ id }, ch] = s.received.mock.calls[i];
      await ch.send(JSON.stringify({ t: 'ws-opened', protocol: 'vite-hmr', id }));
      sockets[i].socket.postMessage({ t: 'ws-data', binary: true, data });
      await vi.waitFor(() =>
        expect(sockets[i].reply).toHaveBeenLastCalledWith({ t: 'ws-close', code: 1006 }),
      );
    }
    expect(s.received).toHaveBeenCalledTimes(16);
  } finally {
    for (const { socket } of sockets) socket.close();
    s.close();
  }
});
it('retains restrictive dev-server CSP even with mixed-case header names', async () => {
  const s = setup();
  const { port1, port2 } = new MessageChannel();
  const response = new Promise<MessageEvent>((resolve) => {
    port1.onmessage = resolve;
  });
  s.port.postMessage({ method: 'GET', path: '/' }, [port2]);
  try {
    await vi.waitFor(() => expect(s.received).toHaveBeenCalledOnce());
    const [{ id }, ch] = s.received.mock.calls[0];
    await ch.send(
      JSON.stringify({
        id,
        status: 200,
        headers: { 'Content-Type': 'text/html', 'Content-Security-Policy': "script-src 'none'" },
      }),
    );
    await ch.send(JSON.stringify({ id, body: btoa('<p>Test</p>'), more: false }));
    const { data } = await response;
    expect(data.headers['content-security-policy']).toContain(", script-src 'none'");
    expect(await data.body.text()).toContain('/__conduit/socket.js');
  } finally {
    port1.close();
    s.close();
  }
});
it('forwards dev server request methods, headers and binary bodies without credentials', async () => {
  const s = setup();
  const { port1, port2 } = new MessageChannel();
  try {
    s.port.postMessage(
      {
        method: 'POST',
        path: '/api',
        headers: {
          'content-type': 'application/json',
          cookie: 'private',
          authorization: 'private',
        },
        body: new Blob([Uint8Array.of(0, 255)]),
      },
      [port2],
    );
    await vi.waitFor(() => expect(s.received).toHaveBeenCalledTimes(2));
    const [[request], [chunk]] = s.received.mock.calls;
    expect(request).toMatchObject({ method: 'POST', path: '/api' });
    expect(request.headers).toEqual({ 'content-type': 'application/json' });
    expect(chunk).toEqual({ t: 'http-body', id: request.id, more: false, body: 'AP8=' });
  } finally {
    port1.close();
    s.close();
  }
});
it.each([
  ['/app/', 302],
  ['http://localhost:5173/app/', 302],
  ['http://localhost:9999/app/', 502],
  ['https://other.example.org', 502],
] as const)('confines redirect %s to the original port', async (location, status) => {
  const s = setup();
  const { port1, port2 } = new MessageChannel();
  const response = new Promise<MessageEvent>((resolve) => {
    port1.onmessage = resolve;
  });
  try {
    s.port.postMessage({ method: 'GET', path: '/' }, [port2]);
    await vi.waitFor(() => expect(s.received).toHaveBeenCalledOnce());
    const [{ id }, ch] = s.received.mock.calls[0];
    await ch.send(JSON.stringify({ id, status: 302, headers: { location } }));
    await ch.send(JSON.stringify({ id, body: '', more: false }));
    const { data } = await response;
    expect(data.status).toBe(status);
    if (status === 302) expect(data.headers.location).toBe('/app/');
  } finally {
    port1.close();
    s.close();
  }
});

/** A page of one session and port: what it asks, and the wire to its agent. */
function page(session: string, port = 5173, machine = 'mine') {
  const up: Record<string, unknown>[] = [];
  let lane: Channel | undefined;
  const server = createChannels({
    first: false,
    post: (f) => client.receive(f),
    accept(ch: Channel) {
      lane = ch;
      ch.onMessage((body) => void up.push(JSON.parse(body)));
    },
  });
  const client = createChannels({
    first: true,
    post: (f) => server.receive(f),
    accept: () => {
      throw Error();
    },
  });
  const channel = client.open('localhost', `${session}/${port}`);
  const titled = vi.fn();
  const relay = createLocalhostPort(
    channel,
    origin,
    async (to) => (to === port ? channel : client.open('localhost', `${session}/${to}`)),
    vi.fn(),
    { owner: `${machine}/${session}`, jars, titled },
  );
  onTestFinished(() => {
    channel.close();
    relay.close();
  });
  function ask(data: object = {}) {
    const { port1, port2 } = new MessageChannel();
    const replies: Record<string, unknown>[] = [];
    port1.onmessage = (e) => void replies.push(e.data);
    relay.postMessage({ method: 'GET', path: '/', ...data }, [port2]);
    onTestFinished(() => port1.close());
    return { port: port1, replies };
  }
  const say = (message: object) => lane?.send(JSON.stringify(message));
  const sent = (t: string) => up.filter((message) => message.t === t);
  async function next(count: number) {
    await vi.waitFor(() => expect(sent('http')).toHaveLength(count), { interval: 1 });
    return sent('http')[count - 1] as { id: string; headers: Record<string, string> };
  }
  async function answer(id: string, extra: object = {}) {
    await say({ id, status: 200, headers: { 'content-type': 'text/plain' }, ...extra });
    await say({ id, body: '', more: false });
  }
  /** What the page's own scripts open for `document.cookie`. */
  function cookiePort(path = '/') {
    const { port1, port2 } = new MessageChannel();
    const got: { t: string; cookies: string }[] = [];
    port1.onmessage = (e) => void got.push(e.data);
    relay.postMessage({ t: 'cookies', path }, [port2]);
    onTestFinished(() => port1.close());
    return { port: port1, got };
  }
  return { up, sent, next, ask, answer, say, cookiePort, channel, relay, titled };
}

describe('cookies', () => {
  const setCookie = ['sid=secret; Path=/; HttpOnly', 'theme=dark; Path=/'];

  it('are kept here and sent back, and never taken from the page', async () => {
    const s = page('one');
    s.ask({ headers: { cookie: 'forged=1' } });
    const first = await s.next(1);
    expect(first.headers).toEqual({});
    await s.answer(first.id, { setCookie });
    s.ask({ path: '/next', headers: { cookie: 'forged=1' } });
    expect((await s.next(2)).headers).toEqual({ cookie: 'sid=secret; theme=dark' });
  });

  it('stay with their session and port, across a remount of the page', async () => {
    const s = page('kept');
    s.ask();
    await s.answer((await s.next(1)).id, { setCookie });
    for (const [session, port, cookie] of [
      ['kept', 5173, 'sid=secret; theme=dark'],
      ['kept', 5174, undefined],
      ['other', 5173, undefined],
    ] as const) {
      const again = page(session, port);
      again.ask();
      expect((await again.next(1)).headers.cookie).toBe(cookie);
    }
  });

  it('of one machine never reach another that names its session and port alike', async () => {
    const mine = page('same');
    mine.ask();
    await mine.answer((await mine.next(1)).id, { setCookie });
    const theirs = page('same', 5173, 'theirs');
    const open = theirs.cookiePort();
    await vi.waitFor(() => expect(open.got).toEqual([{ t: 'cookies', cookies: '' }]));
    theirs.ask();
    expect((await theirs.next(1)).headers).toEqual({});
  });

  it('of the port a socket goes to open it, and the page adds none', async () => {
    const s = page('one', 5173, 'sockets');
    s.ask();
    await s.answer((await s.next(1)).id, { setCookie });
    const socket = async (url: string) => {
      const { port1, port2 } = new MessageChannel();
      onTestFinished(() => port1.close());
      const count = s.sent('ws-open').length;
      s.relay.postMessage({ t: 'socket', url, protocols: [], cookie: 'forged=1' }, [port2]);
      await vi.waitFor(() => expect(s.sent('ws-open')).toHaveLength(count + 1));
      return s.sent('ws-open')[count];
    };
    expect((await socket('wss://first.preview.example/hmr')).cookie).toBe('sid=secret; theme=dark');
    expect(await socket('ws://localhost:3000/cable')).not.toHaveProperty('cookie');
  });

  it('reach the page without HttpOnly ones, at load, later and after its own writes', async () => {
    const s = page('script');
    const open = s.cookiePort();
    await vi.waitFor(() => expect(open.got).toEqual([{ t: 'cookies', cookies: '' }]));
    s.ask({ path: '/page' });
    const { id } = await s.next(1);
    await s.say({ id, status: 200, headers: { 'content-type': 'text/html' }, setCookie });
    await vi.waitFor(() => expect(open.got.at(-1)?.cookies).toBe('theme=dark'));
    const load = s.ask({ path: '/reload' });
    const second = await s.next(2);
    await s.say({ id: second.id, status: 200, headers: { 'content-type': 'text/html' } });
    await s.say({ id: second.id, body: btoa('<p>'), more: false });
    await vi.waitFor(() => expect(load.replies).toHaveLength(1));
    expect(await (load.replies[0].body as Blob).text()).toContain('data-cookies="theme%3Ddark"');
    open.port.postMessage({ t: 'set', path: '/', value: 'sid=stolen' });
    open.port.postMessage({ t: 'set', path: '/', value: 'lang=en; Path=/' });
    await vi.waitFor(() => expect(open.got.at(-1)?.cookies).toBe('theme=dark; lang=en'));
    s.ask();
    expect((await s.next(3)).headers.cookie).toBe('sid=secret; theme=dark; lang=en');
  });
});

describe('a request the page gives up', () => {
  it('is cancelled on the channel, forty event streams in a row', async () => {
    const s = page('streams');
    for (let i = 1; i <= 40; i++) {
      const asked = s.ask({ path: '/events' });
      const { id } = await s.next(i);
      await s.say({ id, status: 200, headers: { 'content-type': 'text/event-stream' } });
      await s.say({ id, body: btoa('data: one'), more: true });
      await vi.waitFor(() => expect(asked.replies).toHaveLength(2), { interval: 1 });
      expect(asked.replies[0]).toMatchObject({ status: 200, stream: true });
      expect(asked.replies[1]).toEqual({ chunk: new TextEncoder().encode('data: one') });
      asked.port.postMessage({ t: 'cancel' });
      await vi.waitFor(() => expect(s.sent('http-cancel')).toHaveLength(i), { interval: 1 });
      expect(s.sent('http-cancel')[i - 1]).toEqual({ t: 'http-cancel', id });
    }
  });

  it('ends the stream when the answer ends, and cancels nothing then', async () => {
    const s = page('ends');
    const asked = s.ask({ path: '/events' });
    const { id } = await s.next(1);
    await s.say({ id, status: 200, headers: { 'content-type': 'text/event-stream' } });
    await s.say({ id, body: '', more: false });
    await vi.waitFor(() => expect(asked.replies.at(-1)).toEqual({ end: true }));
    asked.port.postMessage({ t: 'cancel' });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(s.sent('http-cancel')).toEqual([]);
  });

  it('sends nothing for that request after the cancel', async () => {
    const s = page('upload');
    const asked = s.ask({ method: 'POST', body: new Blob(['x'.repeat(3_000_000)]) });
    await s.next(1);
    asked.port.postMessage({ t: 'cancel' });
    await vi.waitFor(() => expect(s.sent('http-cancel')).toHaveLength(1));
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(s.up.at(-1)).toMatchObject({ t: 'http-cancel' });
  });

  it('is cancelled when its answer is refused here', async () => {
    const s = page('refused');
    s.ask();
    const { id } = await s.next(1);
    await s.say({ id, status: 101, headers: {} });
    await vi.waitFor(() => expect(s.sent('http-cancel')).toHaveLength(1));
  });
});

// Node has none, and a socket hears its end after the test that made it is over.
globalThis.CloseEvent ??= class extends Event {} as unknown as typeof CloseEvent;

/** One load of a page, with the real relay script in it; `leave` is the browser's `pagehide`. */
async function load(relay: MessagePort) {
  const leaving: (() => void)[] = [];
  vi.resetModules();
  vi.stubGlobal('location', new URL(origin));
  vi.stubGlobal('navigator', {
    serviceWorker: {
      controller: {
        postMessage: (data: unknown, ports: MessagePort[]) => relay.postMessage(data, ports),
      },
    },
  });
  vi.stubGlobal('addEventListener', (name: string, run: () => void) => {
    if (name === 'pagehide') leaving.push(run);
  });
  await import('./socket');
  return {
    leave() {
      for (const run of leaving) run();
    },
  };
}

it('gets back the sockets of every page that was left, over forty reloads', async () => {
  const s = setup();
  const Native = globalThis.WebSocket;
  const answerOpened = async (from: number) => {
    for (const [message, lane] of s.received.mock.calls.slice(from))
      await lane.send(JSON.stringify({ t: 'ws-opened', protocol: '', id: message.id }));
  };
  const opened = () => s.received.mock.calls.filter(([message]) => message.t === 'ws-open').length;
  try {
    for (let reload = 0; reload < 40; reload++) {
      vi.stubGlobal('WebSocket', Native);
      const page = await load(s.port);
      const before = s.received.mock.calls.length;
      const sockets = [new WebSocket('/a'), new WebSocket('/b')];
      await vi.waitFor(() => expect(opened()).toBe((reload + 1) * 2), { interval: 1 });
      await answerOpened(before);
      await vi.waitFor(() => expect(sockets.map((socket) => socket.readyState)).toEqual([1, 1]), {
        interval: 1,
      });
      if (reload < 39) page.leave();
    }
    // The last page holds two of the sixteen: fourteen more open, and no fifteenth.
    const more = Array.from({ length: 15 }, () => s.socket(`${origin.replace('https', 'wss')}/`));
    await vi.waitFor(() =>
      expect(more[14].reply).toHaveBeenCalledWith({ t: 'ws-close', code: 1006 }),
    );
    expect(opened()).toBe(94);
    for (const { socket } of more) socket.close();
  } finally {
    vi.unstubAllGlobals();
    s.close();
  }
});

it('closes the socket of a page that went away without a word', async () => {
  const s = setup();
  const { socket } = s.socket('ws://localhost:5173/');
  await vi.waitFor(() => expect(s.received).toHaveBeenCalledOnce());
  const [{ id }, lane] = s.received.mock.calls[0];
  const closed = vi.fn();
  lane.onClose(closed);
  await lane.send(JSON.stringify({ t: 'ws-opened', protocol: '', id }));
  socket.close();
  await vi.waitFor(() => expect(closed).toHaveBeenCalled());
  s.close();
});

it('passes a page’s title on as plain text of a limited length', async () => {
  const s = page('titled');
  s.relay.postMessage({ t: 'title', title: `\u202eevil\n${'x'.repeat(500)}` });
  s.relay.postMessage({ t: 'title', title: { html: '<b>' } });
  s.relay.postMessage({ t: 'title', title: '' });
  await vi.waitFor(() => expect(s.titled.mock.calls).toEqual([[`evil ${'x'.repeat(195)}`], ['']]));
});
