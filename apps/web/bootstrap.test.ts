import { afterEach, expect, it, vi } from 'vitest';

afterEach(() => vi.unstubAllGlobals());
it('only takes a port from the parent client and keeps the page inside a sandbox', async () => {
  const origin = 'https://client.example.org';
  const parent = { postMessage: vi.fn() };
  const active = { postMessage: vi.fn() };
  const frame = { sandbox: { value: '' }, src: '' };
  const append = vi.fn();
  const listen = vi.fn();
  const workerListen = vi.fn();
  vi.stubGlobal('innerHeight', 600);
  vi.stubGlobal('parent', parent);
  vi.stubGlobal('location', new URL('https://preview.example.org'));
  vi.stubGlobal('navigator', {
    serviceWorker: {
      register: vi.fn(),
      ready: Promise.resolve({ active }),
      addEventListener: workerListen,
    },
  });
  vi.stubGlobal('document', {
    querySelector: () => ({ content: origin }),
    createElement: () => frame,
    body: { append },
  });
  vi.stubGlobal('addEventListener', listen);
  vi.stubGlobal('removeEventListener', vi.fn());
  await import('./bootstrap');
  await vi.waitFor(() => expect(parent.postMessage).toHaveBeenCalledWith('preview-ready', origin));
  const bind = listen.mock.calls[0][1];
  const { port1, port2 } = new MessageChannel();
  try {
    const event = { source: parent, origin, ports: [port1], data: { path: '/app' } };
    bind({ ...event, source: {} });
    bind({ ...event, origin: 'https://other.example.org' });
    expect(append).not.toHaveBeenCalled();
    expect(active.postMessage).not.toHaveBeenCalled();
    bind(event);
    const handle = workerListen.mock.calls[0][1];
    const postMessage = vi.fn();
    const request = {
      source: active,
      isTrusted: true,
      data: 'preview-port',
      ports: [{ postMessage }],
    };
    handle({ ...request, source: {} });
    handle({ ...request, isTrusted: false });
    handle({ ...request, ports: [] });
    handle({ ...request, data: 'other' });
    expect(postMessage).not.toHaveBeenCalled();
    handle(request);
    expect(postMessage).toHaveBeenCalledExactlyOnceWith('bound', [expect.any(MessagePort)]);
    postMessage.mock.calls[0][1][0].close();
    expect(append).toHaveBeenCalledWith(frame);
    expect(frame.sandbox.value).toBe('allow-scripts allow-same-origin allow-forms');
    expect(frame.src).toBe('https://preview.example.org/app');
  } finally {
    port1.close();
    port2.close();
  }
});
