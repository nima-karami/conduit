import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer as http, request } from 'node:http';
import { createServer as https } from 'node:https';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { parseArgs } from 'node:util';
import { build } from 'esbuild';
import { clientPolicy } from '../../packages/protocol/network/content-security-policy.mjs';
import { startTestProvider } from '../../packages/test-support/network/test-provider.ts';
import { loadPlaywright } from '../../test/e2e/load-playwright.mjs';
import { proveNote, proveProfiles } from './network-library-proof.mjs';
import { observe, proveMessaging, proveOrchestration } from './network-orchestration-proof.mjs';
import { proveOwnerFallback } from './network-owner-proof.mjs';
import { proveRevocation } from './network-temporary-proof.mjs';

const {
  values: { mode, output },
} = parseArgs({ options: { mode: { type: 'string' }, output: { type: 'string' } } });
assert(['library', 'same-host', 'two-machines', 'compatibility'].includes(mode) && output);
const libraryOnly = mode === 'library';
const cloud = mode === 'two-machines';
const compatibility = mode === 'compatibility';
const dir = resolve('.autoloop');
mkdirSync(dir, { recursive: true, mode: 0o700 });
const run = mkdtempSync(join(dir, 'p'));
const log = (event, details = {}) => console.log(event, JSON.stringify(details));
mkdirSync(output, { recursive: true });
const guest = ['-F', join(dir, 'v/.cache/conduit-vm/ssh_config'), 'conduit-vm'];
const server = ['-F', join(dir, 'cloud/ssh_config'), 'conduit-proof'];

let hostPort;
const vmDir = `/home/conduit/${run.split('/').pop()}`;
const cleanup = [];
function remote(args, cmd, input) {
  return execFileSync('ssh', [...args, cmd], { input, timeout: 90000, encoding: 'utf8' });
}

const unrelatedMarker = 'Conduit local profile fixture';
const profileSeeds = {
  'claude/CLAUDE.md': `# ${unrelatedMarker}\n`,
  'codex/AGENTS.md': `# ${unrelatedMarker}\n`,
  'claude/settings.json': JSON.stringify({ env: { CONDUIT_UNRELATED: unrelatedMarker } }),
  'codex/config.toml': `[env]\nCONDUIT_UNRELATED = "${unrelatedMarker}"\n`,
};

// Only read the disposable host profiles. No prompts or account credentials.
function verifyLocalRegistrations(present) {
  if (process.env.CONDUIT_PROOF_LOCAL_CLI !== '1') return;
  const home = join(run, 'e0');
  for (const harness of ['claude', 'codex']) {
    const result = spawnSync(harness, ['mcp', 'get', 'proof'], {
      cwd: home,
      env: {
        PATH: process.env.PATH,
        HOME: home,
        TMPDIR: home,
        CLAUDE_CONFIG_DIR: join(home, 'claude'),
        CODEX_HOME: join(home, 'codex'),
        CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
        DISABLE_AUTOUPDATER: '1',
        ANTHROPIC_MODEL: 'sonnet',
      },
      encoding: 'utf8',
      timeout: 20000,
    });
    if (result.error) throw result.error;
    const response = result.stdout + result.stderr;
    if (present) {
      assert.equal(result.status, 0);
      assert.match(response, /Verified [a-f0-9-]{36}/);
    } else {
      assert.equal(result.status, 1);
      assert.match(response, /no (?:such )?mcp server|not found/i);
    }
    log('Local CLI registration', { harness, present });
  }
}

