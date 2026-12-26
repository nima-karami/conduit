// Build a single-layer OCI layout from the release host, without a daemon or registry.

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import {
  chmod,
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  rename,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import {
  clientPolicy,
  previewBootstrapPolicy,
} from '@conduit/protocol/network/content-security-policy';
import { build } from 'esbuild';

const [output, origin, preview, release] = process.argv.slice(2);
if (!/^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(preview ?? '')) throw Error('Expected a preview domain');
const architecture = { x64: 'amd64', arm64: 'arm64' }[process.arch];
if (process.platform !== 'linux' || !architecture) throw Error('Build on Linux amd64 or arm64');
if (!output || !origin || new URL(origin).origin !== origin || !origin.startsWith('https://'))
  throw Error('Expected output and exact HTTPS client origin');
const out = resolve(output);
await mkdir(out);
const blobs = join(out, 'blobs/sha256');
await mkdir(blobs, { recursive: true });
const root = await mkdtemp(join(out, 'stage-'));
const app = join(root, 'opt/conduit');
const json = (value) => JSON.stringify(value);
async function add(type, bytes) {
  const digest = createHash('sha256').update(bytes).digest('hex');
  await writeFile(join(blobs, digest), bytes);
  return {
    mediaType: `application/vnd.oci.image.${type}.v1+json`,
    size: Buffer.byteLength(bytes),
    digest: `sha256:${digest}`,
  };
}
async function install(src, dest) {
  const path = join(root, dest);
  await mkdir(dirname(path), { recursive: true });
  await copyFile(src, path);
}
try {
  for (const path of ['etc/conduit', 'var/lib/conduit', 'dev', 'proc', 'tmp', 'opt/conduit'])
    await mkdir(join(root, path), { recursive: true });
  for (const [component, target] of [
    ['server', app],
    ['client', join(app, 'web')],
  ]) {
    execFileSync(process.execPath, ['tools/build/build-network.mjs', component, '--out', target], {
      stdio: 'inherit',
    });
  }
  await writeFile(join(root, 'etc/conduit/server.json'), '');
  if (release) {
    await install(release, 'opt/conduit/installer/conduit-lite.json');
    for (const name of ['install.sh', 'install.ps1'])
      await install(join('tools/installer', name), join('opt/conduit/installer', name));
  }
  const proxy = await readFile('apps/cloud/deploy/conduit.nginx.conf', 'utf8');
  const host = new URL(origin).hostname;
  if (!/^[a-z0-9.-]+$/.test(host)) throw Error('Expected a DNS host');
  await writeFile(
    join(app, 'conduit.nginx.conf'),
    proxy
      .replaceAll('conduit.example.com', host)
      .replaceAll('preview.example.net', preview)
      .replace('{{clientPolicy}}', clientPolicy(origin, preview))
      .replace('{{previewBootstrapPolicy}}', previewBootstrapPolicy(origin)),
  );
  const index = join(app, 'web/index.html');
  const client = await readFile(index, 'utf8');
  if (!client.includes(clientPolicy())) throw Error('Unexpected client policy');
  await writeFile(
    index,
    client.replace(
      clientPolicy(),
      clientPolicy(origin, preview).replace("; frame-ancestors 'none'", ''),
    ),
  );
  const bootstrap = join(app, 'web/__conduit/bootstrap.html');
  const html = await readFile(bootstrap, 'utf8');
  if (!html.includes(previewBootstrapPolicy())) throw Error('Unexpected preview policy');
  if (!html.includes('name="conduit-client" content=""')) throw Error('Missing client setting');
  await writeFile(
    bootstrap,
    html.replace('name="conduit-client" content=""', `name="conduit-client" content="${origin}"`),
  );
  const command = join(root, 'usr/bin/conduit-cloud');
  await build({
    entryPoints: ['apps/cloud/operations/command.ts'],
    platform: 'node',
    target: 'node22',
    format: 'cjs',
    bundle: true,
    outfile: command,
    banner: { js: '#!/opt/conduit/node' },
  });
  await chmod(command, 0o755);
  const libraries = new Set();
  for (const [src, dest] of [
    [process.execPath, 'opt/conduit/node'],
    ['/usr/bin/git', 'usr/bin/git'],
  ]) {
    await install(src, dest);
    for (const [, lib] of execFileSync('ldd', [src], { encoding: 'utf8' }).matchAll(
      /(\/\S+)\s+\(0x/g,
    ))
      libraries.add(lib);
  }
  for (const lib of libraries) await install(lib, lib);
  const layer = join(out, 'root.tar');
  execFileSync('tar', [
    '--owner=0',
    '--group=0',
    '--mode=go+rX',
    '--sort=name',
    '-cf',
    layer,
    '-C',
    root,
    '.',
  ]);
  const hash = createHash('sha256');
  for await (const part of createReadStream(layer)) hash.update(part);
  const digest = hash.digest('hex');
  const desc = {
    mediaType: 'application/vnd.oci.image.layer.v1.tar',
    size: (await stat(layer)).size,
    digest: `sha256:${digest}`,
  };
  await rename(layer, join(blobs, digest));
  const config = await add(
    'config',
    json({
      architecture,
      os: 'linux',
      rootfs: { type: 'layers', diff_ids: [desc.digest] },
      config: {
        User: '10001:10001',
        WorkingDir: '/opt/conduit',
        Env: ['PATH=/usr/bin', 'HOME=/tmp'],
        Entrypoint: ['/opt/conduit/node', '/opt/conduit/server.mjs'],
        Cmd: ['--config', '/etc/conduit/server.json'],
      },
    }),
  );
  const manifest = await add(
    'manifest',
    json({
      schemaVersion: 2,
      mediaType: 'application/vnd.oci.image.manifest.v1+json',
      config,
      layers: [desc],
    }),
  );
  await writeFile(join(out, 'index.json'), json({ schemaVersion: 2, manifests: [manifest] }));
  await writeFile(join(out, 'oci-layout'), json({ imageLayoutVersion: '1.0.0' }));
} finally {
  await rm(root, { recursive: true, force: true });
}
