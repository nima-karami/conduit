import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { createLogFile, type LogFile } from '@conduit/node-support/log-file';
import { recordCrashes } from '@conduit/node-support/record-crashes';
import type { LogRecord } from '@conduit/protocol/log-record';
import {
  directStopAll,
  hcBinaryOf,
  hcClient,
  serverChildEnv,
  startCore,
  stopCore,
} from '@conduit/runtime/hc-cli';
import { stopAll } from '@conduit/runtime/lifecycle/stop-all';
import { noteStoppedAll } from '@conduit/runtime/lifecycle/stopped-all';
import { SHIM_LEAF } from '@conduit/workspace/conduit-mcp/install-entries';
import type { InstanceNames } from '@conduit/workspace/contracts/session-identity';
import { instanceNames } from '@conduit/workspace/instance-names';
import { hcDetail } from '@conduit/workspace/logging';
import { runtimeBinaryName } from '@conduit/workspace/runtime-binary';
import { readServerSecret } from '@conduit/workspace/server-secret';
import { version } from '../../package.json';
import { createClaudeIdentityAdapter } from './agent-identity/claude';
import { createCodexIdentityAdapter } from './agent-identity/codex';
import { readOffer } from './cli/release-offer';
import { compose } from './compose';
import { argValue, requireUserData } from './lifecycle/cli-args';
import { parseEnsureArgs } from './lifecycle/ensure-args';
import { oneShot, runEnsureServerMain, supervisorLive } from './lifecycle/ensure-server';
import { goBack } from './lifecycle/go-back';
import { writeServerSecret } from './lifecycle/server-secret';
import type { ShellCore } from './lifecycle/shell';
import { backUpState, restoreState } from './lifecycle/state-backup';
import type { PreviousShim } from './mcp/install';
import { createServices, type Services } from './services';
import { PipeTransport, type RpcHandler } from './transport/pipe';
import { createEventTap, startTrayChannel, type TrayProc } from './tray-channel';

export interface MainDependencies {
  /** Keeps the native IPC transport usable when exercising services for another OS. */
  platform?: NodeJS.Platform;
  core?: ShellCore;
  directFallback?: () => Promise<number>;
  exit?: (code: number) => Promise<void> | void;
  /** The supervisor's IPC. Defaults to this process when it runs the real services (spec C8a). */
  trayProc?: TrayProc | null;
}