function fixture(remoteEngine, folder, config, tag) {
  const file = join(folder, 'engine.json');
  if (remoteEngine) {
    remote(
      guest,
      `umask 077; mkdir -p ${folder}/claude ${folder}/codex; cat >${file}`,
      JSON.stringify(config),
    );
    const seed = `const fs = require('node:fs'); for (const [path, text] of Object.entries(${JSON.stringify(profileSeeds)})) fs.writeFileSync(path, text, { flag: 'wx', mode: 0o600 });`;
    remote(guest, `cd ${folder} && ../node`, seed);
  } else {
    for (const path of [`${folder}/claude`, `${folder}/codex`])
      mkdirSync(path, { recursive: true, mode: 0o700 });
    writeFileSync(file, JSON.stringify(config), { mode: 0o600 });
    for (const [path, contents] of Object.entries(profileSeeds))
      writeFileSync(join(folder, path), contents, { flag: 'wx', mode: 0o600 });
  }
  const node = remoteEngine
    ? spawn(
        'ssh',
        [
          '-F',
          guest[1],
          '-o',
          'ExitOnForwardFailure=yes',
          '-R',
          `127.0.0.1:${hostPort}:127.0.0.1:${hostPort}`,
          guest[2],
          `cd ${folder}; export PATH=/home/conduit:$PATH; TMPDIR=${folder} NODE_EXTRA_CA_CERTS=${folder}/client.crt CONDUIT_PROOF_CONFIG=${file} exec ./../node tools/verification/network-engine-fixture.mjs '${tag}'`,
        ],
        { stdio: ['pipe', 'pipe', 'inherit'] },
      )
    : spawn(process.execPath, [join(run, 'tools/verification/network-engine-fixture.mjs'), tag], {
        env: {
          ...process.env,
          TMPDIR: join(dir, 't'),
          CONDUIT_PROOF_ENGINE: compatibility ? process.env.ENGINE_DIR : undefined,
          CONDUIT_PROOF_CONFIG: file,
          ...(cloud ? { NODE_EXTRA_CA_CERTS: join(run, 'client.crt') } : {}),
        },
        stdio: ['pipe', 'pipe', 'inherit'],
      });
  const exited = once(node, 'exit');
  const pending = new Map();
  const lines = createInterface({ input: node.stdout });
  const ready = Promise.withResolvers();
  pending.set('ready', ready);
  lines.on('line', (line) => {
    const msg = JSON.parse(line);
    const id = msg.event ?? msg.id;
    const wait = pending.get(id);
    pending.delete(id);
    if (msg.event === 'ready') wait.resolve(msg);
    else if (msg.ok) wait.resolve(msg.value);
    else wait.reject(Error(msg.error));
  });
  node.once('exit', () => {
    for (const p of pending.values()) p.reject(Error('Fixture exited'));
    pending.clear();
  });
  const call = async (cmd) => {
    if (cmd.tool) log('MCP', { tag, tool: cmd.tool });
    const id = randomUUID();
    const wait = Promise.withResolvers();
    pending.set(id, wait);
    const timer = setTimeout(() => wait.reject(Error('Fixture timed out')), 45000);
    node.stdin.write(`${JSON.stringify({ ...cmd, id })}\n`);
    try {
      return await wait.promise;
    } finally {
      clearTimeout(timer);
    }
  };
  cleanup.push(async () => {
    node.stdin.end();
    await exited;
  });
  return { ready: ready.promise, call };
}

