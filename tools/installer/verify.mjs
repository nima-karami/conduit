import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { createReadStream } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const { version } = JSON.parse(await readFile('package.json'));
const archive = resolve(
  process.argv[2] || 'dist/lite',
  `conduit-lite-${version}-${process.platform}-${process.arch}.tar.gz`,
);
const digest = (await readFile(`${archive}.sha256`, 'utf8')).split(' ')[0];
const entries = new Set(
  execFileSync('tar', ['-tzf', archive], { encoding: 'utf8' })
    .split(/\r?\n/)
    .map((entry) => entry.replace(/^\.\//, '')),
);
for (const worker of [
  'main',
  'supervise',
  'folder-process',
  'search-worker',
  'content-search-worker',
  'terminal-lines-worker',
  'instance-names',
]) {
  const file = `runtime/server/${worker}.js`;
  assert(entries.has(file), `Lite archive is missing ${file}`);
}
const scratch = resolve('.autoloop/scratch');
await mkdir(scratch, { recursive: true });
const dir = await mkdtemp(join(scratch, 'install-'));
const home = join(dir, 'home');
await mkdir(home);
const download = createServer((_req, res) => createReadStream(archive).pipe(res));
async function bind(server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return server.address().port;
}
const base = `http://127.0.0.1:${await bind(download)}`;
const reserve = createServer();
const port = await bind(reserve);
const origin = `http://127.0.0.1:${port}`;
const fixture = join(dir, 'cloud.mjs');

import { verifySwitches } from './switch-proof.mjs';

const isolation = [
  '--die-with-parent',
  '--unshare-pid',
  '--clearenv',
  '--ro-bind',
  '/usr',
  '/usr',
  '--symlink',
  'usr/bin',
  '/bin',
  '--symlink',
  'usr/lib',
  '/lib',
  '--symlink',
  'usr/lib64',
  '/lib64',
  '--dev',
  '/dev',
  '--proc',
  '/proc',
  '--tmpfs',
  '/tmp',
  '--ro-bind',
  '/usr/bin/false',
  '/usr/bin/loginctl',
  '--ro-bind',
  '/etc/passwd',
  '/etc/passwd',
  '--ro-bind',
  '/etc/group',
  '/etc/group',

  '--ro-bind',
  '/usr/bin/false',
  '/usr/bin/systemctl',
];
// Windows releases a folder a moment after the processes in it end. rm's own maxRetries
// multiplies with folder depth, so the whole removal is retried.
async function removeTestHome() {
  for (let tries = 0; ; tries++) {
    try {
      return await rm(dir, { recursive: true, force: true });
    } catch (error) {
      if (tries >= 50 || !['EBUSY', 'EPERM', 'ENOTEMPTY'].includes(error.code)) throw error;
      await sleep(200);
    }
  }
}
let cloud, child, switches;
try {
  await build({
    entryPoints: ['test/integration/cloud/start-fixture.ts'],
    platform: 'node',
    bundle: true,
    outfile: fixture,
    format: 'esm',
    banner: {
      js: "import {createRequire} from 'node:module';const require=createRequire(import.meta.url)",
    },
  });
  const { startFixture } = await import(pathToFileURL(fixture));
  reserve.close();
  cloud = await startFixture({ port, origin, clock: Date.now });
  const session = join(home, 'session.cjs');
  await build({
    entryPoints: ['tools/installer/session.ts'],
    platform: 'node',
    bundle: true,
    outfile: session,
  });
  const env = {
    CONDUIT_TEST_HOME: '/home/test',
    CONDUIT_LITE_DOWNLOAD: base,
    CONDUIT_LITE_DRY_RUN: '1',
    HOME: '/home/test',
    PATH: '/usr/bin:/bin',
    SHELL: '/bin/sh',
    USER: process.env.USER || 'test',
    LANG: 'C.UTF-8',
  };
  if (process.argv.includes('--native')) {
    assert.equal(process.env.RUNNER_ENVIRONMENT, 'github-hosted');
    child = spawn(process.execPath, ['tools/installer/native.mjs', version, digest, origin], {
      stdio: ['ignore', 'pipe', 'inherit'],
      timeout: 180000,
      env: {
        ...process.env,
        HOME: home,
        USERPROFILE: home,
        APPDATA: join(home, 'Roaming'),
        LOCALAPPDATA: join(home, 'Local'),
        XDG_CONFIG_HOME: undefined,
        XDG_STATE_HOME: undefined,
        CONDUIT_LITE_DOWNLOAD: base,
        CONDUIT_TEST_HOME: home,
      },
    });
  } else {
    switches = verifySwitches({
      dir,
      session,
      archive,
      version,
      digest,
      origin,
      env,
      isolation,
      token: cloud.a.token,
    });
    switches.catch(() => {});
    child = spawn(
      'bwrap',
      [
        ...isolation,
        '--bind',
        home,
        env.HOME,
        '--chdir',
        env.HOME,
        '--ro-bind',
        resolve('tools/installer/install.sh'),
        '/install.sh',
        ...Object.entries(env).flatMap(([k, v]) => ['--setenv', k, v]),
        '/bin/sh',
        '-ec',
        `
 sh /install.sh "$@"
 command="$HOME/.local/bin/conduit"
 "$command" status
 node=$(echo "$HOME"/.local/share/conduit-lite/*/runtime/node)
 "$node" session.cjs start
 cp "$HOME/.config/conduit/server-secret" /tmp/first
 sh /install.sh "$@"
 cmp /tmp/first "$HOME/.config/conduit/server-secret"
 "$command" login
 "$command" logout
 "$node" session.cjs check
 "$command" status
 `,
        'test',
        version,
        digest,
        origin,
      ],
      { stdio: ['ignore', 'pipe', 'inherit'], timeout: 120000 },
    );
  }
  const finished = once(child, 'exit');
  const messages = [];
  let confirmations = 0;
  for await (const line of createInterface({ input: child.stdout })) {
    messages.push(line);
    const match = /confirm code ([A-Za-z0-9-]+)\./.exec(line);
    if (!match) continue;
    confirmations++;
    const response = await fetch(`${origin}/v2/join/${match[1]}/connect`, {
      method: 'POST',
      headers: { authorization: `Bearer ${cloud.a.token}`, 'content-type': 'application/json' },
      body: '{}',
    });
    const approval = await response.json();
    assert.equal(approval.ok, true);
    assert.equal(
      cloud.ctx.db
        .prepare("SELECT json_extract(details,'$.form') AS form FROM devices WHERE id=?")
        .get(approval.value.machine)?.form,
      'lite',
    );
  }
  assert.equal((await finished)[0], 0);
  assert.equal(confirmations, 1);
  assert.equal(messages.filter((m) => m.startsWith('Connected to ')).length, 4);
  assert.match(messages.at(-1), /^Signed out/);
  await switches;
  console.log('Lite installed twice, kept the engine, connected once and signed out.');
} finally {
  if (child?.exitCode === null) child.kill();
  await switches?.catch(() => {});
  reserve.close();
  download.close();
  await cloud?.close();
  await removeTestHome();
}
