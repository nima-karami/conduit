import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { c2AuthIfRunning } from './c2-auth.mjs';
import { C2 } from './c2-peer.mjs';
import { until } from './conduit-mcp-helpers.mjs';
import { assert, finishScenario, makeLog, phase, REPO } from './harness.mjs';
import {
  listProfileProcs,
  profileLeftovers,
  stopAllViaServer,
  teardownNames,
} from './harness-server-teardown.mjs';
import { HC_VERSION } from './hc-pins.mjs';
import { linkView, startServer } from './net-helpers.mjs';

// B is this host. Linux tests the pinned push path and macOS tests real downloads, since a Mac
// controller cannot push its re-signed binaries (macOS linked-machine plan, Settled decision 5).
// Windows is skipped: fake-ssh runs the sh scripts through the local shell, and under cmd.exe they
// hit its 8191-character limit (remote-scripts.ts, measured). Pending a Windows box.

const log = makeLog('net-ssh-bootstrap');
const WAIT_MS = 60_000;
const APP_VERSION = JSON.parse(readFileSync(join(REPO, 'package.json'), 'utf8')).version;
const FAKE_SSH = join(REPO, 'test', 'e2e', 'fixtures', 'fake-ssh.cjs');
const ENV_KEYS = [
  'CONDUIT_SSH_PATH',
  'CONDUIT_E2E_SSH_ARGS_PREFIX',
  'CONDUIT_E2E_NO_DOWNLOAD',
  'CONDUIT_NODE_BINARY',
  'FAKE_SSH_HOME',
  'SSH_CONNECTION',
  'XDG_CONFIG_HOME',
];

async function eventually(what, check) {
  assert(await until(check, WAIT_MS), `timed out waiting for: ${what}`);
}

/** B answers C2 hello with its own secret: the server the bootstrap's ensure started is up. */
async function helloAnswers(endpoint, userData) {
  const auth = c2AuthIfRunning(userData);
  if (auth === undefined) return false;
  let c2;
  try {
    c2 = await C2.open(endpoint);
    await c2.call('hello', { appVersion: APP_VERSION, generation: 1, auth });
    return true;
  } catch {
    return false;
  } finally {
    c2?.close();
  }
}

async function stopRemote(remoteUserData, remote, scenarioFailed) {
  const stopped = await stopAllViaServer({
    endpoint: remote.serverEndpoint,
    appVersion: APP_VERSION,
    auth: c2AuthIfRunning(remoteUserData),
  });
  let leftovers;
  const clear = await until(() => {
    leftovers = profileLeftovers(listProfileProcs(remoteUserData, remote), remoteUserData, remote);
    return leftovers.length === 0;
  }, 15_000);
  const stoppedOk =
    stopped.outcome === 'stopped' || (scenarioFailed && stopped.outcome === 'no-server');
  assert(
    stoppedOk && clear,
    `B teardown: ${JSON.stringify(stopped)}, leftover pids: ${leftovers.map((p) => p.ProcessId).join(', ')}`,
  );
}