async function startBroker(origin) {
  const provider = await startTestProvider();
  cleanup.push(() => provider.close());
  provider.addUser({ id: 'proof', name: 'Owner', email: 'proof@example.test', verified: true });
  const options = {
    origin,
    providers: { github: { issuer: provider.issuer, clientId: 'client', clientSecret: 'secret' } },
  };
  if (cloud) {
    const config = {
      ...options,
      data: `/var/lib/conduit/${randomUUID()}`,
      port: 8787,
    };
    const file = '/etc/conduit/server.json';
    // Link a complete private file exclusively. Even an interrupted SSH response can leave it installed.
    cleanup.push(() =>
      remote(
        server,
        `set -e
if sudo test -f ${file} && sudo cmp -s - ${file}; then
  sudo systemctl stop conduit-network
  sudo rm ${file}
  if sudo test -d '${config.data}'; then sudo rm -r '${config.data}'; fi
fi`,
        JSON.stringify(config),
      ),
    );
    remote(
      server,
      `set -e
tmp=$(sudo mktemp /etc/conduit/proof.XXXXXXXX)
trap 'sudo rm -f "$tmp"' EXIT
sudo install -g conduit-server -m 640 /dev/stdin "$tmp"
sudo ln -T "$tmp" ${file}`,
      JSON.stringify(config),
    );
    if (process.env.CONDUIT_PROOF_FAIL_START === '1') throw Error('Injected startup failure');
    const port = Number(new URL(provider.issuer).port);
    const tunnel = spawn(
      'ssh',
      [
        ...server.slice(0, -1),
        '-o',
        'ExitOnForwardFailure=yes',
        '-R',
        `127.0.0.1:${port}:127.0.0.1:${port}`,
        '-L',
        '127.0.0.1:18788:127.0.0.1:8787',
        server.at(-1),
        'sudo systemctl start conduit-network && echo ready && cat',
      ],
      { stdio: ['pipe', 'pipe', 'inherit'] },
    );
    const exited = once(tunnel, 'exit');
    cleanup.push(async () => {
      tunnel.stdin.end();
      await exited;
    });
    await Promise.race([
      once(tunnel.stdout, 'data'),
      exited.then(() => {
        throw Error('Cloud tunnel closed');
      }),
    ]);
    return { port: 18788, provider };
  }
  const portServer = http().listen(0, '127.0.0.1');
  await once(portServer, 'listening');
  const port = portServer.address().port;
  await new Promise((r) => portServer.close(r));

  const file = join(run, 'server.json');
  writeFileSync(file, JSON.stringify({ ...options, port, data: join(run, 'state') }));
  const child = spawn(
    process.execPath,
    [
      compatibility ? join(process.env.CLOUD_DIR, 'server.mjs') : 'out/network/server.mjs',
      '--config',
      file,
    ],
    {
      stdio: ['ignore', 'pipe', 'inherit'],
    },
  );
  const exited = once(child, 'exit');
  cleanup.push(async () => {
    child.kill('SIGTERM');
    await exited;
  });
  await Promise.race([
    once(child.stdout, 'data'),
    exited.then(() => {
      throw Error('Server exited');
    }),
  ]);
  return { port, provider };
}
function forward(req, port) {
  return request({
    hostname: '127.0.0.1',
    port,
    path: req.url,
    method: req.method,
    headers: req.headers,
  });
}
async function executeProof() {
  mkdirSync(join(dir, 't'), { recursive: true, mode: 0o700 });
  let backend;
  let offline = false;
  const sockets = new Set();
  const enginesOnline = new Set();
  let held;
  let sealed;
  let restoredAt;

  const { readFile } = await import('node:fs/promises');
  const rootDir = process.env.CLIENT_DIR ?? 'out/client';
  const serve = async (req, res) => {
    if (offline) {
      res.destroy();
      return;
    }
    if (req.url.startsWith('/v2/')) {
      // Presence comes from HTTP, independently of the relay. Only the lead goes offline.
      let heartbeat;
      if (held && req.method === 'POST' && req.url === '/v2/heartbeat') {
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        heartbeat = Buffer.concat(chunks);
        if (held && JSON.parse(heartbeat.toString()).machine.name === held.name) {
          held.droppedHeartbeat = true;
          res.destroy();
          return;
        }
      }
      const upstream = forward(req, backend);
      if (held && req.method === 'POST' && req.url === '/v2/mail') {
        const parts = [];
        req.on('data', (chunk) => parts.push(chunk));
        req.once('end', () => {
          const body = Buffer.concat(parts).toString();
          try {
            const queued = JSON.parse(body);
            if (held && queued.to === held.machine)
              sealed =
                typeof queued.sealed === 'string' &&
                queued.sealed.length > 0 &&
                !body.includes(held.text);
          } catch {
            sealed = false;
          }
        });
      }
      upstream.on('error', () => res.destroy());
      upstream.on('response', (reply) => {
        res.writeHead(reply.statusCode, reply.headers);
        reply.pipe(res);
      });
      if (heartbeat) upstream.end(heartbeat);
      else req.pipe(upstream);
      return;
    }
    res.setHeader('Content-Security-Policy', clientPolicy());
    try {
      const asset = req.url.split('?')[0].slice(1);
      const path = asset.includes('.') ? asset : 'index.html';
      if (!/^(?:[a-zA-Z0-9_-]+\/)*[a-zA-Z0-9_-][a-zA-Z0-9_.-]*$/.test(path)) throw Error();
      const content = await readFile(join(rootDir, path));
      res.setHeader(
        'Content-Type',
        {
          html: 'text/html',
          js: 'text/javascript',
          css: 'text/css',
          woff2: 'font/woff2',
          json: 'application/json',
          ttf: 'font/ttf',
          png: 'image/png',
        }[path.split('.').at(-1)] ?? 'text/plain',
      );
      res.end(content);
    } catch {
      res.writeHead(404);
      res.end();
    }
  };
  const clientCert = join(run, 'client.crt');
  const clientKey = join(run, 'client.key');
  if (cloud) {
    execFileSync('openssl', [
      'req',
      '-x509',
      '-newkey',
      'ec',
      '-pkeyopt',
      'ec_paramgen_curve:prime256v1',
      '-nodes',
      '-days',
      '1',
      '-subj',
      '/CN=localhost',
      '-addext',
      'subjectAltName=IP:127.0.0.1,DNS:localhost',
      '-keyout',
      clientKey,
      '-out',
      clientCert,
    ]);
  }
  const host = cloud
    ? https({ key: readFileSync(clientKey), cert: readFileSync(clientCert) }, serve)
    : http(serve);
  cleanup.push(() => host.close());
  host.on('upgrade', (req, socket, head) => {
    if (offline || req.url.split('?')[0] !== '/v2/relay') return socket.destroy();
    if (!req.headers.origin) {
      if (held) return socket.destroy();
      if (restoredAt) {
        log('Engine relay retry', { elapsedMs: Date.now() - restoredAt });
        socket.once('close', () =>
          log('Retried relay closed', { elapsedMs: Date.now() - restoredAt }),
        );
      }
      enginesOnline.add(socket);
      socket.once('close', () => enginesOnline.delete(socket));
    }
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
    const upstream = forward(req, backend);
    upstream.on('error', () => socket.destroy());
    upstream.on('response', (res) => {
      res.resume();
      socket.destroy();
    });
    upstream.on('upgrade', (reply, peer, initial) => {
      if (!req.headers.origin && restoredAt)
        log('Engine relay upgraded', { elapsedMs: Date.now() - restoredAt });
      socket.on('error', () => peer.destroy());
      peer.on('error', () => socket.destroy());
      socket.on('close', () => peer.destroy());
      peer.on('close', () => socket.destroy());
      socket.write(
        'HTTP/1.1 101 Switching Protocols\r\n' +
          Object.entries(reply.headers)
            .map(([name, value]) => `${name}: ${value}\r\n`)
            .join('') +
          '\r\n',
      );
      if (head.length) peer.write(head);
      if (initial.length) socket.write(initial);
      socket.pipe(peer).pipe(socket);
    });
    upstream.end();
  });
  host.listen(0, '127.0.0.1');
  await once(host, 'listening');
  hostPort = host.address().port;
  const clientOrigin = `${cloud ? 'https' : 'http'}://localhost:${hostPort}`;
  const { port, provider } = await startBroker(clientOrigin);
  backend = port;
  const home = join(run, 'browser-home');
  mkdirSync(home, { mode: 0o700 });
  if (cloud) {
    // Chromium has used both NSS profile paths on Linux. Never modify the operator's trust store.
    for (const path of ['.pki/nssdb', '.local/share/pki/nssdb']) {
      const folder = join(home, path);
      mkdirSync(folder, { recursive: true, mode: 0o700 });
      const database = `sql:${folder}`;
      execFileSync('certutil', ['-N', '-d', database, '--empty-password']);
      for (const [name, file] of [['proof-client', clientCert]]) {
        execFileSync('certutil', ['-A', '-d', database, '-n', name, '-t', 'C,,', '-i', file]);
      }
    }
    log('Separate HTTPS Client with deployment CSP and isolated browser trust store');
  }
  const browser = await loadPlaywright().chromium.launch({
    headless: true,
    args: ['--disable-webgl'],
    env: {
      ...process.env,
      HOME: home,
      XDG_CONFIG_HOME: join(home, '.config'),
      XDG_DATA_HOME: join(home, '.local/share'),
    },
  });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  page.setDefaultTimeout(30000);
  page.on('pageerror', (error) => console.error('Browser error', error.message.slice(0, 150)));
  page.on('console', (msg) => {
    if (msg.type() === 'error') console.error('Console', msg.text().slice(0, 150));
  });

  const shot = async (name, target = page) =>
    target.screenshot({ path: join(output, `${name}.png`) });
  try {
    // Drop a real MQTT socket without reloading the page or replacing any protocol messages.
    await page.addInitScript(() => {
      window.WebSocket = new Proxy(window.WebSocket, {
        construct(target, args) {
          const socket = Reflect.construct(target, args);
          if (new URL(socket.url).pathname === '/v2/relay') {
            window.dropProofRelay = () => socket.close();
          }
          return socket;
        },
      });
    });
    const signIn = async (target) => {
      const response = await target.goto(`${clientOrigin}/v2/auth/github/start?return=/`);
      if (cloud) assert((await response.securityDetails())?.protocol.startsWith('TLS'));
      assert(response.headers()['content-security-policy'].includes("script-src 'self'"));
      return async (path, body, method = body ? 'POST' : 'GET') => {
        const result = await target.evaluate(
          async ({ path, body, method }) => {
            const reply = await fetch(`/v2/${path}`, {
              method,
              redirect: 'error',
              signal: AbortSignal.timeout(30000),
              ...(body && {
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify(body),
              }),
            });
            return reply.json();
          },
          { path, body, method },
        );
        assert(result.ok, `Cloud ${path.split('/')[0]} failed: ${result.error}`);
        return result.value;
      };
    };
    const api = await signIn(page);
    const account = await api('account');
    assert(account.owned.length);
    log('Browser signed in through the loopback provider');
    await shot('account');
    // Resolve TypeScript imports once for both Engines. Keep the harness relative to its real assets.
    const fixtureEntry = 'tools/verification/network-engine-fixture.mjs';
    await build({
      entryPoints: [fixtureEntry],
      bundle: true,
      platform: 'node',
      format: 'esm',
      external: ['../../test/e2e/*'],
      outfile: join(run, fixtureEntry),
    });
    symlinkSync(resolve('test'), join(run, 'test'), 'dir');

    log('Broker ready', { mode });
    if (cloud) {
      remote(guest, `umask 077; mkdir ${vmDir}`);
      cleanup.push(() => remote(guest, `chmod -R u+w ${vmDir} && rm -r ${vmDir}`));
      const archive = join(run, 'runtime.tar');
      execFileSync('tar', [
        'cf',
        archive,
        'package.json',
        'apps/desktop/packaging/vendor/hc/conduit-hc',
        'packages/runtime/runtime-pins.json',
        'packages/workspace/contracts/hc.ts',
        'out/server',
        'apps/engine/resources/conduit-mcp',
        'test/e2e',
        '-C',
        run,
        fixtureEntry,
        'client.crt',
      ]);
      remote(guest, `tar xf - -C ${vmDir}`, readFileSync(archive));
    }
    const engines = [];
    for (const i of [0, 1]) {
      const second = i === 1;
      const remoteEngine = cloud && second;
      const folder = remoteEngine ? vmDir : join(run, `e${i}`);
      const config = {
        origin: clientOrigin,
        name: second ? 'Second machine' : 'First machine',
        profiles: {
          claude: { root: join(folder, 'claude') },
          codex: { root: join(folder, 'codex') },
        },
      };
      const engine = fixture(remoteEngine, folder, config, second ? '<network b>' : '<network a>');
      const ready = await engine.ready;
      const previous = new Set(enginesOnline);
      const { code } = await engine.call({ op: 'join' });
      const pending = await api(`join/${encodeURIComponent(code)}`);
      assert(pending.name.length > 0);
      const { machine } = await api(`join/${encodeURIComponent(code)}/connect`, {});
      const relay = await observe(
        async () => [...enginesOnline].find((socket) => !previous.has(socket)),
        'new engine relay',
      );
      engines.push({ ...engine, ready, machine, name: config.name, relay });
      log('Engine ready', { version: ready.version, remoteEngine });
    }
    const deadline = Date.now() + 45000;
    for (;;) {
      const directory = await api('directory');
      if (
        engines.every(
          (e) =>
            directory.machines.some(
              (m) => m.id === e.machine && m.name === e.name && m.online && m.owner === account.id,
            ) &&
            directory.sessions.some(
              (session) =>
                session.machine === e.machine && session.session === e.ready.echoSessionId,
            ),
        )
      )
        break;
      assert(Date.now() < deadline, 'Timed out waiting for both signed-in engines');
      await page.waitForTimeout(350);
    }
    assert.notEqual(engines[0].machine, engines[1].machine);
    await shot('directory');
    log('Both engines online in the account directory');
    const [first, second] = engines;
    // Keep collecting evidence for independent checks before failing the run.
    const failures = [];
    async function checkStep(name, check) {
      try {
        return await check();
      } catch (error) {
        failures.push(error);
        console.error(name, error.message.slice(0, 240));
        await shot(name);
      }
    }
    const library = await proveNote({ api, page, account, shot, log });
    if (!libraryOnly) {
      async function openTerminal(target, label, viewer = false) {
        await target
          .getByRole('group', { name: 'View', exact: true })
          .getByRole('button', { name: 'Dashboard', exact: true })
          .click();
        if (target.viewportSize().width >= 1024) {
          await target
            .getByRole('navigation', { name: 'Dashboard' })
            .getByRole('button', { name: /^Agents\b/ })
            .click();
        }
        const agentRow = target.getByRole('treeitem').filter({ hasText: label });
        if (viewer) {
          await agentRow.click({ button: 'right' });
          await target.getByRole('menuitem', { name: 'Open', exact: true }).click();
          await shot('viewer-opening', target);
        } else await agentRow.click();
        {
          const row = target.locator('.session[data-sessionid]:visible').filter({ hasText: label });
          await target.locator('.termhost:visible .xterm').first().waitFor({ timeout: 40000 });
          await row.locator('.session__name').click();
          await row.and(target.locator('[aria-current=true]')).waitFor();
          if (target.viewportSize().width < 1024) {
            await target.keyboard.press('Control+b');
            await target.keyboard.press('Control+Shift+e');
          }
        }
        const screen = target.locator('.xterm-rows:visible');
        await screen.getByText('E2E-READY').first().waitFor();
        await target.locator('.xterm-screen:visible').click();
        return screen;
      }
      for (const { ready } of engines) {
        const screen = await openTerminal(page, ready.echoLabel);
        await page.keyboard.press('p');
        await screen.getByText('ECHO:p').first().waitFor();
        await shot(`sessions-${ready.echoLabel.split(' ')[1]}`);
        log('Verified native terminal echo', { session: ready.echoLabel });
      }
      await page.context().setOffline(true);
      await page.evaluate(() => window.dropProofRelay());
      await page.keyboard.press('q');
      await page.context().setOffline(false);
      const screen = await openTerminal(page, second.ready.echoLabel);
      await page.keyboard.press('z');
      await screen.getByText('ECHO:z').first().waitFor();
      const recovered = await screen.innerText();
      assert.equal(recovered.match(/ECHO:p/g)?.length, 1, 'Input replayed after reconnect');
      assert(!recovered.includes('ECHO:q'), 'Paused input reached the Engine');
      await shot('terminal-reconnected');
      await checkStep('revocation-failure', async () => {
        await proveRevocation({
          browser,
          page,
          signIn,
          api,
          account,
          openTerminal,
          first,
          log,
          shot,
          provider,
        });
        const ownerScreen = page.locator('.xterm-rows:visible');
        await page.keyboard.press('w');
        await ownerScreen.getByText('ECHO:w').first().waitFor();
        assert(
          !(await ownerScreen.innerText()).includes('ECHO:v'),
          'View-only input reached the Engine',
        );
      });
      if (compatibility) {
        if (failures.length) throw new AggregateError(failures, 'Compatibility checks failed');
        return;
      }
    }
    const { revision, remove } = await proveProfiles({
      first,
      second,
      page,
      library,
      log,
      shot,
      async inspectProfiles(marker) {
        const probe = `const fs = require('node:fs');
const unrelated = ${JSON.stringify(Object.keys(profileSeeds))};
const generated = ['claude/rules/network.md', 'codex/rules/network.md'];
const paths = [...unrelated, ...generated, 'claude/.claude.json'];
const contains = (path, text) => fs.existsSync(path) && fs.readFileSync(path, 'utf8').includes(text);
console.log(JSON.stringify({
  marked: paths.filter(path => contains(path, ${JSON.stringify(marker)})).length,
  generated: generated.filter(path => fs.existsSync(path)).length,
  unrelated: unrelated.filter(path => contains(path, ${JSON.stringify(unrelatedMarker)})).length,
}));`;
        const inspectLocal = (i) =>
          JSON.parse(execFileSync(process.execPath, ['-e', probe], { cwd: join(run, `e${i}`) }));
        return [
          inspectLocal(0),
          cloud ? JSON.parse(remote(guest, `cd ${vmDir} && ../node`, probe)) : inspectLocal(1),
        ];
      },
    });
    verifyLocalRegistrations(true);
    let finishWorker;
    if (!libraryOnly) {
      await checkStep('messaging-failure', () => proveMessaging(first, second, log));
      const directory = () => api('directory');
      async function disconnectLead(text) {
        assert(enginesOnline.has(first.relay), 'The lead changed its relay before disconnection');
        const info = (await directory()).machines.find((m) => m.id === first.machine);
        log('Lead at disconnect', {
          online: info?.online,
          lastSeenMs: Date.now() - info?.lastSeen,
        });
        assert(info?.online, 'Lead already offline before disconnect');
        held = { machine: first.machine, name: first.name, text, droppedHeartbeat: false };
        first.relay.destroy();
        await observe(
          async () => (await directory()).machines.some((m) => m.id === first.machine && !m.online),
          'lead offline',
        );
        assert(held.droppedHeartbeat, 'Expected a lead heartbeat during the outage');
        return {
          resume() {
            held = undefined;
            restoredAt = Date.now();
            log('Lead network restored');
          },
          async waitForSealed() {
            await observe(async () => sealed !== undefined, 'queued report envelope');
            assert.equal(sealed, true, 'Report not sealed');
          },
        };
      }
      const report = await checkStep('worker-failure', () =>
        proveOrchestration({
          first,
          second,
          directory,
          revision,
          log,
          disconnectLead,
          checkStep,
        }),
      );
      held = undefined;
      if (report)
        finishWorker = () =>
          proveOwnerFallback({ page, first, second, report, directory, log, shot, checkStep });
    }
    const removedRevision = await remove();
    verifyLocalRegistrations(false);
    if (finishWorker) await checkStep('owner-failure', finishWorker);
    offline = true;
    for (const socket of sockets) socket.destroy();
    const read = (path) => second.call({ op: 'call', tool: 'read_library', args: { path } });
    const note = await read('notes/hello.md');
    assert.equal(note.text, 'Approved note for the relay test.');
    assert.equal(note.version, removedRevision.n);
    for (const path of ['playbooks/proof.md', 'materialization.json']) {
      const result = await read(path);
      assert.equal(result.error?.code, 'not_found');
    }
    await shot('offline');
    await second.call({ op: 'leave' });
    const denied = await read('notes/hello.md');
    assert(denied.error && !denied.text, 'Signed-out session read the cached Library');
    log('Offline revision and signed-out denial verified', { version: removedRevision.n });
    if (failures.length) throw new AggregateError(failures, 'Runtime checks failed');
  } catch (e) {
    console.error(e.message.slice(0, 240));
    if (!page.isClosed()) await shot('failure');
    console.log(
      'state',
      (await page.locator('[role=alert]').allTextContents()).map((s) => s.slice(0, 180)),
    );
    throw e;
  } finally {
    await browser.close();
  }
}
try {
  await executeProof();
} finally {
  for (const fn of cleanup.reverse())
    try {
      await fn();
    } catch (error) {
      console.error('Cleanup failed', error.message);
      process.exitCode = 1;
    }
  execFileSync('chmod', ['-R', 'u+w', run]);
  rmSync(run, { recursive: true, force: true });
}
