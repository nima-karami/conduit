import { expect, it, vi } from 'vitest';

it('relays the requested socket URL and negotiated subprotocol over the worker port', async () => {
  const postMessage = vi.fn();
  vi.stubGlobal('navigator', { serviceWorker: { controller: { postMessage } } });
  vi.stubGlobal('location', new URL('https://a.preview.example/'));
  vi.stubGlobal('WebSocket', WebSocket);
  try {
    await import('./socket');
    const socket = new WebSocket('/hmr', 'vite-hmr');
    const [request, ports] = postMessage.mock.calls.at(-1) ?? [];
    expect(request).toEqual({
      t: 'socket',
      url: 'wss://a.preview.example/hmr',
      protocols: ['vite-hmr'],
    });
    ports[0].postMessage({ t: 'ws-opened', protocol: 'vite-hmr' });
    await vi.waitFor(() => expect(socket.protocol).toBe('vite-hmr'));
    socket.close();
    ports[0].close();
  } finally {
    vi.unstubAllGlobals();
  }
});

it("serves document.cookie from the relay's jar, not the browser's", async () => {
  vi.resetModules();
  const postMessage = vi.fn();
  class Document {}
  vi.stubGlobal('navigator', { serviceWorker: { controller: { postMessage } } });
  vi.stubGlobal('location', new URL('https://a.preview.example/app/page'));
  vi.stubGlobal('Document', Document);
  vi.stubGlobal('document', { currentScript: { dataset: { cookies: 'theme%3Ddark' } } });
  vi.stubGlobal('cookieStore', {});
  vi.stubGlobal('WebSocket', WebSocket);
  try {
    await import('./socket');
    const cookie = () => Object.getOwnPropertyDescriptor(Document.prototype, 'cookie');
    const read = () => cookie()?.get?.();
    const [request, ports] = postMessage.mock.calls.find(([m]) => m.t === 'cookies') ?? [];
    expect(request).toEqual({ t: 'cookies', path: '/app/page' });
    expect(read()).toBe('theme=dark');
    const got: unknown[] = [];
    ports[0].onmessage = (e: MessageEvent) => got.push(e.data);
    cookie()?.set?.('lang=en');
    // The default path is the page's directory, and longer paths are read first.
    expect(read()).toBe('lang=en; theme=dark');
    await vi.waitFor(() =>
      expect(got).toEqual([{ t: 'set', value: 'lang=en', path: '/app/page' }]),
    );
    ports[0].postMessage({ t: 'cookies', cookies: 'csrf=1' });
    await vi.waitFor(() => expect(read()).toBe('csrf=1'));
    expect(Reflect.get(globalThis, 'cookieStore')).toBeUndefined();
    ports[0].close();
  } finally {
    vi.unstubAllGlobals();
  }
});

it('gives back its sockets and cookie listener as the page is left, and tells one that returns', async () => {
  vi.resetModules();
  const page = new EventTarget();
  const postMessage = vi.fn();
  class Document {}
  vi.stubGlobal('navigator', { serviceWorker: { controller: { postMessage } } });
  vi.stubGlobal('location', new URL('https://a.preview.example/app'));
  vi.stubGlobal('Document', Document);
  vi.stubGlobal('document', { currentScript: { dataset: {} } });
  vi.stubGlobal('WebSocket', WebSocket);
  vi.stubGlobal(
    'CloseEvent',
    class extends Event {
      code: number;
      constructor(type: string, init: { code: number }) {
        super(type);
        this.code = init.code;
      }
    },
  );
  vi.stubGlobal('addEventListener', page.addEventListener.bind(page));
  const heard: unknown[] = [];
  const listen = (t: string) => {
    const [, ports] = postMessage.mock.calls.filter(([m]) => m.t === t).at(-1) ?? [];
    ports[0].onmessage = ({ data }: MessageEvent) => heard.push([t, data.t]);
    return ports[0] as MessagePort;
  };
  const returns = (persisted: boolean) =>
    page.dispatchEvent(Object.assign(new Event('pageshow'), { persisted }));
  try {
    await import('./socket');
    const socket = new WebSocket('/hmr');
    const ports = [listen('cookies'), listen('socket')];
    const closed = vi.fn();
    socket.onclose = closed;
    page.dispatchEvent(new Event('pagehide'));
    await vi.waitFor(() =>
      expect(heard).toEqual(
        expect.arrayContaining([
          ['cookies', 'gone'],
          ['socket', 'gone'],
        ]),
      ),
    );
    expect(closed).not.toHaveBeenCalled();
    returns(true);
    expect(closed).toHaveBeenCalledWith(expect.objectContaining({ code: 1006 }));
    expect(postMessage.mock.calls.filter(([m]) => m.t === 'cookies')).toHaveLength(2);
    for (const port of [...ports, listen('cookies')]) port.close();
  } finally {
    vi.unstubAllGlobals();
  }
});

it.each([
  [
    'the page',
    '/__conduit/bootstrap.html',
    [
      ['title', ''],
      ['title', 'Notes'],
    ],
  ],
  ['a frame inside the page', '/app', []],
] as const)('reports the title of %s only', async (_, above, expected) => {
  vi.resetModules();
  const postMessage = vi.fn();
  const head = {};
  const document = { currentScript: { dataset: {} }, title: '', head };
  let changed = () => {};
  vi.stubGlobal('navigator', { serviceWorker: { controller: { postMessage } } });
  vi.stubGlobal('location', new URL('https://a.preview.example/app'));
  vi.stubGlobal('parent', { location: { pathname: above } });
  vi.stubGlobal('document', document);
  vi.stubGlobal('WebSocket', WebSocket);
  vi.stubGlobal(
    'MutationObserver',
    class {
      constructor(run: () => void) {
        changed = run;
      }
      observe() {}
    },
  );
  try {
    await import('./socket');
    document.title = 'Notes';
    changed();
    changed();
    expect(
      postMessage.mock.calls.filter(([m]) => m.t === 'title').map(([m]) => [m.t, m.title]),
    ).toEqual(expected);
  } finally {
    vi.unstubAllGlobals();
  }
});
