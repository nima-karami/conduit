import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { c2AuthIfRunning } from '../../c2-auth.mjs';
import { C2 } from '../../c2-peer.mjs';
import { assert, finishScenario, makeLog, REPO, resolveHcBinary } from '../../harness.mjs';
import { assertOwnSession, hcEnv, stopHc, teardownNames } from '../../harness-server-teardown.mjs';
import { HC_VERSION } from '../../hc-pins.mjs';
import { until } from '../../helpers/conduit-mcp-helpers.mjs';

const require = createRequire(import.meta.url);
const hc = resolveHcBinary();
const log = makeLog('hc-core-crash-env');
const appVersion = require('../../../../package.json').version;
const size = { cols: 100, rows: 30 };
const agentId = 'crash-env-probe';
const marker = 'conduit-crash-env-probe';

async function runProfile(
  root,
  { NodeHcClient, killSupervisor, startCore, startSupervisor },
  explicitXdg,
) {
  const userData = join(root, 'profile');
  const names = teardownNames(userData, process.platform, tmpdir());
  const cwd = join(names.runtimeRoot, 'conduit-hc', HC_VERSION);
  let panes = 0;
  const config = join(root, 'user-config');
  const state = join(root, 'user-state');
  await Promise.all([cwd, config, state].map((dir) => mkdir(dir, { recursive: true })));
  const parent = Object.fromEntries(
    Object.entries(process.env).filter(
      ([key]) => !/^(XDG_(CONFIG|STATE)_HOME|CONDUIT_USER_XDG_.*)$/iu.test(key),
    ),
  );
  parent.E2E_CRASH_MARKER = marker;
  if (explicitXdg) {
    parent.XDG_CONFIG_HOME = config;
    parent.XDG_STATE_HOME = state;
  }
  assertOwnSession(names.hcSession, process.env.HC_SESSION);
  const env = hcEnv(parent, names);
  const probe = join(root, 'probe.cjs');
  writeFileSync(
    probe,
    `
    const fs = require('node:fs');
    const file = require('node:path').join(process.cwd(), 'probe.jsonl');
    function record(value) {
      fs.appendFileSync(file, JSON.stringify({ pid: process.pid, ...value }) + '\\n');
    }
    record({
      type: 'start',
      env: Object.fromEntries(
        ['XDG_CONFIG_HOME', 'XDG_STATE_HOME', 'E2E_CRASH_MARKER', 'TERM_PROGRAM']
          .map((key) => [key, process.env[key]])
      ),
      isolated: Object.values(process.env).some((value) => process.argv.slice(2).some((dir) => value.includes(dir))),
    });
    require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {
      record({ type: 'line', line });
    });
  `,
  );
  writeFileSync(
    join(userData, 'agents.json'),
    JSON.stringify([
      {
        id: agentId,
        label: 'Crash environment probe',
        command: process.execPath,
        args: [probe, names.hcConfigHome, names.hcStateHome],
        icon: 'terminal',
        color: 'green',
        cwdStrategy: 'workspaceFolder',
      },
    ]),
  );
  const client = new NodeHcClient({
    session: names.hcSession,
    env,
    log: (msg, error) => log(msg, String(error)),
  });
  let c2;
  const launchSupervisor = async () => {
    const result = await startSupervisor(
      {
        hcExe: hc,
        env,
        coreCwd: cwd,
        startCore: () => startCore(hc, names, env),
        connect: () => new NodeHcClient({ session: names.hcSession, env }),
      },
      {
        names,
        nodeExe: process.execPath,
        superviseJs: join(REPO, 'out', 'server', 'supervise.js'),
        userData,
        serverArgs: ['--e2e'],
      },
    );
    assert(result.ok, `supervisor start: ${JSON.stringify(result)}`);
  };
  let previousSecret;
  const connect = async () => {
    let auth;
    assert(
      await until(async () => {
        // The server binds before publishing its secret. On restart the old file survives until then.
        auth = c2AuthIfRunning(userData);
        if (auth === undefined || auth === previousSecret) return false;
        try {
          c2 = await C2.open(names.serverEndpoint);
          return true;
        } catch {
          return false;
        }
      }, 30_000),
      auth === undefined || auth === previousSecret
        ? 'server did not publish a fresh C2 secret'
        : 'server pipe did not accept a connection',
    );
    const hello = await c2.call('hello', { appVersion, generation: 1, auth });
    previousSecret = auth;
    const snapshot = await c2.call('events.subscribe');
    return { hello, snapshot };
  };
  const readRecords = (home) => {
    const file = join(home, 'probe.jsonl');
    if (!existsSync(file)) return [];
    return readFileSync(file, 'utf8')
      .split('\n')
      .slice(0, -1)
      .map((line) => JSON.parse(line));
  };
  const startProbe = async () => {
    const home = join(root, `pane-${++panes}`);
    await mkdir(home);
    const { sessionId } = await c2.call('sessions.create', { agentId, home });
    c2.notify('term.resize', { sessionId, ...size });
    const start = await c2.call('sessions.start', { sessionId });
    assert(start.ok && start.spawned, `probe start: ${JSON.stringify(start)}`);
    assert(await until(() => readRecords(home).length > 0, 20_000), 'probe did not start');
    const first = readRecords(home)[0];
    const paneEnv = first.env;
    assert(
      paneEnv.XDG_CONFIG_HOME === (explicitXdg ? config : ''),
      'pane XDG_CONFIG_HOME differs from the user value',
    );
    assert(
      paneEnv.XDG_STATE_HOME === (explicitXdg ? state : ''),
      'pane XDG_STATE_HOME differs from the user value',
    );
    assert(paneEnv.E2E_CRASH_MARKER === marker, 'pane lost the app marker');
    assert(paneEnv.TERM_PROGRAM === 'conduit', 'pane lost TERM_PROGRAM=conduit');
    assert(!first.isolated, 'pane received an isolated hc directory');
    log(`verified pane environment for ${sessionId} (pid ${first.pid})`);
    return { sessionId, home, ...start, pid: first.pid };
  };
  const assertLive = async (probe, line) => {
    const terminal = await client.call('terminal.get', { terminal: probe.target.terminal });
    assert(
      terminal.state === 'live' && terminal.pid === probe.pid,
      'original terminal or program was replaced',
    );
    assert(
      await until(async () => {
        c2.notify('term.input', {
          sessionId: probe.sessionId,
          generation: probe.generation,
          data: `${line}\r`,
        });
        return until(
          () =>
            readRecords(probe.home).some(
              (event) => event.type === 'line' && event.line === line && event.pid === probe.pid,
            ),
          1_000,
        );
      }, 20_000),
      'typing did not reach the original process through Conduit',
    );
    assert(
      readRecords(probe.home).filter((event) => event.type === 'start').length === 1,
      'probe was relaunched',
    );
  };
  try {
    const dial = () => new NodeHcClient({ session: names.hcSession, env });
    const kill = await killSupervisor({ connect: dial }, names);
    assert(
      !kill.ok && /hc connection/.test(kill.reason),
      `kill with no core: ${JSON.stringify(kill)}`,
    );
    const absent = dial();
    try {
      const started = await absent.call('server.status', {}).then(
        () => true,
        (error) => {
          if (error.reason === 'disconnected') return false;
          throw error;
        },
      );
      assert(!started, 'the restart action implicitly started a core before explicit start');
    } finally {
      absent.close();
    }
    await launchSupervisor();
    const original = await connect();
    const probe = await startProbe();
    await assertLive(probe, 'before-crash');
    const before = await client.call('server.status', {});
    assert(
      before.version === HC_VERSION && Number.isInteger(before.pid) && before.pid > 0,
      'unexpected core identity',
    );
    process.kill(before.pid, 'SIGKILL');
    let after;
    assert(
      await until(
        async () => {
          try {
            after = await client.call('server.status', {});
            return after.pid !== before.pid;
          } catch {
            return false;
          }
        },
        35_000,
        300,
      ),
      'holder did not restart the core on the isolated endpoint',
    );
    assert(after.version === HC_VERSION, 'holder restarted the wrong core version');
    log(`holder recovered core ${before.pid} → ${after.pid}`);
    await assertLive(probe, 'after-crash');
    const second = await startProbe();

    await c2.call('server.restart', { reason: 'user' });
    assert(await until(() => c2.closed, 20_000), 'old C2 connection remained open');
    assert(
      await until(async () => {
        try {
          return (
            (await client.call('terminal.get', { terminal: original.hello.supervisor.terminal }))
              .state !== 'live'
          );
        } catch (error) {
          if (error.kind === 'not_found') return true;
          throw error;
        }
      }, 20_000),
      'old supervisor did not exit',
    );
    await launchSupervisor();
    const replacement = await connect();
    assert(replacement.hello.pid !== original.hello.pid, 'server did not restart');
    for (const started of [probe, second]) {
      assert(
        await until(() => {
          const sessions =
            c2.events.filter((event) => event.type === 'sessions.changed').at(-1)?.data.sessions ??
            replacement.snapshot.sessions;
          const session = sessions.find((row) => row.id === started.sessionId);
          return session?.status === 'running' && session.runtime?.spawn === 'live';
        }, 20_000),
        'server did not reconcile the live pane',
      );
      c2.notify('term.resize', { sessionId: started.sessionId, ...size });
      const adopted = await c2.call('sessions.start', { sessionId: started.sessionId });
      assert(
        adopted.ok && !adopted.spawned && adopted.target.terminal === started.target.terminal,
        'server did not adopt the original terminal',
      );
      await assertLive({ ...started, generation: adopted.generation }, 'after-server-restart');
    }
    await startProbe();
  } catch (error) {
    const serverLog = join(userData, 'server.log');
    if (existsSync(serverLog)) log('server log tail', readFileSync(serverLog, 'utf8').slice(-6000));
    throw error;
  } finally {
    c2?.close();
    client.close();
    stopHc({
      exec: (bin, args, options) =>
        spawnSync(bin, args, { ...options, encoding: 'utf8', windowsHide: true }),
      bin: hc,
      names,
      inheritedEnv: process.env,
      log,
    });
  }
}

const root = await mkdtemp(join(tmpdir(), 'conduit-crash-env-'));
let code = 0;
try {
  const bundle = join(root, 'hc-client.cjs');
  await require('esbuild').build({
    stdin: {
      contents: `
        export { NodeHcClient } from './packages/workspace/hc-client/index.ts';
        export { killSupervisor } from './apps/desktop/main/terminal/hc-cli.ts';
        export { startCore } from './packages/runtime/hc-cli.ts';
        export { startSupervisor } from './packages/runtime/lifecycle/hc-supervisor.ts';
      `,
      resolveDir: REPO,
      loader: 'ts',
    },
    outfile: bundle,
    bundle: true,
    platform: 'node',
    format: 'cjs',
  });
  const runtime = require(bundle);
  await runProfile(join(root, 'with-xdg'), runtime, true);
  await runProfile(join(root, 'without-xdg'), runtime, false);
  log('PASS');
} catch (error) {
  code = error?.name === 'AssertionError' ? 1 : 2;
  log('FAIL', error?.stack || String(error));
} finally {
  await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
await finishScenario(code);
