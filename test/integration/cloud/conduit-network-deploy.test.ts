import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it } from 'vitest';

const deploy = 'apps/cloud/deploy';

it('compresses static assets while keeping API and preview responses uncompressed', async () => {
  const config = await readFile(join(deploy, 'conduit.nginx.conf'), 'utf8');
  const [, client, preview] = config.split('server {');
  for (const host of [client, preview]) expect(host.split('location ')[0]).toContain('gzip off;');
  expect(config.match(/gzip on;/g)).toHaveLength(1);
  const api = client.split('location ^~ /v2/ {')[1].split('}')[0];
  expect(api).toContain('proxy_set_header Accept-Encoding "";');
  const assets = client
    .split('location ~* \\.(?:m?js|css|wasm|json|svg)$ {')[1]
    ?.split('location ')[0];
  expect(assets).toContain('try_files $uri =404;');
  expect(assets).toContain('gzip on;');
  expect(assets).toContain('gzip_vary on;');
  expect(assets).toContain('application/json json;');
  expect(assets).toContain('image/svg+xml svg;');
  expect(assets).toContain(
    'gzip_types application/javascript text/css application/wasm application/json image/svg+xml;',
  );
});

it('buffers requests, limits connections per address and requires HTTPS', async () => {
  const config = await readFile(join(deploy, 'conduit.nginx.conf'), 'utf8');
  const [http, client, preview] = config.split('server {');
  expect(config).not.toContain('proxy_request_buffering off');
  expect(http).toContain('limit_conn_zone $binary_remote_addr zone=conduit_api:10m;');
  expect(http).toContain('limit_conn_zone $binary_remote_addr zone=conduit_relay:10m;');
  const location = (path: string) => client.split(`location ${path} {`)[1].split('}')[0];
  expect(location('= /v2/relay')).toContain('limit_conn conduit_relay 600;');
  expect(location('= /v2/mail/batch')).toContain('limit_conn conduit_api 256;');
  expect(location('^~ /v2/')).toContain('limit_conn conduit_api 256;');
  for (const host of [client, preview])
    expect(host.split('location ')[0]).toContain(
      'add_header Strict-Transport-Security "max-age=31536000" always;',
    );
});

it('ships matching unit, proxy, and Server config paths', async () => {
  const [sample, service, proxy] = await Promise.all(
    ['server.example.json', 'conduit-network.service', 'conduit.nginx.conf'].map((file) =>
      readFile(join(deploy, file), 'utf8'),
    ),
  );
  const config = JSON.parse(sample);
  expect(config).toMatchObject({
    port: 8787,
    data: '/var/lib/conduit',
    origin: 'https://conduit.example.com',
    providers: { github: { clientId: expect.any(String) } },
  });
  expect(config).not.toHaveProperty('pin');
  expect(service).toContain('User=conduit-server');
  expect(service).toContain('StartLimitIntervalSec=300');
  expect(service).toContain('StartLimitBurst=5');
  expect(service).toContain('StateDirectory=conduit');
  expect(service).toContain(
    'ExecStart=/opt/conduit/node /opt/conduit/server.mjs --config /etc/conduit/server.json',
  );
  expect(proxy).toContain(`server_name ${new URL(config.origin).hostname};`);
  expect(proxy).toContain(`proxy_pass http://127.0.0.1:${config.port};`);
  expect(proxy).toContain('location = /v2/relay');
  expect(proxy).toContain('proxy_set_header X-Forwarded-For $remote_addr;');
  const preview = proxy.split('server_name *.preview.example.net;')[1];
  expect(preview).toContain('add_header X-Content-Type-Options nosniff always;');
  expect(proxy).toContain('map $uri $conduit_client_cache');
  expect(proxy).toContain('/index.html no-cache;');
  expect(proxy).toContain('/client.js no-cache;');
  expect(proxy).toContain('/client.css no-cache;');
  expect(proxy).toContain('/start.js no-cache;');
  expect(proxy).toContain('/start-worker.js no-cache;');
  expect(proxy).toContain('~^/chunks/ $conduit_chunk_cache;');
  expect(proxy).toContain('200 "public, max-age=31536000, immutable";');
  expect(proxy).toContain('add_header Cache-Control $conduit_client_cache always;');
  expect(preview).toContain('Service-Worker-Allowed');
  expect(preview).toContain('location = /__conduit/bootstrap.html');
  expect(preview).toContain('location / { return 404; }');
  expect(preview).not.toMatch(/proxy_pass|Set-Cookie|index.html/i);
  expect(proxy).toContain('proxy_set_header Upgrade $http_upgrade;');
});
