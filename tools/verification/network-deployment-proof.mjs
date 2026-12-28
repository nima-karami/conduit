import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { on, once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { request } from 'node:http';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { json } from 'node:stream/consumers';
import { gunzipSync, gzipSync } from 'node:zlib';
import {
  clientPolicy,
  previewBootstrapPolicy,
} from '../../packages/protocol/network/content-security-policy.mjs';
import { startTestProvider } from '../../packages/test-support/network/test-provider.ts';

const scratch = resolve('.autoloop/scratch');
await mkdir(scratch, { recursive: true });
const dir = await mkdtemp(join(scratch, 'deployment-'));
const image = join(dir, 'image');
const data = join(dir, 'state');
const config = join(dir, 'server.json');
const origin = 'http://127.0.0.1';
const provider = await startTestProvider();
const run = (file, args) => execFileSync(file, args, { stdio: 'inherit', timeout: 120000 });

async function blob(descriptor) {
  const bytes = await readFile(join(image, 'blobs', 'sha256', descriptor.digest.slice(7)));
  assert.equal(bytes.length, descriptor.size);
  assert.equal(`sha256:${createHash('sha256').update(bytes).digest('hex')}`, descriptor.digest);
  return bytes;
}
async function boot(check, restore = false) {
  const root = await mkdtemp(join(dir, 'root-'));
  const index = JSON.parse(await readFile(join(image, 'index.json'), 'utf8'));
  const manifest = JSON.parse(await blob(index.manifests[0]));
  const { config: runtime } = JSON.parse(await blob(manifest.config));
  assert.equal(manifest.layers.length, 1);
  const layer = manifest.layers[0];
  await blob(layer);
  run('tar', ['-xf', join(image, 'blobs', 'sha256', layer.digest.slice(7)), '-C', root]);
  assert.match(
    await readFile(join(root, 'opt/conduit/web/__conduit/bootstrap.html'), 'utf8'),
    /name="conduit-client" content="https:\/\/conduit\.example\.com"/,
  );
  assert.ok(
    (await readFile(join(root, 'opt/conduit/web/index.html'), 'utf8')).includes(
      'frame-src https://*.preview.example.net',
    ),
  );
  const nginx = await readFile(join(root, 'opt/conduit/conduit.nginx.conf'), 'utf8');
  const [, clientHost, previewHost] = nginx.split('server {');
  assert.equal(nginx.match(/gzip on;/g)?.length, 1);
  for (const host of [clientHost, previewHost])
    assert.equal(host.split('location ')[0].match(/gzip off;/g)?.length, 1);
  const api = clientHost.split('location ^~ /v2/ {')[1].split('}')[0];
  assert.ok(api.includes('proxy_set_header Accept-Encoding "";'));
  assert.ok(clientHost.includes('location ^~ /__conduit/ { return 404; }'));
  const assets = clientHost
    .split('location ~* \\.(?:m?js|css|wasm|json|svg)$ {')[1]
    .split('location ')[0];
  for (const setting of [
    'try_files $uri =404;',
    'gzip on;',
    'gzip_vary on;',
    'application/json json;',
    'image/svg+xml svg;',
    'gzip_types application/javascript text/css application/wasm application/json image/svg+xml;',
  ])
    assert.ok(assets.includes(setting));
  const js = await readFile(join(root, 'opt/conduit/web/client.js'));
  const zipped = gzipSync(js, { level: 5 });
  assert.deepEqual(gunzipSync(zipped), js);
  assert.ok(zipped.length < js.length);
  if (!restore)
    console.log(`Image client.js: ${js.length} bytes, ${zipped.length} with gzip level 5`);
  const policies = [...nginx.matchAll(/add_header Content-Security-Policy "([^"]+)" always;/g)].map(
    (m) => m[1],
  );
  assert.deepEqual(policies, [
    clientPolicy('https://conduit.example.com', 'preview.example.net'),
    previewBootstrapPolicy('https://conduit.example.com'),
  ]);
  for (const path of ['/install', '/install.ps1'])
    assert.ok(nginx.includes(`location = ${path} {\n        proxy_pass http://127.0.0.1:8787;`));
  assert.ok(!nginx.includes('try_files $uri /index.html'));
  assert.equal(nginx.split('if ($http_accept !~* "text/html") { return 404; }').length - 1, 2);
  assert.ok(!nginx.includes('$http_sec_fetch_mode'));
  const mounts = [
    '--die-with-parent',
    '--clearenv',
    '--ro-bind',
    root,
    '/',
    '--dev',
    '/dev',
    '--proc',
    '/proc',
    '--tmpfs',
    '/tmp',
    '--bind',
    data,
    '/var/lib/conduit',
    '--ro-bind',
    config,
    '/etc/conduit/server.json',
    '--chdir',
    runtime.WorkingDir,
    ...runtime.Env.flatMap((entry) => ['--setenv', ...entry.split('=')]),
  ];
  const operation = (name) =>
    run('bwrap', [...mounts, '/usr/bin/conduit-cloud', name, '/var/lib/conduit/snapshot']);
  if (restore) operation('restore');
  const child = spawn(
    'bwrap',
    ['--info-fd', '3', ...mounts, ...runtime.Entrypoint, ...runtime.Cmd],
    { stdio: ['ignore', 'pipe', 'inherit', 'pipe'] },
  );
  const exit = once(child, 'exit');
  const info = json(child.stdio[3]);
  const stdout = createInterface({ input: child.stdout });
  try {
    // Every line is a log record, and others can come before this one.
    const ready = async () => {
      for await (const [line] of on(stdout, 'line', { signal: AbortSignal.timeout(30000) })) {
        const record = JSON.parse(line);
        if (record.event === 'cloud.ready') return record;
      }
    };
    const {
      attributes: { port },
    } = await Promise.race([
      ready(),
      exit.then(() => {
        throw Error('Image exited before ready');
      }),
    ]);
    let cookie = '';
    async function call(path, body, site = origin) {
      const req = request({
        hostname: '127.0.0.1',
        port,
        path,
        method: body ? 'POST' : 'GET',
        headers: {
          host: '127.0.0.1',
          origin: site,
          cookie,
          'x-forwarded-for': '192.0.2.1',
          ...(body ? { 'content-type': 'application/json' } : {}),
        },
        signal: AbortSignal.timeout(15000),
      });
      const response = once(req, 'response');
      req.end(body ? JSON.stringify(body) : undefined);
      const [res] = await response;
      for (const entry of res.headers['set-cookie'] ?? []) {
        if (entry.startsWith('__Host-')) cookie = entry.split(';')[0];
      }
      let text = '';
      for await (const part of res) text += part;
      if (res.statusCode === 302) return new URL(res.headers.location, origin);
      if (site !== origin) {
        assert.equal(res.statusCode, 403);
        return;
      }
      assert.equal(res.statusCode, 200);
      if (path.startsWith('/install')) {
        assert.match(res.headers['content-type'], /^text\/plain/);
        assert.equal(res.headers['cache-control'], 'no-store');
        assert.ok(text.includes(origin) && text.includes('1.2.3'));
        assert.ok(text.includes((path === '/install' ? 'a' : 'c').repeat(64)));
        assert.ok(
          text.trimEnd().endsWith(path === '/install' ? 'conduit_install' : 'Install-Conduit'),
        );
        return;
      }
      const result = JSON.parse(text);
      assert.equal(result.ok, true);
      return result.value;
    }
    await call('/install');
    await call('/install.ps1');
    assert.equal((await call('/v2/health')).ok, true);
    provider.addUser({ id: 'tester', email: 'tester@example.org', name: 'Tester' });
    const start = await call('/v2/auth/github/start');
    assert.equal(start.origin, provider.issuer);
    const auth = await fetch(start, { redirect: 'manual', signal: AbortSignal.timeout(10000) });
    const cb = new URL(auth.headers.get('location'));
    assert.equal(cb.origin, origin);
    assert.equal((await call(cb.pathname + cb.search)).pathname, '/');
    assert.match(cookie, /^__Host-session=/);
    await call('/v2/account', undefined, 'https://root.preview.example.net');
    const account = await call('/v2/account');
    await check(call, account);
    if (!restore) operation('backup');
  } finally {
    stdout.close();
    // Stop the writer itself. Closing only Bubblewrap can leave it alive.
    const pid = (await info)['child-pid'];
    assert.ok(Number.isSafeInteger(pid) && pid > 1);
    if (child.exitCode === null && child.signalCode === null) process.kill(pid, 'SIGTERM');
    const [code] = await exit;
    assert.equal(code, 0);
    await rm(root, { recursive: true });
  }
}
try {
  const release = join(dir, 'conduit-lite.json');
  await writeFile(
    release,
    JSON.stringify({
      version: '1.2.3',
      files: Object.fromEntries(
        ['linux-x64', 'darwin-arm64', 'win32-x64'].map((platform, i) => [
          platform,
          { name: `conduit-lite-1.2.3-${platform}.tar.gz`, sha256: 'abc'[i].repeat(64) },
        ]),
      ),
    }),
  );
  run(process.execPath, [
    'apps/cloud/deploy/build-image.mjs',
    image,
    'https://conduit.example.com',
    'preview.example.net',
    release,
  ]);
  await mkdir(data, { mode: 0o700 });
  await writeFile(
    config,
    JSON.stringify({
      data: '/var/lib/conduit/live',
      removalLog: '/var/lib/conduit/removals.sqlite',
      origin,
      port: 0,
      providers: { github: { clientId: 'tester', clientSecret: 'local', issuer: provider.issuer } },
    }),
    { mode: 0o600 },
  );
  let person, keys, path;
  const id = randomUUID();
  const files = [{ kind: 'put', path: 'proof.md', previous: null, content: { text: 'restored' } }];
  await boot(async (call, account) => {
    person = account.id;
    keys = await call('/v2/keys');
    path = `/v2/library/${account.owned[0].id}/changes`;
    await call(path, { id, base: 0, reason: 'deployment check', files });
  });
  await rm(join(data, 'live'), { recursive: true });
  await boot(async (call, account) => {
    assert.equal(account.id, person);
    assert.deepEqual(await call('/v2/keys'), keys);
    const restored = await call(`${path}/${id}`);
    assert.equal(restored.state, 'pending');
    assert.deepEqual(restored.files, files);
  }, true);
  console.log(
    'Cloud image passed sign-in, backup, destruction, restore and fresh sign-in with pending Library content.',
  );
} finally {
  await provider.close();
  await rm(dir, { recursive: true, force: true });
}
