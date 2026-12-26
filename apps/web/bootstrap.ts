const client = document.querySelector<HTMLMetaElement>('meta[name="conduit-client"]')?.content;
if (!client || new URL(client).origin !== client || client === location.origin)
  throw Error('Missing client origin');
async function start(origin: string) {
  await navigator.serviceWorker.register('/__conduit/preview-worker.js', { scope: '/' });
  const registration = await navigator.serviceWorker.ready;
  function bind(event: MessageEvent) {
    if (event.source !== parent || event.origin !== origin || event.ports.length !== 1) return;
    const url = new URL(event.data.path, location.origin);
    if (url.origin !== location.origin || url.pathname.startsWith('/__conduit/')) return;
    removeEventListener('message', bind);
    // A stopped worker loses its ports. Keep the client end here for the lifetime of this page.
    const send = event.ports[0].postMessage.bind(event.ports[0]);
    let relay: MessagePort | undefined;
    navigator.serviceWorker.addEventListener('message', (request) => {
      if (
        !request.isTrusted ||
        !registration.active ||
        request.source !== registration.active ||
        request.data !== 'preview-port' ||
        request.ports.length !== 1
      )
        return;
      relay?.close();
      const { port1, port2 } = new MessageChannel();
      relay = port1;
      port1.onmessage = ({ data, ports }) => send(data, [...ports]);
      request.ports[0].postMessage('bound', [port2]);
    });
    const frame = document.createElement('iframe');
    // A frame gets no more than the one around it: only a localhost page's lets forms through.
    frame.sandbox.value = 'allow-scripts allow-same-origin allow-forms';
    frame.width = '100%';
    frame.height = String(innerHeight);
    frame.frameBorder = '0';
    addEventListener('resize', () => {
      frame.height = String(innerHeight);
    });
    frame.referrerPolicy = 'no-referrer';
    frame.src = url.href;
    document.body.append(frame);
  }
  addEventListener('message', bind);
  parent.postMessage('preview-ready', origin);
}
void start(client);

export {};