export async function runServer(
  args: string[],
  dependencies: MainDependencies = {},
): Promise<{
  code?: number;
  transport?: PipeTransport;
  close?(): Promise<void>;
}> {
  // Headless ensure (plan slice 3): no listen and no secret write in this process; it asks the
  // server it starts to do that.
  if (args.includes('--ensure-server')) {
    const parsed = parseEnsureArgs(args);
    if (!parsed.ok) {
      process.stderr.write(`${parsed.error}\n`);
      return { code: 2 };
    }
    return {
      code: await runEnsureServerMain(parsed.args, {
        version,
        stdout: process.stdout,
        stderr: process.stderr,
      }),
    };
  }
  // Another machine may still run a version that reaches this one over SSH. Without this it would
  // start a server on its ssh channel; its dialer reads this line and says the link was refused.
  if (args.includes('--link-stdio')) {
    process.stderr.write('conduit-bridge: refused\n');
    return { code: 3 };
  }
  const userData = requireUserData(args);
  const serverVersion =
    args.includes('--e2e') && !argValue(args, '--shim-dir')
      ? argValue(args, '--e2e-app-version') || version
      : version;
  const platform = process.platform === 'win32' ? 'win32' : 'posix';
  const names = instanceNames(userData, process.platform, tmpdir());
  const hcEnv = serverChildEnv(process.env, names);
  const hcBin = hcBinaryOf(argValue(args, '--hc'), names);
  if (args.includes('--stop-all')) {
    const result = await stopAll({
      endpoint: names.serverEndpoint,
      version,
      // The running server wrote this file at its start. Without it the stop is refused with
      // 'auth required' and reports failure; it never falls back to hc.
      auth: readServerSecret(userData) ?? undefined,
      directFallback:
        dependencies.directFallback ??
        (() => {
          noteStoppedAll(userData);
          return directStopAll(
            hcClient(names, hcEnv, (m) => process.stderr.write(`${m}\n`)),
            names,
            () => stopCore(hcBin, hcEnv),
          );
        }),
    });
    if (!result.ok) process.stderr.write(`${result.reason}\n`);
    return { code: result.ok ? 0 : 1 };
  }
  if (args.includes('--go-back')) {
    const secret = readServerSecret(userData);
    const ask = (method?: 'server.restart') =>
      oneShot(names.serverEndpoint, secret ?? '', version, method);
    const result = await goBack({
      hello: async () => (secret === null ? null : (await ask()).hello),
      restart: async () => (await ask('server.restart')).error,
      supervisorLive: () =>
        supervisorLive(names.supervisorName, () =>
          hcClient(names, hcEnv, (line) => process.stderr.write(`${line}\n`)),
        ),
      restore: () => restoreState(userData),
      sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
      now: Date.now,
    });
    process.stdout.write(`${result.lines.join('\n')}\n`);
    return { code: result.ok ? 0 : 1 };
  }
  const form = argValue(args, '--form') === 'full' ? 'full' : 'lite';
  const liteManifest =
    form === 'lite' && process.env.CONDUIT_E2E === '1'
      ? process.env.CONDUIT_E2E_LITE_MANIFEST
      : undefined;
  const liteOffer = liteManifest
    ? readOffer(readFileSync(liteManifest, 'utf8'), {
        current: serverVersion,
        platform: `${dependencies.platform ?? process.platform}-${process.arch}`,
      })
    : null;
  let logError = (error: unknown) => console.error(error);
  const transport = new PipeTransport(names.serverEndpoint, platform, (error) => logError(error));
  let handle: RpcHandler = async () => {
    throw new Error('Server composition pending');
  };
  if (!(await transport.listen((request, peer) => handle(request, peer)))) return { code: 0 };
  const logPath = path.join(userData, 'server.log');
  // Made by the winner only: making it rolls and deletes files.
  const logFile = createLogFile({
    path: logPath,
    source: { service: 'conduit-server', version: serverVersion, instance: randomUUID() },
    onFailure: (error) => console.error('server.log failed', error),
  });
  let composed: ReturnType<typeof compose> | undefined;
  // Until compose has the settings, records are written at the default, which is on.
  const record = (r: LogRecord) => {
    if (composed) composed.record(r.level, r.scope, r.msg, r.data);
    else logFile.write(r);
  };
  const stopRecording = recordCrashes(record);
  try {
    // Only the winner writes: a second start that loses the bind must not replace the live secret.
    // Before compose, so no hello is answered until the secret is on disk.
    const secret = writeServerSecret(userData);
    let backup: unknown = null;
    try {
      backup = backUpState(userData, serverVersion);
    } catch (error) {
      // Working on matters more than the way back, and the person can't do anything about it here.
      backup = error;
    }
    const supervisorTerminal = argValue(args, '--supervisor-terminal');
    const trayProc =
      dependencies.trayProc === undefined
        ? dependencies.core
          ? null
          : process
        : dependencies.trayProc;
    const tapped = trayProc ? createEventTap(transport.emit) : null;
    if (tapped) transport.emit = tapped.emit;
    let services: Services | undefined;
    if (!dependencies.core) {
      const previousExe = argValue(args, '--previous-exe');
      const previousShim = argValue(args, '--previous-shim');
      services = createServerServices({
        form,
        ...(liteManifest ? { liteOffer: () => liteOffer } : {}),
        platform: dependencies.platform ?? process.platform,
        userData,
        names,
        logPath,
        logFile,
        appVersion: serverVersion,
        e2e: args.includes('--e2e'),
        shimDir: argValue(args, '--shim-dir'),
        previousShims:
          previousExe && previousShim ? [{ execPath: previousExe, shimPath: previousShim }] : [],
        hcEnv,
        hcBin,
        transport,
        shell: () => composed,
      });
    }
    const core = dependencies.core ?? services?.core;
    if (!core) throw new Error('Server core composition failed');
    // At a normal stop, so that counts of repeated errors aren't lost.
    const closeLog = () => {
      stopRecording();
      if (shell.logging.logging && shell.logging.logLevel !== 'off') logFile.close();
    };
    const shell = compose({
      transport,
      core,
      ...(services
        ? {
            dispatch: services.dispatch,
            disconnected: services.disconnected,
            connected: services.connected,
          }
        : {}),
      version: serverVersion,
      instance: names.instance,
      logPath,
      secret,
      ...(supervisorTerminal
        ? { supervisor: { name: names.supervisorName, terminal: supervisorTerminal } }
        : {}),
      writeLog: logFile.write,
      exit: async (code) => {
        shell.lifecycle.dispose();
        try {
          await services?.close();
          await transport.close();
        } catch (error) {
          logError(error);
        } finally {
          closeLog();
          // A handle a service left open must not keep a stopped server alive; the supervisor waits on it.
          if (dependencies.exit) await dependencies.exit(code);
          else process.exit(code);
        }
      },
    });
    composed = shell;
    handle = shell.handle;
    logError = (error) => shell.log('error', 'server error', { error });
    shell.log('info', 'server listening');
    if (backup instanceof Error) shell.log('error', 'state not backed up', { error: backup });
    else if (backup) shell.log('info', 'state backed up for this version');
    shell.lifecycle.start();
    const channel =
      trayProc && tapped
        ? startTrayChannel({
            proc: trayProc,
            tap: tapped.tap,
            seed: () => {
              const snap = core.snapshot();
              return {
                sessions: snap.sessions,
                needs: {
                  openRequests: snap.mcp.requests.open,
                  waitingAsks: snap.mcp.waitingAsks,
                  awaitingApproval: snap.mcp.awaitingApproval,
                  attention: snap.mcp.attention,
                  quiet: snap.mcp.quiet,
                },
                health: shell.lifecycle.runtime.state,
              };
            },
            stopAll: shell.stopAll,
            log: () => shell.log('warn', 'tray channel send failed'),
          })
        : null;
    channel?.ready();
    return {
      transport,
      close: async () => {
        channel?.dispose();
        shell.lifecycle.dispose();
        await services?.close();
        await transport.close();
        closeLog();
      },
    };
  } catch (error) {
    record({
      ts: Date.now(),
      level: 'error',
      scope: 'server',
      msg: 'start failed',
      data: { error },
    });
    stopRecording();
    // The open pipe would keep this process alive, refusing every call, and nothing would start another.
    await transport.close();
    throw error;
  }
}

