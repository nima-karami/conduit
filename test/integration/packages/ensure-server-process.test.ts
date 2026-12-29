import { execFile, execFileSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { connect } from 'node:net';
import { homedir, tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { version } from '../../../package.json';
import { hcBinaryOf, hcClient, serverChildEnv } from '../../../packages/runtime/hc-cli';
import { HC_PINNED_VERSION } from '../../../packages/workspace/contracts/hc';
import type { InstanceNames } from '../../../packages/workspace/contracts/session-identity';
import { coreStartCwd, instanceNames } from '../../../packages/workspace/runtime/instance-names';
import { runtimeBinaryName } from '../../../packages/workspace/runtime/runtime-binary';
import { readServerSecret } from '../../../packages/workspace/runtime/server-secret';

// A real server and a real hc core: needs the vendored hc and a build (`node tools/build/esbuild.mjs`).
const repo = join(__dirname, '../../..');
const vendoredHc =
  process.env.CONDUIT_HC_BINARY ??
  join(repo, 'apps/desktop/packaging', 'vendor', 'hc', runtimeBinaryName('hc', 'linux'));
const mainJs = join(repo, 'out', 'server', 'main.js');
async function waitFor(check: () => Promise<boolean>, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) return true;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  return false;
}

function isGone(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return false;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ESRCH') return true;
    throw error;
  }
}

const missing = [vendoredHc, mainJs].filter((file) => !existsSync(file));
// A job that exists to run this (linux-native.yml) must fail without its prerequisites, not skip.
if (process.env.CONDUIT_REQUIRE_HC === '1' && missing.length > 0) {
  throw new Error(`Needs ${missing.join(' and ')}`);
}
const enabled = process.platform !== 'win32' && existsSync(vendoredHc);

const run = (args: string[]) =>
  new Promise<{ code: number; stdout: string; stderr: string }>((resolveRun) => {
    execFile(process.execPath, [mainJs, ...args], { timeout: 120_000 }, (error, stdout, stderr) => {
      const code = error && typeof error.code === 'number' ? error.code : error ? 1 : 0;
      resolveRun({ code, stdout, stderr });
    });
  });

function resultOf(stdout: string): Record<string, unknown> {
  const lines = stdout.split('\n').filter((l) => l.startsWith('CONDUIT_RESULT '));
  expect(lines).toHaveLength(1);
  return JSON.parse(lines[0].slice('CONDUIT_RESULT '.length)) as Record<string, unknown>;
}

/** One hello on its own socket: the server's pid, read from its own answer. */
function helloPid(endpoint: string, secret: string): Promise<number> {
  return new Promise((resolveHello, reject) => {
    const socket = connect(endpoint);
    let buffer = '';
    socket.on('connect', () =>
      socket.write(
        `${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'hello', params: { appVersion: version, generation: 1, auth: secret } })}\n`,
      ),
    );
    socket.on('data', (chunk) => {
      buffer += chunk.toString('utf8');
      const end = buffer.indexOf('\n');
      if (end < 0) return;
      socket.destroy();
      const reply = JSON.parse(buffer.slice(0, end)) as {
        result?: { pid?: number };
        error?: unknown;
      };
      if (typeof reply.result?.pid === 'number') resolveHello(reply.result.pid);
      else reject(new Error(`hello refused: ${JSON.stringify(reply)}`));
    });
    socket.on('error', reject);
  });
}

