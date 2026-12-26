import { randomBytes } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { app, BrowserWindow, type Session, session, type WebContents } from 'electron';
import {
  PREVIEW_PARTITION,
  registerPreviewProtocol,
  registerPreviewScheme,
} from '../../../apps/desktop/main/preview-protocol';
import { createDesktopRemotePreviews } from '../../../apps/desktop/main/workbench/remote-preview';

registerPreviewScheme();

type TraceEvent = { step: 'gate' | 'load'; url: string; kind?: string; guest?: number };
type Fixture = {
  trace: TraceEvent[];
  remoteUrl: string;
  localUrl: string;
  remoteId: number;
  localId: number;
  redirectedUrl: string;
  hits(): number;
};
const trace: TraceEvent[] = [];
const previews = createDesktopRemotePreviews();
const { aliases } = previews;
const localToken = randomBytes(16).toString('hex');
const localUrl = 'conduit-preview://' + localToken + '/index.html';
let requests = 0;
const marker = createServer((_request, response) => response.writeHead(204).end());
marker.on('connection', () => {
  requests += 1;
});
marker.on('upgrade', (_request, socket) => socket.destroy());
app.once('will-quit', () => marker.close());

const state = globalThis as typeof globalThis & { remotePreviewGate: Promise<Fixture> };

state.remotePreviewGate = app.whenReady().then(async () => {
  await new Promise<void>((resolve) => marker.listen(0, '127.0.0.1', resolve));
  const bound = marker.address();
  if (!bound || typeof bound === 'string') throw Error('Expected a private fixture port');
  const redirectedUrl = 'http://127.0.0.1:' + bound.port + '/redirected';
  const wsUrl = 'wss://127.0.0.1:' + bound.port + '/socket';

  const owner = new BrowserWindow({
    show: false,
    webPreferences: { webviewTag: true, nodeIntegration: false, contextIsolation: true },
  });
  owner.webContents.on('will-attach-webview', (event, preferences, params) => {
    if (!previews.prepareGuest(owner.webContents, params.src, preferences)) event.preventDefault();
  });
  const dir = app.getPath('userData');
  const host = join(dir, 'preview-host.html');
  const local = join(dir, 'local-preview.html');
  writeFileSync(host, '<!doctype html><html><body></body></html>');
  writeFileSync(local, '<!doctype html><html><body>Local preview origin</body></html>');
  await owner.loadFile(host);
  const lease = aliases.issue(
    { window: owner.webContents.id, machine: 'other-engine', channel: {} },
    'conduit-preview://fedcba9876543210fedcba9876543210/index.html',
  );
  if (!lease) throw Error('Expected the remote fixture alias');
  const origin = lease.url.replace(/\/index\.html$/, '');

  const partition = session.fromPartition(PREVIEW_PARTITION);
  const probe = {
    protocol: {
      handle(scheme: string, load: Parameters<Session['protocol']['handle']>[1]) {
        partition.protocol.handle(scheme, async (request) => {
          const response = await load(request);
          // Inject a redirect after the real handler authorizes and loads this fixture asset.
          if (response.ok && request.url === origin + '/hop') {
            return new Response(null, { status: 302, headers: { location: redirectedUrl } });
          }
          return response;
        });
      },
    },
    resolveHost: partition.resolveHost.bind(partition),
    webRequest: {
      onBeforeRequest(listener: Parameters<Session['webRequest']['onBeforeRequest']>[0]) {
        partition.webRequest.onBeforeRequest((details, callback) => {
          trace.push({
            step: 'gate',
            url: details.url,
            kind: details.resourceType,
            guest: details.webContentsId,
          });
          if (typeof listener !== 'function') throw Error('Expected the preview request listener');
          listener(details, callback);
        });
      },
    },
  } as unknown as Session;
  registerPreviewProtocol(
    probe,
    async ({ token, segments }) => {
      trace.push({ step: 'load', url: 'conduit-preview://' + token + '/' + segments.join('/') });
      return token === localToken
        ? { ok: true, path: local, contentType: 'text/html' }
        : { ok: false, status: 404, reason: 'missing' };
    },
    (guest) => guest !== undefined && aliases.isRemoteGuest(guest),
    () => {},
    {
      aliases,
      async load(_lease, segments) {
        const name = segments.join('/');
        trace.push({ step: 'load', url: origin + '/' + name });
        if (name === 'hop') return new Response(null);
        if (name === 'fixture.css')
          return new Response('body { color: rgb(1, 2, 3) }', {
            headers: { 'content-type': 'text/css' },
          });
        if (name === 'frame.html')
          return new Response('<p>Remote subframe</p>', {
            headers: { 'content-type': 'text/html' },
          });
        if (name === 'payload.txt')
          return new Response('remote payload', { headers: { 'content-type': 'text/plain' } });
        return new Response(
          '<!doctype html><link rel="stylesheet" href="./fixture.css"><iframe src="./frame.html"></iframe>' +
            '<main>Remote preview origin</main><script>' +
            'Promise.allSettled([fetch("./payload.txt"),fetch("./hop"),new Promise((done) => {' +
            'const socket = new WebSocket(' +
            JSON.stringify(wsUrl) +
            ');' +
            'socket.onopen = socket.onerror = () => { socket.close(); done(); };' +
            '})]).then(() => { document.body.dataset.checked = "yes"; });' +
            '</script>',
          { headers: { 'content-type': 'text/html' } },
        );
      },
    },
  );

  async function attach(url: string, remote: boolean): Promise<WebContents> {
    const attached = new Promise<WebContents>((resolve) => {
      owner.webContents.once('did-attach-webview', (_event, guest) => resolve(guest));
    });
    await owner.webContents.executeJavaScript(
      'const guest' +
        (remote ? 'A' : 'B') +
        ' = document.createElement("webview");' +
        '{ const view = guest' +
        (remote ? 'A' : 'B') +
        '; view.partition = ' +
        JSON.stringify(PREVIEW_PARTITION) +
        '; view.src = ' +
        JSON.stringify(url) +
        '; document.body.appendChild(view); }',
    );
    return attached;
  }
  const remote = await attach(lease.url, true);
  if (!aliases.isRemoteGuest(remote.id)) {
    throw Error('Production attachment did not claim the remote guest');
  }
  const localGuest = await attach(localUrl, false);
  return {
    trace,
    remoteUrl: lease.url,
    localUrl,
    remoteId: remote.id,
    localId: localGuest.id,
    redirectedUrl,
    hits: () => requests,
  };
});
