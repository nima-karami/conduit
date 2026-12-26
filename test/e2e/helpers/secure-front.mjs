/**
 * The deployed shape of the web client (apps/cloud/deploy/conduit.nginx.conf) on loopback: the
 * client over HTTPS, and previews on a wildcard host that serves only the bootstrap and its worker.
 * Browser previews work nowhere else. The certificate is made for the run and trusted by its key
 * alone, in the test window and in Node processes.
 */
import { execFileSync } from 'node:child_process';
import { createHash, X509Certificate } from 'node:crypto';
import { once } from 'node:events';
import { readFileSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { createServer } from 'node:https';
import { join } from 'node:path';
import { getCACertificates, setDefaultCACertificates } from 'node:tls';
import {
  clientPolicy,
  previewBootstrapPolicy,
} from '../../../packages/protocol/network/content-security-policy.mjs';

/** Chromium takes every `.localhost` name for this computer, and the mapping below picks the port. */
const SUFFIX = 'preview.localhost';
const PREVIEW_FILES = new Set(['bootstrap.html', 'bootstrap.js', 'preview-worker.js']);

export async function secureFront(dir, web) {
  const cert = join(dir, 'front.crt');
  const key = join(dir, 'front.key');
  execFileSync(
    'openssl',
    [
      ...['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes'],
      ...['-days', '1', '-subj', '/CN=localhost'],
      ...['-addext', `subjectAltName=IP:127.0.0.1,DNS:localhost,DNS:*.${SUFFIX}`],
      ...['-keyout', key, '-out', cert],
    ],
    { stdio: 'ignore' },
  );
  const pem = readFileSync(cert, 'utf8');
  const spki = new X509Certificate(pem).publicKey.export({ type: 'spki', format: 'der' });
  // Engines started after this read the variable; this process already runs, so it is told.
  process.env.NODE_EXTRA_CA_CERTS = cert;
  setDefaultCACertificates([...getCACertificates('default'), pem]);

  let origin;
  let backend;
  const sockets = new Set();
  const forward = (req) =>
    request({
      host: '127.0.0.1',
      port: backend,
      method: req.method,
      path: req.url,
      headers: req.headers,
    });
  function preview(req, res) {
    const name = /^\/__conduit\/([\w.-]+)$/.exec(req.url)?.[1];
    if (!PREVIEW_FILES.has(name)) return res.writeHead(404).end();
    res.writeHead(200, {
      'content-type': name.endsWith('.html') ? 'text/html' : 'application/javascript',
      'content-security-policy': previewBootstrapPolicy(origin),
      'service-worker-allowed': '/',
      'referrer-policy': 'no-referrer',
      'cache-control': 'no-store',
    });
    res.end(readFileSync(join(web, '__conduit', name)));
  }
  const server = createServer({ key: readFileSync(key), cert: pem }, (req, res) => {
    if (req.headers.host.split(':')[0].endsWith(`.${SUFFIX}`)) return preview(req, res);
    const upstream = forward(req);
    upstream.on('error', () => res.destroy());
    upstream.on('response', (reply) => {
      res.writeHead(reply.statusCode, reply.headers);
      reply.pipe(res);
    });
    req.pipe(upstream);
  });
  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
  });
  server.on('upgrade', (req, socket, head) => {
    const upstream = forward(req);
    socket.on('error', () => upstream.destroy());
    upstream.on('error', () => socket.destroy());
    upstream.on('response', () => socket.destroy());
    upstream.on('upgrade', (reply, peer, initial) => {
      const lines = [];
      for (let i = 0; i < reply.rawHeaders.length; i += 2)
        lines.push(`${reply.rawHeaders[i]}: ${reply.rawHeaders[i + 1]}`);
      socket.write(`HTTP/1.1 101 Switching Protocols\r\n${lines.join('\r\n')}\r\n\r\n`);
      if (initial.length) socket.write(initial);
      if (head.length) peer.write(head);
      peer.on('error', () => socket.destroy());
      socket.on('close', () => peer.destroy());
      peer.on('close', () => socket.destroy());
      socket.pipe(peer).pipe(socket);
    });
    upstream.end();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address();

  return {
    origin: `https://localhost:${port}`,
    /** Chromium switches for a window that is to trust the front and find its preview hosts. */
    switches: [
      `--ignore-certificate-errors-spki-list=${createHash('sha256').update(spki).digest('base64')}`,
      `--host-resolver-rules=MAP *.${SUFFIX} 127.0.0.1:${port}`,
    ],
    previews: (url) => url.protocol === 'https:' && url.hostname.endsWith(`.${SUFFIX}`),
    /** The policies the deployment's image build writes into the built client. */
    deploy(backendPort) {
      backend = backendPort;
      origin = this.origin;
      const rewrite = (name, from, to) => {
        const path = join(web, name);
        const html = readFileSync(path, 'utf8');
        if (!html.includes(from)) throw Error(`Unexpected ${name}`);
        writeFileSync(path, html.replace(from, to));
      };
      rewrite(
        'index.html',
        clientPolicy(),
        clientPolicy(origin, SUFFIX).replace("; frame-ancestors 'none'", ''),
      );
      rewrite(
        '__conduit/bootstrap.html',
        'name="conduit-client" content=""',
        `name="conduit-client" content="${origin}"`,
      );
    },
    close() {
      for (const socket of sockets) socket.destroy();
      server.close();
    },
  };
}