describe.skipIf(!enabled)('--ensure-server (real process)', () => {
  // Made in beforeAll: a skipped run never reaches afterAll, so a dir made here would leak.
  let dir = '';
  let names: InstanceNames;
  let env: Record<string, string>;
  let pid: number | undefined;

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'ensure-e2e-'));
    names = instanceNames(dir, 'linux', tmpdir());
    env = serverChildEnv(process.env, names);
  });

  afterAll(async () => {
    // Only the --stop-all path, then the pid this test captured; never a kill by name.
    await run(['--stop-all', '--user-data', dir]);
    // The server writes into dir until it exits, so removing it earlier fails with ENOTEMPTY.
    if (pid !== undefined) {
      const server = pid;
      const gone = () => waitFor(async () => isGone(server), 15_000);
      if (!(await gone())) {
        process.kill(server, 'SIGTERM');
        expect(await gone(), `server ${server} did not exit`).toBe(true);
      }
    }
    rmSync(dir, { recursive: true, force: true });
  }, 180_000);

  it('is isolated from the user own Conduit', () => {
    const own = instanceNames(
      join(process.env.XDG_CONFIG_HOME ?? join(homedir(), '.config'), 'conduit'),
      'linux',
      tmpdir(),
    );
    expect(names.instance).not.toBe(own.instance);
    expect(names.supervisorName).not.toBe(own.supervisorName);
  });

  it('brings a fresh userData up, idempotently, with one supervisor, then stops it', async () => {
    const hcDest = hcBinaryOf(undefined, names);
    mkdirSync(coreStartCwd(names.runtimeRoot, HC_PINNED_VERSION), { recursive: true });
    copyFileSync(vendoredHc, hcDest);
    chmodSync(hcDest, 0o755);

    const args = [
      '--ensure-server',
      '--user-data',
      dir,
      '--start',
      'plain',
      '--survives-logout',
      'yes',
    ];
    const first = await run(args);
    expect(first.code, first.stderr).toBe(0);
    // Recorded before any check that can fail, so teardown always knows which server to wait for.
    const secret = readServerSecret(dir);
    expect(secret).not.toBeNull();
    pid = await helloPid(names.serverEndpoint, secret ?? '');

    const up = resultOf(first.stdout);
    expect(up).toMatchObject({ ok: true, state: 'up', version });
    if (process.platform === 'linux') {
      // survivesLogout is measured after the start, so it must match this host's linger state.
      const linger = execFileSync(
        'loginctl',
        ['show-user', userInfo().username, '-p', 'Linger', '--value'],
        { encoding: 'utf8' },
      ).trim();
      expect(up.survivesLogout).toBe(linger === 'yes');
    } else {
      // No loginctl outside Linux, so the server reports the answer as unknown.
      expect(up).toMatchObject({ survivesLogout: false, survivesLogoutUnknown: true });
    }

    const second = await run(args);
    expect(second.code, second.stderr).toBe(0);
    expect(resultOf(second.stdout)).toMatchObject({ ok: true, state: 'up', version });
    expect(await helloPid(names.serverEndpoint, readServerSecret(dir) ?? '')).toBe(pid);

    const client = hcClient(names, env, () => undefined);
    try {
      const { terminals } = await client.call('terminal.list', {});
      const live = terminals.filter((t) => t.name === names.supervisorName && t.state === 'live');
      expect(live).toHaveLength(1);
    } finally {
      client.close();
    }

    // Going back to an older version: the engine and its supervisor end, a terminal goes on.
    const hc = hcClient(names, env, () => undefined);
    try {
      const agent = await hc.call('terminal.run', {
        argv: ['/bin/sh', '-c', 'exec sleep 600'],
        cwd: dir,
        env: {},
        name: 'stays',
        no_parent: true,
      });
      const back = await run(['--go-back', '--user-data', dir]);
      expect(back.code, back.stdout + back.stderr).toBe(0);
      expect(back.stdout).toContain('Your agents keep running.');
      await expect(helloPid(names.serverEndpoint, secret ?? '')).rejects.toThrow();
      const { terminals: left } = await hc.call('terminal.list', {});
      const live = left.filter((t) => t.state === 'live').map((t) => t.name);
      expect(live).toEqual(['stays']);
      await hc.call('terminal.kill', { terminal: agent.address });
    } finally {
      hc.close();
    }
    // The engine that --go-back ended wrote its last files; a new one must still come up.
    const third = await run(args);
    expect(third.code, third.stderr).toBe(0);
    pid = await helloPid(names.serverEndpoint, readServerSecret(dir) ?? '');

    const stop = await run(['--stop-all', '--user-data', dir]);
    expect(stop.code, stop.stderr).toBe(0);
    await expect(helloPid(names.serverEndpoint, readServerSecret(dir) ?? '')).rejects.toThrow();
    // A client never starts a core, so a refused call means the stop took it down. The core
    // closes its socket a moment after `hc server stop` returns, hence the poll.
    const refused = await waitFor(async () => {
      const after = hcClient(names, env, () => undefined);
      try {
        await after.call('terminal.list', {});
        return false;
      } catch {
        return true;
      } finally {
        after.close();
      }
    }, 15_000);
    expect(refused).toBe(true);
  }, 180_000);
});
