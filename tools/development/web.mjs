/**
 * `npm run dev:web`: the web client served from source by Vite, against a private loopback Cloud and
 * two private Engines with demo content, already signed in. The sign-in shortcut and the looser
 * page policy live only in this file's server; the product has neither.
 */
import { execFile as execFileCallback } from 'node:child_process';
import { once } from 'node:events';
import { readFileSync, rmSync, statSync } from 'node:fs';
import { createServer, request as httpRequest } from 'node:http';
import { connect } from 'node:net';
import { extname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import react from '@vitejs/plugin-react';
import { createServer as createViteServer } from 'vite';
import { clientPolicy } from '../../packages/protocol/network/content-security-policy.mjs';
import { seed } from './web-demo.mjs';

const PORT = 6110;
const RELOAD_PORT = 6111;
const origin = `http://localhost:${PORT}`;
const repo = fileURLToPath(new URL('../..', import.meta.url));
// The Engine finds its MCP program two folders above its own, as it does from out/server.
const clientDir = join(repo, '.dev-web', 'client');
const engineDir = join(repo, '.dev-web', 'server');
process.chdir(repo);

// Started from a Conduit terminal, this would otherwise inherit that Conduit's addresses and keys.
for (const key of Object.keys(process.env))
  if (/^(CONDUIT_(?!HC_BINARY)|HC_|XDG_(CONFIG|STATE|DATA)_HOME)/.test(key))
    delete process.env[key];
process.env.CONDUIT_CLOUD_ORIGIN = origin;
process.env.CONDUIT_E2E_INSTANCE_NAMES = join(engineDir, 'instance-names.js');

let cloudPort;
let demo;
let vite;
const { version } = JSON.parse(readFileSync('package.json', 'utf8'));
const types = {
  '.avif': 'image/avif',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.html': 'text/html',
  '.json': 'application/json',
  '.png': 'image/png',
  '.ttf': 'font/ttf',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
};
const toCloud = (request) => ({
  host: '127.0.0.1',
  port: cloudPort,
  method: request.method,
  path: request.url,
  headers: { ...request.headers, 'x-forwarded-for': '127.0.0.1' },
});

/** One of the files the start-up build made: workers, library styles, the preview bootstrap. */
function built(path) {
  const file = resolve(clientDir, `.${path}`);
  if (!file.startsWith(clientDir + sep) || !statSync(file, { throwIfNoEntry: false })?.isFile())
    return null;
  return file;
}

/** The product's page, pointed at the source, allowed to reach the reload socket. */
function page(url) {
  // The reload socket is a second port, and the refresh preamble is an inline script.
  const policy = clientPolicy()
    .replace("connect-src 'self'", `connect-src 'self' ws://localhost:${RELOAD_PORT}`)
    .replace("script-src 'self'", "script-src 'self' 'unsafe-inline'");
  const html = readFileSync('apps/web/index.html', 'utf8')
    .replace(/(Content-Security-Policy" content=")[^"]+/, (_, start) => start + policy)
    // Vite adds Conduit's styles itself, after the libraries' as in the built page.
    .replace('<link rel="stylesheet" href="/client.css">', '')
    .replace('./index.tsx', '/apps/web/index.tsx');
  return vite.transformIndexHtml(url, html);
}

async function serve(request, response) {
  if (request.url.startsWith('/v2/')) {
    const upstream = httpRequest(toCloud(request), (answer) => {
      response.writeHead(answer.statusCode, answer.headers);
      answer.pipe(response);
    });
    upstream.on('error', () => response.destroy());
    request.pipe(upstream);
    return;
  }
  if (!demo) return response.writeHead(503).end('Starting…');
  const path = new URL(request.url, origin).pathname;
  if (request.headers.accept?.includes('text/html') && !extname(path)) {
    if (!(await demo.signedIn(request.headers.cookie))) {
      // Keys the browser kept from an earlier run belong to a Cloud that no longer exists.
      return response
        .writeHead(302, {
          location: request.url,
          'set-cookie': `${await demo.signIn()}; Path=/; Secure; HttpOnly; SameSite=Lax`,
          'clear-site-data': '"storage"',
        })
        .end();
    }
    const html = await page(request.url);
    return response
      .writeHead(200, { 'content-type': 'text/html', 'cache-control': 'no-store' })
      .end(html);
  }
  const file = built(path);
  if (file)
    return response
      .writeHead(200, { 'content-type': types[extname(file)] ?? 'application/octet-stream' })
      .end(readFileSync(file));
  vite.middlewares(request, response, () => response.writeHead(404).end());
}

const sockets = new Set();
const front = createServer((request, response) => {
  serve(request, response).catch((error) => {
    console.error(error);
    response.destroy();
  });
});
front.on('connection', (socket) => {
  sockets.add(socket);
  socket.once('close', () => sockets.delete(socket));
});
// The relay's socket is the Cloud's: replay the request head and join the two.
front.on('upgrade', (request, socket, head) => {
  const { headers } = toCloud(request);
  const upstream = connect(cloudPort, '127.0.0.1', () => {
    const lines = Object.entries(headers).map(([name, value]) => `${name}: ${value}`);
    upstream.write([`${request.method} ${request.url} HTTP/1.1`, ...lines, '', ''].join('\r\n'));
    upstream.write(head);
    upstream.pipe(socket).pipe(upstream);
  });
  upstream.on('error', () => socket.destroy());
  socket.on('error', () => upstream.destroy());
  socket.on('close', () => upstream.destroy());
});
front.listen(PORT, '127.0.0.1');
await once(front, 'listening').catch(() => {
  console.error(`Port ${PORT} is taken. Is dev:web already running?`);
  process.exit(1);
});

console.log('Building the Engine and the workers…');
rmSync(join(repo, '.dev-web'), { recursive: true, force: true });
// GOMEMLIMIT keeps the one bundle of the whole app, for its library styles, under 1 GB.
await promisify(execFileCallback)(
  process.execPath,
  ['tools/development/web-build.mjs', clientDir, engineDir],
  { env: { ...process.env, GOMEMLIMIT: '600MiB' } },
);

const styleOfLibrary = '\0library-style';
vite = await createViteServer({
  configFile: false,
  root: repo,
  cacheDir: join(repo, '.dev-web', 'vite'),
  publicDir: false,
  appType: 'custom',
  logLevel: 'warn',
  define: { CONDUIT_VERSION: JSON.stringify(version) },
  server: {
    middlewareMode: true,
    hmr: { port: RELOAD_PORT },
    watch: {
      ignored: ['out', 'dist', 'test', 'docs', 'tools', '.dev-web'].map(
        (dir) => `${join(repo, dir)}/**`,
      ),
    },
  },
  optimizeDeps: { entries: ['apps/web/index.tsx'] },
  plugins: [
    react(),
    {
      // The page loads them from /libraries.css, ahead of Conduit's own styles, as built.
      name: 'library-styles-in-their-place',
      enforce: 'pre',
      async resolveId(source, importer, options) {
        if (!source.endsWith('.css')) return;
        const found = await this.resolve(source, importer, { ...options, skipSelf: true });
        if (found?.id.includes('/node_modules/')) return styleOfLibrary;
      },
      load: (id) => (id === styleOfLibrary ? '' : undefined),
    },
    {
      name: 'keep-the-last-good-page',
      async hotUpdate({ file, modules }) {
        if (this.environment.name !== 'client' || !modules.length) return;
        console.log(`Changed: ${relative(repo, file)}`);
        if (/\.worker\.ts$|-worker\.ts$/.test(file))
          console.log('Workers are built at start only: restart dev:web to see this.');
        try {
          for (const module of modules) await this.environment.transformRequest(module.url);
        } catch (error) {
          console.error(`Not loaded, the page keeps the last good code.\n${error.message}`);
          return [];
        }
      },
    },
  ],
});

demo = await seed({
  origin,
  engineDir,
  front: {
    origin,
    deploy: (port) => {
      cloudPort = port;
    },
    close() {
      front.close();
      for (const socket of sockets) socket.destroy();
    },
  },
});
// The demo used esbuild for its Cloud; that process would sit on its memory until the end.
const { stop: stopEsbuild } = await import('esbuild');
await stopEsbuild();

let stopping = false;
async function stop() {
  if (stopping) return;
  stopping = true;
  console.log('\nStopping…');
  try {
    await vite.close();
    await demo.close();
  } finally {
    process.exit(0);
  }
}
// The test helpers that start the Engines end the process their own way; from here on this does.
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
  process.removeAllListeners(signal);
  process.on(signal, stop);
}
console.log(`\nConduit is ready: ${origin}\nCtrl+C stops it.`);