async function run() {
  const mac = process.platform === 'darwin';
  // A short home covers the /tmp symlink and leaves room for the Unix socket names.
  const root = mkdtempSync(mac ? '/tmp/cdt-' : join(tmpdir(), 'bootstrap-xdg-'));
  const remoteUserData = mac
    ? join(root, 'Library', 'Application Support', 'conduit')
    : join(root, 'conduit');
  const saved = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
  let a;
  let remote;
  let scenarioFailed = false;
  const cleanupErrors = [];
  try {
    process.env.CONDUIT_SSH_PATH = process.execPath;
    process.env.CONDUIT_E2E_SSH_ARGS_PREFIX = JSON.stringify([FAKE_SSH]);
    if (mac) {
      delete process.env.CONDUIT_E2E_NO_DOWNLOAD;
      process.env.FAKE_SSH_HOME = root;
      // hc should start directly as it would in an SSH session.
      process.env.SSH_CONNECTION = '127.0.0.1 12345 127.0.0.1 22';
    } else {
      process.env.CONDUIT_E2E_NO_DOWNLOAD = '1';
      // The push must match the pin's binSha256.
      process.env.CONDUIT_NODE_BINARY = join(REPO, 'build', 'vendor', 'node', 'node');
      process.env.XDG_CONFIG_HOME = root;
    }
    a = await startServer('a');
    remote = teardownNames(
      remoteUserData,
      process.platform,
      tmpdir(),
      mac ? { home: root } : undefined,
    );
    phase('1. a fresh remote: bootstrap installs, starts, and links');
    const first = await a.c2.call('link.sshBootstrap', { target: 'fake' });
    assert(first?.ok === true, `bootstrap: ${JSON.stringify(first)}`);
    assert(
      first.summary.installed === true && first.summary.reused === false,
      `first run summary: ${JSON.stringify(first.summary)}`,
    );
    const appDir = join(remoteUserData, 'runtime', APP_VERSION);
    assert(existsSync(join(appDir, 'node')), 'B has no node under runtime/<version>');
    assert(existsSync(join(appDir, 'server', 'main.js')), 'B has no server main.js');
    if (mac) {
      const hcRoot = join(remoteUserData, 'runtime', 'conduit-hc');
      for (const binary of [join(appDir, 'node'), join(hcRoot, HC_VERSION, 'conduit-hc')]) {
        const attrs = execFileSync('xattr', [binary], { encoding: 'utf8' }).split(/\r?\n/);
        assert(!attrs.includes('com.apple.quarantine'), `B's ${binary} is quarantined`);
      }
    }
    await eventually('B server answers hello with its secret', () =>
      helloAnswers(remote.serverEndpoint, remoteUserData),
    );
    await eventually('A up to B over ssh', async () => {
      const view = await linkView(a.c2, first.machineId);
      return view?.state === 'up' && view.transport === 'ssh';
    });

    phase('2. a second bootstrap attaches: nothing reinstalled');
    const second = await a.c2.call('link.sshBootstrap', { target: 'fake' });
    assert(second?.ok === true, `second bootstrap: ${JSON.stringify(second)}`);
    assert(
      second.summary.reused === true && second.summary.installed === false,
      `second run summary: ${JSON.stringify(second.summary)}`,
    );
    assert(second.machineId === first.machineId, 'second bootstrap linked a different machine');

    phase('3. reconnect after the saved runtime is collected');
    const collected = join(remoteUserData, 'runtime', '0.0.0-collected');
    const stale = {
      ...first.ssh,
      node: join(collected, 'node'),
      mainJs: join(collected, 'server', 'main.js'),
    };
    mkdirSync(collected);
    symlinkSync(first.ssh.node, stale.node);
    symlinkSync(join(appDir, 'server'), join(collected, 'server'), 'dir');
    const repinned = await a.c2.call('link.sshAdd', { ssh: stale });
    assert(
      repinned?.ok === true && repinned.machineId === first.machineId,
      'could not pin the old runtime',
    );
    const disconnected = await a.c2.call('machines.disconnect', { machine: first.machineId });
    assert(disconnected?.ok === true, `disconnect: ${JSON.stringify(disconnected)}`);
    rmSync(collected, { recursive: true });

    const reconnected = await a.c2.call('machines.connect', { machine: first.machineId });
    assert(
      reconnected?.ok === true &&
        reconnected.value.installed === false &&
        reconnected.value.upgraded === false,
      `reconnect: ${JSON.stringify(reconnected)}`,
    );
    const links = JSON.parse(readFileSync(join(a.userData, 'network', 'links.json'), 'utf8')).links;
    const savedLink = links.find((entry) => entry.machineId === first.machineId);
    assert(
      savedLink?.ssh?.mainJs === first.ssh.mainJs,
      'reconnect did not persist the live runtime',
    );
  } catch (error) {
    scenarioFailed = true;
    if (a) {
      const file = join(a.userData, 'server.log');
      if (existsSync(file)) log('a server.log tail:\n', readFileSync(file, 'utf8').slice(-8000));
    }
    throw error;
  } finally {
    if (remote) {
      try {
        await stopRemote(remoteUserData, remote, scenarioFailed);
      } catch (error) {
        cleanupErrors.push(error);
      }
    }
    for (const key of ENV_KEYS) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
    try {
      await a?.stop();
    } catch (error) {
      cleanupErrors.push(error);
    }
    try {
      rmSync(root, { recursive: true, force: true });
    } catch (error) {
      cleanupErrors.push(error);
    }
    for (const error of cleanupErrors) log('cleanup failed:', error?.message ?? String(error));
  }
  if (cleanupErrors.length > 0)
    throw new AggregateError(cleanupErrors, 'SSH bootstrap cleanup failed');
}

if (process.platform === 'win32') {
  log('SKIP: the Windows remote path is pending a Windows box (remote-scripts.ts, cmd.exe limit)');
  await finishScenario(0);
} else {
  let code = 0;
  try {
    await run();
    log('PASS ✓');
  } catch (error) {
    code = error?.name === 'AssertionError' ? 1 : 2;
    log('FAIL ✗', error?.stack || error?.message || String(error));
  }
  await finishScenario(code);
}