/** The real services over our hc core; tests pass a ShellCore instead. */
function createServerServices(o: {
  platform: NodeJS.Platform;
  userData: string;
  names: InstanceNames;
  logPath: string;
  logFile: LogFile;
  appVersion: string;
  e2e: boolean;
  form: 'full' | 'lite';
  liteOffer?: Parameters<typeof createServices>[0]['liteOffer'];
  shimDir?: string;
  previousShims: readonly PreviousShim[];
  hcEnv: Record<string, string>;
  hcBin: string;
  transport: PipeTransport;
  /** Undefined while the services are being built, before compose exists. */
  shell: () => ReturnType<typeof compose> | undefined;
}): Services {
  const at =
    (level: 'debug' | 'info' | 'warn' | 'error') =>
    (scope: string, msg: string, data?: Record<string, unknown>) => {
      const shell = o.shell();
      // Load-time warnings come before compose and its logging settings: written at the default.
      if (shell) shell.record(level, scope, msg, data);
      else o.logFile.write({ ts: Date.now(), level, scope, msg, ...(data ? { data } : {}) });
    };
  const log = { debug: at('debug'), info: at('info'), warn: at('warn'), error: at('error') };
  const runtimeDir = o.platform === 'win32' ? undefined : process.env.XDG_RUNTIME_DIR;
  const rendezvousDir = runtimeDir
    ? path.join(runtimeDir, `conduit-${o.names.instance}`, 'codex')
    : path.join(o.userData, 'run', 'codex');
  return createServices({
    form: o.form,
    ...(o.liteOffer ? { liteOffer: o.liteOffer } : {}),
    identityAdapters: (feed) => [
      createClaudeIdentityAdapter({
        subscribeHooks: feed.subscribe,
        onError: (error) => log.warn('claude-identity', 'identity adapter error', { error }),
      }),
      createCodexIdentityAdapter({ rendezvousDir }),
    ],
    userData: o.userData,
    names: o.names,
    platform: o.platform,
    e2e: o.e2e,
    appVersion: o.appVersion,
    logPath: o.logPath,
    env: process.env,
    homeDir: homedir(),
    hc: hcClient(o.names, o.hcEnv, (m) => log.warn('hc', 'hc warning', hcDetail(m))),
    startCore: () => startCore(o.hcBin, o.names, o.hcEnv),
    packaged: o.shimDir !== undefined,
    serverDir: __dirname,
    previousShims: o.previousShims,
    shim: o.shimDir
      ? {
          execPath: path.join(o.shimDir, runtimeBinaryName('node', o.platform)),
          shimPath: path.join(o.shimDir, SHIM_LEAF),
        }
      : {
          execPath: process.execPath,
          shimPath: path.join(
            __dirname,
            '..',
            '..',
            'apps/engine/resources',
            'conduit-mcp',
            SHIM_LEAF,
          ),
        },
    emit: o.transport.emit,
    emitTo: o.transport.emitTo,
    stopping: () => o.shell()?.lifecycle.stopping ?? false,
    onHealth: (health) => {
      const shell = o.shell();
      if (shell) shell.lifecycle.runtime = health;
      o.transport.emit('runtime.changed', health);
    },
    log,
  });
}

if (require.main === module) {
  void runServer(process.argv.slice(2))
    .then((result) => {
      if (result.code !== undefined) process.exitCode = result.code;
    })
    .catch((error: unknown) => {
      // A handle that the failed start left open must not keep it alive: the supervisor waits for its end.
      process.stderr.write(`${String(error)}\n`, () => process.exit(1));
    });
}
