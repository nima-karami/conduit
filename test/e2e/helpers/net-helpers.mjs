import { execFile as execFileCallback, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { c2AuthIfRunning } from '../c2-auth.mjs';
import { C2 } from '../c2-peer.mjs';
import {
  assert,
  disownServer,
  makeLog,
  ownServer,
  profileDir,
  REPO,
  resolveHcBinary,
} from '../harness.mjs';
import { assertOwnSession, hcEnv, stopHc, teardownNames } from '../harness-server-teardown.mjs';
import { HC_VERSION } from '../hc-pins.mjs';
import { keepThroughHc } from '../keep-env.mjs';
import { currentTools, FAKE_AGENT, until } from './conduit-mcp-helpers.mjs';

// Standalone servers for scenarios, each in its own private hc session and temp userData (the same
// bring-up as server-standalone.e2e.mjs, which exports nothing to reuse).

const execFile = promisify(execFileCallback);
const log = makeLog('net');
// Absolute, as the app passes it: the supervisor's terminal gets the PATH hc rebuilds.
const HC = resolveHcBinary();
const APP_VERSION = JSON.parse(readFileSync(join(REPO, 'package.json'), 'utf8')).version;
export const ECHO_AGENT = 'e2e-echo';
const FAKE_AGENT_ID = 'e2e-fake-mcp';
// Raw mode, as fixtures/echo-probe.cjs: on Windows a line-mode stdin reader never learns of a
// ConPTY resize, so `size` would report the spawn size.
const ECHO_PROGRAM = String.raw`if(process.stdin.isTTY)process.stdin.setRawMode(true);process.stdout.write('E2E-READY\n');process.stdin.on('data',d=>{const s=d.toString().trim();if(s==='exit-23'){process.exitCode=23;process.stdin.destroy();process.stdout.write('E2E-EXITING\n')}else if(s==='size')process.stdout.write('SIZE:'+process.stdout.columns+'x'+process.stdout.rows+'\n');else if(s.startsWith('in:'))process.stdout.write('ECHO:'+s.split(/[\\/]/).at(-1)+'\n\x1b]9;9;'+s.slice(3)+'\x07');else process.stdout.write('ECHO:'+s+'\n')})`;

const runtimeState = (c2, snapshot) =>
  c2.events.filter((e) => e.type === 'runtime.changed').at(-1)?.data.state ??
  snapshot.runtime.state;

function writeAgents(userData, recordsDir, extraAgents, onlyExtra) {
  const fixtures = [
    {
      id: ECHO_AGENT,
      label: 'Echo',
      command: process.execPath,
      args: ['-e', ECHO_PROGRAM],
      icon: 'terminal',
      color: 'green',
      cwdStrategy: 'workspaceFolder',
    },
    {
      id: FAKE_AGENT_ID,
      label: 'Fake MCP',
      command: process.execPath,
      args: [FAKE_AGENT, '--records', recordsDir],
      icon: 'terminal',
      color: 'green',
      cwdStrategy: 'workspaceFolder',
    },
  ];
  writeFileSync(
    join(userData, 'agents.json'),
    JSON.stringify([...(onlyExtra ? [] : fixtures), ...extraAgents]),
  );
}

/** The app's connect: hello, logging, subscribe, a ready window and its panes. */
export async function attachApp(endpoint, userData, { previousSecret, sessionIds = [] } = {}) {
  for (let attempt = 0; attempt < 2; attempt++) {
    let c2;
    assert(
      await until(
        async () => {
          try {
            c2 = await C2.open(endpoint);
            return true;
          } catch {
            return false;
          }
        },
        30_000,
        250,
      ),
      'the server pipe never accepted a connection',
    );
    let authenticated = false;
    try {
      let secret;
      assert(
        await until(
          () => {
            secret = c2AuthIfRunning(userData);
            return secret !== undefined && secret !== previousSecret;
          },
          30_000,
          250,
        ),
        'the server secret never rotated',
      );
      const hello = await c2.call('hello', {
        appVersion: APP_VERSION,
        generation: 1,
        auth: secret,
      });
      await c2.call('server.setLogging', { logging: true, logLevel: 'debug' });
      const snapshot = await c2.call('events.subscribe');
      authenticated = true;
      await c2.call('ui.presence', {
        windows: [
          {
            windowId: 1,
            focused: true,
            ready: true,
            visibleSessionIds: sessionIds,
            ownedSessionIds: sessionIds,
          },
        ],
      });
      return { c2, hello, snapshot, secret };
    } catch (error) {
      c2.close();
      // A listening pipe can outlive the server whose secret was just replaced.
      if (
        attempt === 0 &&
        !authenticated &&
        error instanceof Error &&
        error.message.startsWith('auth required (')
      )
        continue;
      throw error;
    }
  }
}

/**
 * Starts one standalone server: temp userData/work/records, the echo and fake MCP agents, a
 * private hc session, the supervisor through `hc run`, and a C2 connection.
 * @param {string} label
 * @param {{ engineDirectory?: string, electronProfile?: boolean, serverEnv?: Record<string, string>, configure?: (paths: { work: string, userData: string, recordsDir: string }) => { agents: object[], env: Record<string, string>, onlyAgents?: boolean } }} [options]
 */
export async function startServer(
  label,
  {
    engineDirectory = join(REPO, 'out', 'server'),
    electronProfile = false,
    serverEnv = {},
    configure,
  } = {},
) {
  const version = await execFile(HC, ['--version'], { windowsHide: true });
  const versionText = `${version.stdout}${version.stderr}`;
  assert(versionText.includes(HC_VERSION), `expected hc ${HC_VERSION}, got ${versionText.trim()}`);
  const supervise = join(engineDirectory, 'supervise.js');
  assert(existsSync(supervise), 'out/server/supervise.js missing: run `npm run build` first');

  // Run-scoped, so that the runner finds the server of a scenario it had to kill.
  const directory = profileDir(electronProfile ? '' : `net-${label}`);
  const userData = electronProfile ? directory : join(directory, 'user-data');
  const work = join(directory, 'work');
  const recordsDir = join(directory, 'records');
  for (const d of [userData, work, recordsDir]) mkdirSync(d, { recursive: true });
  let setup;
  try {
    setup = configure?.({ work, userData, recordsDir });
    writeAgents(userData, recordsDir, setup?.agents ?? [], setup?.onlyAgents);
  } catch (error) {
    await rm(directory, { recursive: true, force: true });
    throw error;
  }
  const names = teardownNames(userData, process.platform, tmpdir());
  assertOwnSession(names.hcSession, process.env.HC_SESSION);
  // coreStartEnv with isolation: the user's XDG captured for the sessions, ours for hc.
  const env = keepThroughHc({
    ...hcEnv(process.env, names),
    CONDUIT_USER_XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME ?? '',
    CONDUIT_USER_XDG_STATE_HOME: process.env.XDG_STATE_HOME ?? '',
    CONDUIT_USER_XDG_CAPTURED: '1',
    ...serverEnv,
    ...setup?.env,
  });
  const coreCwd = join(userData, 'runtime', 'conduit-hc', HC_VERSION);
  mkdirSync(coreCwd, { recursive: true });

  let c2;
  let stopped;
  const stopOne = () =>
    (stopped ??= (async () => {
      c2?.close();
      try {
        stopHc({
          exec: (bin, args, o) =>
            spawnSync(bin, args, { ...o, encoding: 'utf8', windowsHide: true }),
          bin: HC,
          names,
          inheritedEnv: process.env,
          log,
        });
      } finally {
        await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
      }
      disownServer(userData);
    })());

  const hcOptions = { env, windowsHide: true, timeout: 20_000, cwd: coreCwd };
  const startSupervisor = async () => {
    // A CLI run would implicitly start hc with the login env, dropping fixture overrides.
    await execFile(HC, ['server', 'start'], hcOptions);
    return execFile(
      HC,
      [
        'run',
        '--bg',
        '--no-parent',
        '--name',
        names.supervisorName,
        '--label',
        'conduit.role=server',
        '--label',
        `conduit.instance=${names.instance}`,
        '--',
        process.execPath,
        supervise,
        '--user-data',
        userData,
        '--e2e',
        '--hc',
        HC,
      ],
      hcOptions,
    );
  };

  ownServer(userData);
  try {
    await startSupervisor();
    const app = await attachApp(names.serverEndpoint, userData);
    c2 = app.c2;
    let secret = app.secret;
    let supervisor = app.hello.supervisor?.terminal;
    assert(
      app.hello.supervisor?.name === names.supervisorName,
      `hello.supervisor (${label}): ${JSON.stringify(app.hello)}`,
    );
    assert(
      await until(() => runtimeState(app.c2, app.snapshot) === 'ready', 30_000),
      `runtime never ready (${label}): ${runtimeState(app.c2, app.snapshot)}`,
    );
    const server = {
      label,
      version: app.hello.serverVersion,
      userData,
      work,
      names,
      c2,
      recordsDir,
      stop: stopOne,
      restart: async (afterStop, reason = 'user') => {
        const old = server.c2;
        await old.call('server.restart', { reason }).catch((error) => {
          if (!old.closed) throw error;
        });
        assert(await until(() => old.closed, 15_000), 'server did not close');
        assert(
          await until(async () => {
            const result = await execFile(HC, ['get', names.supervisorName, '--json'], {
              env,
              windowsHide: true,
              timeout: 5_000,
            });
            return JSON.parse(result.stdout).state !== 'live';
          }, 15_000),
          'supervisor did not stop',
        );
        await afterStop?.();
        await startSupervisor();
        const next = await attachApp(names.serverEndpoint, userData, {
          previousSecret: secret,
        });
        secret = next.secret;
        c2 = next.c2;
        server.c2 = c2;
        const replacement = next.hello.supervisor;
        assert(
          replacement?.name === names.supervisorName &&
            typeof replacement.terminal === 'string' &&
            replacement.terminal !== supervisor,
          `supervisor did not change (${label}): ${supervisor} → ${JSON.stringify(replacement)}`,
        );
        supervisor = replacement.terminal;
        assert(
          await until(() => runtimeState(c2, next.snapshot) === 'ready', 15_000),
          'runtime did not recover',
        );
      },
    };
    return server;
  } catch (error) {
    await stopOne();
    throw error;
  }
}

const SIZE = { cols: 100, rows: 30 };

/** One fake MCP agent session on a server, READY with Conduit's tools. */
export async function startAgent(server, roots = [], name) {
  const { sessionId } = await server.c2.call('sessions.create', {
    agentId: FAKE_AGENT_ID,
    home: server.work,
    roots,
    name,
  });
  server.c2.notify('term.resize', { sessionId, ...SIZE });
  const started = await server.c2.call('sessions.start', { sessionId });
  assert(started.ok, `fake start on ${server.label}: ${JSON.stringify(started)}`);
  assert(
    await until(() => agentTools(server, sessionId).includes('send_message'), 15_000),
    `fake agent on ${server.label} never READY`,
  );
  return { sessionId, generation: started.generation };
}

/** The agent's current tool list, as `toolsSeen` for a scenario's own records. */
export const agentTools = (server, sessionId) =>
  currentTools((kind) => agentRecords(server, sessionId, kind));

export function agentRecords(server, sessionId, kind) {
  const file = join(server.recordsDir, `${sessionId}.jsonl`);
  if (!existsSync(file)) return [];
  const lines = readFileSync(file, 'utf8').split('\n');
  lines.pop();
  return lines.map((l) => JSON.parse(l)).filter((r) => kind === undefined || r.kind === kind);
}

/** Types a call into the fake agent. A caller may wait only for dispatch to simulate an unseen result. */
export async function callTool(
  server,
  agent,
  tool,
  args,
  { clearDraft = false, waitForResult = true } = {},
) {
  const records = (kind) => agentRecords(server, agent.recordId ?? agent.sessionId, kind);
  const before = records('CALL').length;
  const type = () => {
    const lines = records('INPUT').length;
    server.c2.notify('term.input', {
      sessionId: agent.sessionId,
      generation: agent.generation,
      data: `${clearDraft ? '\x03' : ''}call ${tool} ${JSON.stringify(args)}\r`,
    });
    return lines;
  };
  let typed = type();
  let call;
  const called = await until(() => {
    call = records('CALL')
      .slice(before)
      .find((r) => r.tool === tool);
    // Conduit typed its notice into the prompt at the same moment, and both went as one line.
    const mixed = records('INPUT')
      .slice(typed)
      .some(({ line }) => line.startsWith('[conduit]') && line.includes(`call ${tool} `));
    if (mixed) typed = type();
    return call !== undefined;
  }, 15_000);
  const last = () => JSON.stringify(records('INPUT').slice(-3));
  assert(called, called || `no ${tool} call on ${server.label}; last lines typed: ${last()}`);
  if (!waitForResult) return;
  let result;
  assert(
    await until(() => {
      result = records('RESULT').find((r) => r.id === call.id);
      return result !== undefined;
    }, 15_000),
    `no ${tool} result on ${server.label}`,
  );
  return result.result;
}
