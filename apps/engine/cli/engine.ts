import { readFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { hcClient, serverChildEnv, startCore } from '@conduit/runtime/hc-cli';
import { startSupervisor } from '@conduit/runtime/lifecycle/hc-supervisor';
import {
  CURRENT_SHIM_GENERATION,
  intact,
  prepareRuntime,
  shimDirName,
} from '@conduit/runtime/runtime-dir/prepare';
import { HC_PINNED_VERSION } from '@conduit/workspace/contracts/hc';
import {
  SERVER_PROTOCOL_GENERATION,
  type ServerMethods,
} from '@conduit/workspace/contracts/server-protocol';
import { versionOrder } from '@conduit/workspace/contracts/version-order';
import { HcRpcError } from '@conduit/workspace/hc-client';
import { coreStartCwd, instanceNames } from '@conduit/workspace/instance-names';
import { version } from '../../../package.json';
import { runEnsureServer } from '../lifecycle/ensure-server';
import { createPipe } from './pipe';
export function profile() {
  const base =
    process.platform === 'win32'
      ? process.env.APPDATA
      : process.platform === 'darwin'
        ? join(homedir(), 'Library', 'Application Support')
        : process.env.XDG_CONFIG_HOME || join(homedir(), '.config');
  if (!base) throw Error('No application data directory.');
  return join(base, 'conduit');
}
type Hello = ServerMethods['hello']['result'];
export function checkEngine(live: Hello, target = version) {
  if (live.form !== 'lite')
    throw Error('Conduit Desktop is already here. Sign in there to connect this machine.');
  checkVersion(live.serverVersion, target, live.generation);
}
export function checkVersion(
  current: string,
  target = version,
  generation = SERVER_PROTOCOL_GENERATION,
) {
  if (
    versionOrder(
      { version: current, generation },
      { version: target, generation: SERVER_PROTOCOL_GENERATION },
    ) === 'appNewer'
  )
    throw Error(
      'Cannot downgrade Conduit. Run the installer again to reinstall the newer version or install a later one.',
    );
}
export async function runtimeIntact(userData: string, target: string) {
  const root = join(userData, 'runtime');
  return (
    (await intact(join(root, target))) &&
    (await intact(coreStartCwd(root, HC_PINNED_VERSION))) &&
    (await intact(join(root, shimDirName(CURRENT_SHIM_GENERATION))))
  );
}
type ProfileMode = 'command' | 'install' | 'use-lite';
export async function checkProfile(
  dir: string,
  target = version,
  mode: ProfileMode = 'command',
  live = false,
) {
  let desktop = false;
  let damaged = false;
  for (const file of ['profile-version', 'server-version']) {
    const data = await readFile(join(dir, file), 'utf8').catch((error) => {
      if (error.code === 'ENOENT') return null;
      if (error.code === 'EACCES') return '';
      throw error;
    });
    if (data === null) continue;
    let saved: unknown;
    try {
      saved = JSON.parse(data);
    } catch {
      saved = null;
    }
    if (saved && typeof saved === 'object' && 'form' in saved && saved.form === 'full')
      desktop = true;
    if (
      !saved ||
      typeof saved !== 'object' ||
      !('version' in saved) ||
      typeof saved.version !== 'string' ||
      !/^\d+\.\d+\.\d+(?:-[A-Za-z0-9.-]+)?$/.test(saved.version)
    ) {
      if (file === 'profile-version') {
        damaged = true;
        continue;
      }
      if (mode !== 'command' && !live) continue;
      throw Error('Invalid server-version. Stop Conduit and run the installer again.');
    }
    checkVersion(saved.version, target);
    if (
      file === 'profile-version' &&
      (!('form' in saved) || (saved.form !== 'lite' && saved.form !== 'full'))
    )
      damaged = true;
  }
  if (desktop && mode !== 'use-lite')
    throw Error(
      'This profile belongs to Conduit Desktop. Quit Desktop and run the installer with --use-lite to switch to Lite.',
    );
  if (damaged && mode === 'command')
    throw Error('Invalid profile-version. Run the Conduit installer again to repair it.');
  if (damaged && mode !== 'use-lite')
    throw Error(
      'Unreadable profile-version. Quit Desktop and run the installer with --use-lite to confirm switching to Lite.',
    );
  return damaged;
}
export function ownsSupervisor(
  running: { form?: string; supervisor?: { terminal: string } | null } | null,
  address: string,
) {
  return running?.form === 'lite' && running.supervisor?.terminal === address;
}
export async function inspectEngine(
  origin: string,
  target = version,
  mode: ProfileMode = 'command',
) {
  const userData = profile();
  const names = instanceNames(userData, process.platform, tmpdir());
  const pipe = createPipe(userData, names.serverEndpoint);
  const hello = async () => {
    const live = await pipe.hello().catch((error) => {
      if (
        ['ENOENT', 'ECONNREFUSED', 'ECONNRESET', 'EPIPE'].includes(error.code) ||
        ['Engine is offline.', 'Engine disconnected.'].includes(error.message)
      )
        return null;
      throw error;
    });
    if (live) checkEngine(live, target);
    return live;
  };
  const live = await hello();
  // Only rollback can target an earlier runtime. The installer already
  // checked the profile against its own version before staging the switch.
  const damaged = await checkProfile(userData, version, mode, !!live);
  if (live && live.cloudOrigin !== origin) {
    const state = await pipe.api.state();
    if (state.state !== 'signed_out')
      throw Error('Already connected to another Cloud. Run conduit logout first.');
  }
  return { live, hello, pipe, names, userData, damaged };
}
export async function engine(
  resourcesDir: string,
  origin: string,
  {
    command,
    target = version,
    mode = 'command',
    started,
  }: {
    command: string;
    target?: string;
    mode?: ProfileMode;
    started?: (stop: () => Promise<void>) => void;
  },
) {
  const { live, hello, pipe, names, userData } = await inspectEngine(origin, target, mode);
  if (mode === 'command' && live?.serverVersion === target && live.cloudOrigin === origin)
    return { ...pipe.api, version: live.serverVersion };
  const runtime = await prepareRuntime({
    resourcesDir,
    verify: true,
    userData,
    appVersion: target,
    hcVersion: HC_PINNED_VERSION,
    shimVersion: CURRENT_SHIM_GENERATION,
  });
  // The engine can idle out while the installer verifies the runtime.
  if (live?.serverVersion === target && live.cloudOrigin === origin) {
    const current = await hello();
    if (current?.serverVersion === target && current.cloudOrigin === origin)
      return { ...pipe.api, version: current.serverVersion };
  }
  const env = serverChildEnv(
    {
      ...process.env,
      CONDUIT_CLOUD_ORIGIN: origin,
      CONDUIT_LITE_COMMAND: command,
      CONDUIT_LITE_RELEASE: resourcesDir,
      CONDUIT_LITE_UPDATING: undefined,
    },
    names,
  );
  const connect = () => hcClient(names, env, () => {});
  const start = () => startCore(runtime.hcExe, names, env);
  async function supervisor() {
    const client = connect();
    try {
      const t = await client.call('terminal.get', { terminal: names.supervisorName });
      return t.state === 'live' ? t : null;
    } catch (error) {
      if (error instanceof HcRpcError && error.kind === 'not_found') return null;
      throw error;
    } finally {
      client.close();
    }
  }
  async function end(address: string) {
    if ((await supervisor())?.address !== address) return;
    const running = await pipe.hello().catch(() => null);
    if (ownsSupervisor(running, address)) await pipe.restart(address);
    else if (running) return;
    else {
      const client = connect();
      try {
        await client.call('terminal.kill', { terminal: address });
      } catch (error) {
        if (!(error instanceof HcRpcError && error.kind === 'not_found')) throw error;
      } finally {
        client.close();
      }
    }
    const until = Date.now() + 10000;
    while ((await supervisor())?.address === address) {
      if (Date.now() >= until) throw Error('Failed supervisor did not exit.');
      await sleep(100);
    }
  }
  let owned: string | undefined;
  let failure = 'Unable to start Conduit.';
  const code = await runEnsureServer(
    {
      version: target,
      method: 'plain',
      stdout: {
        write(line: string) {
          const result = JSON.parse(line.slice('CONDUIT_RESULT '.length));
          if (!result.ok) failure = result.detail;
        },
      },
    },
    {
      // Keep the previous runtime available until the installer commits its launcher.
      collectGarbage: async () => {},
      startCore: start,
      startSupervisor: async () => {
        const result = await startSupervisor(
          { env, connect, hcExe: runtime.hcExe, coreCwd: dirname(runtime.hcExe), startCore: start },
          {
            names,
            nodeExe: runtime.nodeExe,
            superviseJs: runtime.superviseJs,
            userData,
            serverArgs: ['--shim-dir', runtime.shimDir, '--form', 'lite'],
          },
        );
        if (result.ok) {
          const t = await supervisor();
          if (t?.argv.includes(runtime.superviseJs)) {
            const address = t.address;
            owned = address;
            started?.(() => end(address));
          }
        }
        return result;
      },
      supervisorLive: async () => !!(await supervisor()),
      hello,
      needsRestart: (first) => first.cloudOrigin !== origin,
      restart: async () => {
        await pipe.restart();
        return null;
      },
      linger: async () => null,
      now: Date.now,
      sleep,
    },
  );
  try {
    if (code !== 0) throw Error(failure);
    const ready = await hello();
    if (!ready || ready.serverVersion !== target || ready.cloudOrigin !== origin)
      throw Error('Another engine started during installation.');
    return { ...pipe.api, version: ready.serverVersion };
  } catch (error) {
    if (owned && !started) await end(owned);
    throw error;
  }
}

export async function runtimeUsers() {
  const names = instanceNames(profile(), process.platform, tmpdir());
  const client = hcClient(names, serverChildEnv(process.env, names), () => {});
  try {
    const { terminals } = await client.call('terminal.list', { all: true });
    return terminals
      .filter((t) => t.state === 'live')
      .flatMap((t) => [
        t.cwd,
        ...t.argv,
        ...(t.foreground ? [t.foreground.cwd, ...t.foreground.argv] : []),
      ]);
  } finally {
    client.close();
  }
}
