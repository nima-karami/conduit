import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { ServerClient } from '../../../apps/desktop/main/engine/server-client';
import { createServerEventRouter } from '../../../apps/desktop/main/engine/server-events';
import {
  createServerLifecycle,
  type ServerLifecycleState,
  VANISHED_RESTART_BUDGET,
} from '../../../apps/desktop/main/engine/server-lifecycle';
import { createHcEvents } from '../../../apps/desktop/main/terminal/hc-events';
import { FakeHc } from '../../../apps/engine/hc-client/testing/fake-hc';
import { type HcCliDeps, supervisorArgs } from '../../../packages/runtime/lifecycle/hc-supervisor';
import type { HcTerminal } from '../../../packages/workspace/contracts/hc';
import { HC_PINNED_VERSION } from '../../../packages/workspace/contracts/hc';
import {
  SERVER_ERROR_RPC_CODE,
  SERVER_RESTART_EXIT_WAIT_MS,
} from '../../../packages/workspace/contracts/server-protocol';
import type { InstanceNames } from '../../../packages/workspace/contracts/session-identity';
import type { AppLaunch } from '../../../packages/workspace/contracts/tray-protocol';
import {
  HcDisconnectedError,
  HcRpcError,
  NodeHcClient,
} from '../../../packages/workspace/hc-client';
import { AUTH_REQUIRED_MESSAGE } from '../../../packages/workspace/runtime/server-secret';
import { AppSessionStore } from '../../../packages/workspace/workbench/app-session-store';
import { FakeC2Server } from '../engine/fake-c2-server';

const APP_VERSION = '0.52.0';
const SUPERVISOR = 'conduit-server-abc';
const INSTANCE = { 'conduit.instance': 'abc' };

type Harness = Awaited<ReturnType<typeof harness>>;
let open: Harness | undefined;

afterEach(async () => {
  vi.useRealTimers();
  if (!open) return;
  open.lifecycle.dispose();
  open.hcEvents.close();
  open.real.close();
  await open.fake.close();
  await open.c2.close();
  open = undefined;
});

/** Polls on setImmediate: vi.waitFor advances fake timers. */
async function until(check: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 20_000 && !check(); i++) await new Promise((r) => setImmediate(r));
  if (!check()) throw new Error(`never: ${what}`);
}

async function harness(
  o: {
    supervisorLive?: boolean;
    marker?: boolean;
    serverVersion?: string;
    hcExe?: string;
    trayExe?: string;
    app?: AppLaunch;
    hcEndpointError?: string;
    coreUnavailableOnKill?: boolean;
  } = {},
) {
  const fake = new FakeHc();
  await fake.listen();
  const c2 = new FakeC2Server();
  await c2.listen();
  let coreRunning = true;
  const real = new NodeHcClient({
    connect: () => {
      if (!coreRunning) throw new Error('core is stopped');
      return fake.connect();
    },
    reconnectDelayMs: 10,
  });
  const hcEvents = createHcEvents(real, INSTANCE, () => {});
  await hcEvents.ready();

  const flags = { marker: o.marker ?? false, serverVersion: o.serverVersion ?? APP_VERSION };
  let nextSupervisor = 100;
  const addSupervisor = (name = SUPERVISOR, labels: Record<string, string> = {}) => {
    const t: HcTerminal = {
      address: `t${nextSupervisor++}`,
      name,
      labels: { 'conduit.role': 'server', ...INSTANCE, ...labels },
      argv: ['node', 'supervise.js'],
      cwd: '/',
      state: 'live',
      created_ms: 0,
      screen: 'exact',
      cols: 80,
      rows: 24,
    };
    fake.terminals.push(t);
    fake.emit(t, 'created', t);
    return t;
  };
  const supervisor = () => fake.terminals.find((t) => t.name === SUPERVISOR && t.state === 'live');
  /** The supervisor ends on its own; the server with it. */
  const killSupervisorTerminal = async () => {
    const t = supervisor();
    if (t) await real.call('terminal.kill', { terminal: t.address });
  };
  if (o.supervisorLive) addSupervisor();

  c2.on('hello', () => {
    const t = supervisor();
    return {
      serverVersion: flags.serverVersion,
      generation: 1,
      instance: 'abc',
      pid: 1,
      ...(t ? { supervisor: { name: SUPERVISOR, terminal: t.address } } : {}),
    };
  });

  const cliCalls: string[][] = [];
  const coreStartOrder: string[] = [];
  const cliResult = { code: 0, stdout: '', stderr: '' };
  const cli: HcCliDeps = {
    hcExe: o.hcExe ?? 'hc',
    env: { HC_SESSION: 'conduit-abc' },
    coreCwd: `/u/runtime/hc/${HC_PINNED_VERSION}`,
    startCore: async () => {
      coreStartOrder.push('explicit start');
      coreRunning = true;
    },
    // The supervisor's terminal.run, recorded as `run -- <argv>`; cliResult scripts its failure.
    connect: () => ({
      call: (async (method: string, params: { argv: string[]; terminal: string }) => {
        if (method === 'terminal.kill') {
          cliCalls.push(['kill', params.terminal]);
          coreStartOrder.push('kill RPC');
          if (o.coreUnavailableOnKill) throw new HcDisconnectedError();
          return real.call('terminal.kill', { terminal: params.terminal });
        }
        cliCalls.push(['run', '--', ...params.argv]);
        if (cliResult.code !== 0) {
          const message = cliResult.stderr.trim();
          throw new HcRpcError(-32000, message, {
            kind: /name_taken/.test(message) ? 'name_taken' : 'spawn_failed',
          });
        }
        addSupervisor();
        return {};
      }) as never,
      close: () => {},
    }),
  };
  const names: InstanceNames = {
    instance: 'abc',
    serverEndpoint: c2.endpoint,
    mcpEndpoint: '/u/mcp.sock',
    supervisorName: SUPERVISOR,
    hcSession: 'conduit-abc',
    runtimeRoot: '/u/runtime',
    hcConfigHome: '/u/hc/config',
    hcStateHome: '/u/hc/state',
    ...(o.hcEndpointError ? { hcEndpointError: o.hcEndpointError } : {}),
  };
  const clock = { now: 1_000_000 };
  const spawned: number[] = [];
  const detachedArgs: (string[] | undefined)[] = [];
  let clients = 0;
  let settled = 0;
  const states: ServerLifecycleState[] = [];
  const logs: unknown[] = [];
  const lifecycle = createServerLifecycle({
    names,
    layout: {
      nodeExe: 'node',
      superviseJs: '/repo/out/server/supervise.js',
      hcExe: o.hcExe ?? 'hc',
      hcVersion: HC_PINNED_VERSION,
      coreCwd: `/u/runtime/hc/${HC_PINNED_VERSION}`,
      trayExe: o.trayExe ?? null,
    },
    userData: '/u',
    appVersion: APP_VERSION,
    serverArgs: ['--e2e'],
    app: o.app,
    client: () => {
      clients++;
      const c = new ServerClient({
        endpoint: c2.endpoint,
        appVersion: APP_VERSION,
        readSecret: () => null,
        log: () => {},
      });
      const openIt = c.open.bind(c);
      c.open = () => {
        const opening = openIt();
        opening.then(
          () => settled++,
          () => settled++,
        );
        return opening;
      };
      return c;
    },
    hc: real,
    hcEvents,
    cli,
    markerExists: async () => flags.marker,
    deleteMarker: async () => {
      flags.marker = false;
    },
    spawnDetachedSupervisor: (args) => {
      spawned.push(clock.now);
      detachedArgs.push(args);
    },
    now: () => clock.now,
    log: (_level, message, data) => {
      logs.push({ message, data });
    },
  });
  lifecycle.onState((s) => states.push(s));
  const router = createServerEventRouter({
    store: new AppSessionStore(),
    terminals: { sessionsChanged() {}, show() {}, sized() {}, controlled() {} },
    broadcastState() {},
    broadcast() {},
    sendToWindow() {},
    ownerWindowOf: () => undefined,
    raiseWindow() {},
    openFileInEditor() {},
    sessionsApplied() {},
    onServerSettings() {},
    onSetStartup() {},
    onInstallUpdate() {},
    onStores() {},
    onRuntime() {},
    osAttention: () => false,
    anyWindowFocused: () => false,
    notifyAttention() {},
    flash() {},
    place() {},
    log() {},
    noteStopping: (reason) => lifecycle.noteStopping(reason),
  });
  const h = {
    fake,
    c2,
    real,
    hcEvents,
    lifecycle,
    stopping: (reason: 'stopAll' | 'idle' | 'update' | 'user') =>
      router.event({ seq: 1, type: 'server.stopping', data: { reason } }),
    flags,
    cliCalls,
    coreStartOrder,
    cliResult,
    clock,
    spawned,
    detachedArgs,
    states,
    logs,
    clients: () => clients,
    settled: () => settled,
    addSupervisor,
    supervisor,
    killSupervisorTerminal,
    stopCore() {
      coreRunning = false;
      fake.terminals.length = 0;
      fake.disconnect();
    },
    state: () => lifecycle.current().state,
    runs: () => cliCalls.filter((a) => a[0] === 'run').length,
  };
  open = h;
  return h;
}

describe('createServerLifecycle start rule', () => {
  it('preserves every app argument as its own supervisor flag value', () => {
    expect(
      supervisorArgs('hc', {
        superviseJs: 'supervise.js',
        userData: '/u',
        serverArgs: ['--e2e'],
        tray: {
          source: '/tray.exe',
          app: { exe: '/Conduit.exe', args: ['/repo', '--e2e'], cwd: '/cwd' },
        },
      }),
    ).toEqual([
      'supervise.js',
      '--user-data',
      '/u',
      '--hc',
      'hc',
      '--e2e',
      '--tray',
      '/tray.exe',
      '--app-exe',
      '/Conduit.exe',
      '--app-arg',
      '/repo',
      '--app-arg',
      '--e2e',
      '--app-cwd',
      '/cwd',
    ]);
  });

  it.each([null, '/tray.exe'])(
    'passes tray launch flags to both supervisor paths only with a tray source (%s)',
    async (trayExe) => {
      const h = await harness({
        trayExe: trayExe ?? undefined,
        app: { exe: '/Conduit.exe', args: [], cwd: '/cwd' },
      });
      h.cliResult.code = 1;
      await h.lifecycle.start();
      const argv = h.cliCalls[0].slice(h.cliCalls[0].indexOf('--') + 2);
      expect(argv.includes('--tray')).toBe(trayExe !== null);
      if (trayExe)
        expect(argv.slice(-6)).toEqual([
          '--tray',
          trayExe,
          '--app-exe',
          '/Conduit.exe',
          '--app-cwd',
          '/cwd',
        ]);
      expect(h.detachedArgs).toEqual([argv]);
    },
  );

  it('publishes endpoint configuration failure without starting a supervisor or opening C2', async () => {
    const h = await harness({ hcEndpointError: 'hc holder cannot fit within 103 bytes' });
    open = h;
    await h.lifecycle.start();
    expect(h.lifecycle.current()).toMatchObject({
      state: 'unavailable',
      reason: 'start-failed',
      detail: 'hc holder cannot fit within 103 bytes',
    });
    expect(h.runs()).toBe(0);
    expect(h.clients()).toBe(0);
    expect(h.spawned).toEqual([]);
    expect(JSON.stringify(h.logs)).toContain('hc holder cannot fit within 103 bytes');
  });
  it('passes the selected hc executable to normal and detached supervisor argv', async () => {
    const selected = '/private runtime/hc/selected-hc';
    const h = await harness({ hcExe: selected });
    h.cliResult.code = 1;
    await h.lifecycle.start();
    const expected = [
      '/repo/out/server/supervise.js',
      '--user-data',
      '/u',
      '--hc',
      selected,
      '--e2e',
    ];
    expect(h.cliCalls[0].slice(h.cliCalls[0].indexOf('--') + 2)).toEqual(expected);
    expect(h.detachedArgs).toEqual([expected]);
  });

  it('start rule: live conduit-server-<h> → connect only, no run', async () => {
    const h = await harness({ supervisorLive: true });
    await h.lifecycle.start();
    expect(h.state()).toBe('connected');
    expect(h.lifecycle.client()).not.toBeNull();
    expect(h.cliCalls).toEqual([]);
    expect(h.fake.calls.some((c) => c.method === 'terminal.run')).toBe(false);
    expect(h.fake.calls.find((c) => c.method === 'terminal.get')?.params).toEqual({
      terminal: SUPERVISOR,
    });
  });

  it('start rule: marker present → unavailable exhausted, no run', async () => {
    const h = await harness({ marker: true });
    await h.lifecycle.start();
    expect(h.lifecycle.current()).toEqual({
      state: 'unavailable',
      reason: 'exhausted',
      logPath: expect.stringContaining('server.log'),
    });
    expect(h.cliCalls).toEqual([]);
    expect(h.c2.calls('hello')).toEqual([]);
  });

  it('role label alone does not count as live', async () => {
    const h = await harness();
    h.addSupervisor('some-other-name');
    await h.lifecycle.start();
    expect(h.runs()).toBe(1);
    expect(h.state()).toBe('connected');
  });

  it('hc core unreachable → runs start (name_taken on run is treated as live)', async () => {
    const h = await harness();
    await h.fake.close();
    h.cliResult.code = 1;
    h.cliResult.stderr = 'error: a live terminal is already named conduit-server-abc (name_taken)';
    await h.lifecycle.start();
    expect(h.runs()).toBe(1);
    expect(h.spawned).toEqual([]);
    expect(h.state()).toBe('connected');
  });

  it('hc run failure → spawnDetachedSupervisor', async () => {
    const h = await harness();
    h.cliResult.code = 1;
    h.cliResult.stderr = 'error: spawn failed';
    await h.lifecycle.start();
    expect(h.spawned).toHaveLength(1);
    expect(h.state()).toBe('connected');
  });

  it('an unanswered supervisor lookup becomes hc-unresponsive after the named deadline', async () => {
    const h = await harness();
    h.fake.onCall('terminal.get', () => new Promise(() => {}));
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const operation = h.lifecycle.start();
    await until(() => h.fake.calls.some((c) => c.method === 'terminal.get'), 'lookup');
    vi.advanceTimersByTime(5_000);
    await new Promise((resolve) => setImmediate(resolve));
    expect(h.lifecycle.current()).toMatchObject({
      state: 'unavailable',
      reason: 'hc-unresponsive',
    });
    await operation;
    expect(h.runs()).toBe(0);
  });

  it.each(['by itself', 'at once when the computer wakes'])(
    'one supervisor lookup that hangs is tried again %s, and the message stays until then',
    async (how) => {
      const h = await harness({ supervisorLive: true });
      let hangs = true;
      let hung = 0;
      h.fake.onCall('terminal.get', () => {
        if (!hangs) return h.supervisor();
        hung++;
        return new Promise(() => {});
      });
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const operation = h.lifecycle.start();
      await until(() => hung === 1, 'lookup');
      vi.advanceTimersByTime(5_000);
      await operation;
      expect(h.state()).toBe('unavailable');
      vi.advanceTimersByTime(1_000);
      await until(() => hung === 2, 'second lookup');
      expect(h.state()).toBe('unavailable');
      vi.advanceTimersByTime(5_000);
      await new Promise((resolve) => setImmediate(resolve));
      hangs = false;
      expect(h.clients()).toBe(0);
      if (how === 'by itself') vi.advanceTimersByTime(2_000);
      else h.lifecycle.resumed();
      await until(() => h.state() === 'connected', 'connected');
      expect(h.states.map(({ state }) => state)).toEqual([
        'connecting',
        'unavailable',
        'unavailable',
        'connected',
      ]);
    },
  );
  it('a wake does not start what is stopped for good', async () => {
    const h = await harness({ marker: true });
    await h.lifecycle.start();
    h.flags.marker = false;
    h.lifecycle.resumed();
    await new Promise((resolve) => setImmediate(resolve));
    expect(h.lifecycle.current()).toMatchObject({ state: 'unavailable', reason: 'exhausted' });
    expect(h.runs()).toBe(0);
  });

  it('a supervisor lookup that hangs after start becomes hc-unresponsive', async () => {
    const h = await harness();
    let lookups = 0;
    h.fake.onCall('terminal.get', () => {
      if (++lookups === 1) throw new HcRpcError(-32000, 'missing', { kind: 'not_found' });
      return new Promise(() => {});
    });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const operation = h.lifecycle.start();
    await until(() => lookups === 2, 'post-start lookup');
    vi.advanceTimersByTime(5_000);
    await new Promise((resolve) => setImmediate(resolve));
    expect(h.lifecycle.current()).toMatchObject({
      state: 'unavailable',
      reason: 'hc-unresponsive',
    });
    await operation;
    expect(h.runs()).toBe(1);
  });
});

describe('createServerLifecycle versions (F6, D26)', () => {
  it.each(['server.restart', 'server.stopAll'] as const)(
    'bounds an unanswered %s RPC by the exit deadline',
    async (method) => {
      const h = await harness({
        supervisorLive: true,
        serverVersion: method === 'server.restart' ? '0.51.0' : '0.53.0',
      });
      h.c2.on(method, () => new Promise(() => {}));
      if (method === 'server.stopAll') await h.lifecycle.start();
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      let settled = false;
      const operation = (
        method === 'server.restart' ? h.lifecycle.start() : h.lifecycle.stopAllAndContinue()
      ).then(() => {
        settled = true;
      });
      await until(() => h.c2.calls(method).length === 1, method);
      vi.advanceTimersByTime(SERVER_RESTART_EXIT_WAIT_MS);
      await new Promise((resolve) => setImmediate(resolve));
      expect(h.lifecycle.current()).toMatchObject({
        state: 'unavailable',
        reason: 'restart-wait-timeout',
      });
      expect(settled).toBe(true);
      await operation;
      await until(() => h.c2.sockets.size === 0, 'client closed');
      expect(h.cliCalls).toEqual([]);
    },
  );

  it('downgrade continuation waits for the exact supervisor after C2 closes', async () => {
    const h = await harness({ supervisorLive: true, serverVersion: '0.53.0' });
    await h.lifecycle.start();
    h.c2.on('server.stopAll', () => ({ killed: 2 }));
    const continued = h.lifecycle.stopAllAndContinue();
    await until(() => h.c2.calls('server.stopAll').length === 1, 'stopAll');
    h.c2.dropClients();
    await until(() => h.state() === 'connecting', 'connecting');
    // A dwell for the negative: the continuation must not run while the supervisor lives.
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(h.state()).toBe('connecting');
    expect(h.runs()).toBe(0);
    h.flags.serverVersion = APP_VERSION;
    await h.killSupervisorTerminal();
    await continued;
    expect(h.runs()).toBe(1);
    expect(h.state()).toBe('connected');
  });

  it('appNewer → server.restart{update}, waits finished of hello.supervisor.terminal, then start rule', async () => {
    const h = await harness({ supervisorLive: true, serverVersion: '0.51.0' });
    const old = h.supervisor()?.address;
    h.c2.on('server.restart', () => {
      // The reply first, then the server and its supervisor exit (D32).
      setTimeout(() => {
        h.flags.serverVersion = APP_VERSION;
        h.c2.dropClients();
        void h.killSupervisorTerminal();
      }, 20);
      return {};
    });
    await h.lifecycle.start();
    expect(h.c2.calls('server.restart').map((r) => r.params)).toEqual([{ reason: 'update' }]);
    expect(h.runs()).toBe(1);
    const now = h.lifecycle.current();
    expect(now.state === 'connected' && now.hello.serverVersion).toBe(APP_VERSION);
    expect(now.state === 'connected' && now.hello.supervisor?.terminal).not.toBe(old);
  });

  it('restart wait past SERVER_RESTART_EXIT_WAIT_MS → unavailable restart-wait-timeout', async () => {
    const h = await harness({ supervisorLive: true, serverVersion: '0.51.0' });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const started = h.lifecycle.start();
    await until(() => h.c2.calls('server.restart').length === 1, 'server.restart');
    await until(() => h.fake.calls.filter((c) => c.method === 'terminal.get').length >= 2, 'check');
    vi.advanceTimersByTime(SERVER_RESTART_EXIT_WAIT_MS - 1);
    await new Promise((r) => setImmediate(r));
    expect(h.state()).toBe('connecting');
    vi.advanceTimersByTime(1);
    await started;
    expect(h.lifecycle.current()).toMatchObject({
      state: 'unavailable',
      reason: 'restart-wait-timeout',
    });
    expect(h.runs()).toBe(0);
  });

  it('appOlder → downgrade, no restart', async () => {
    const h = await harness({ supervisorLive: true, serverVersion: '0.53.0' });
    await h.lifecycle.start();
    expect(h.lifecycle.current()).toEqual({ state: 'downgrade', serverVersion: '0.53.0' });
    expect(h.lifecycle.client()).toBeNull();
    expect(h.c2.calls('server.restart')).toEqual([]);
  });

  it.each(['core stays connected', 'core reconnects'] as const)(
    'times out after stopAll closes the server while the old supervisor is live (%s)',
    async (core) => {
      const h = await harness({ supervisorLive: true });
      await h.lifecycle.start();
      const client = h.lifecycle.client();
      if (!client) throw new Error('server is not connected');
      const closed = new Promise<void>((resolve) => client.onClose(() => resolve()));
      h.c2.on('server.stopAll', () => ({ killed: 2 }));
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const continued = h.lifecycle.stopAllAndContinue();
      await until(() => h.c2.calls('server.stopAll').length === 1, 'stopAll');
      if (core === 'core reconnects') {
        const reconnected = new Promise<void>((resolve) => {
          const off = h.real.onConnection((state) => {
            if (state !== 'reconnected') return;
            off();
            resolve();
          });
        });
        const lost = new Promise<void>((resolve) => {
          const off = h.real.onConnection((state) => {
            if (state !== 'lost') return;
            off();
            resolve();
          });
        });
        h.fake.disconnect();
        await lost;
        expect(h.state()).toBe('connecting');
        expect(h.runs()).toBe(0);
        await vi.advanceTimersByTimeAsync(10);
        await reconnected;
        expect(h.state()).toBe('connecting');
        expect(h.runs()).toBe(0);
      }
      expect(h.supervisor()?.state).toBe('live');
      h.c2.dropClients();
      await closed;
      vi.advanceTimersByTime(SERVER_RESTART_EXIT_WAIT_MS);
      await continued;
      expect(h.runs()).toBe(0);
      expect(h.lifecycle.current()).toMatchObject({
        state: 'unavailable',
        reason: 'restart-wait-timeout',
      });
    },
  );

  it('continues after stopAll shuts down the core before the supervisor exit can be reported', async () => {
    const h = await harness({ supervisorLive: true });
    await h.lifecycle.start();
    const requested = Promise.withResolvers<void>();
    h.c2.on('server.stopAll', () => {
      requested.resolve();
      return { killed: 2 };
    });
    const continued = h.lifecycle.stopAllAndContinue();
    await requested.promise;
    h.c2.dropClients();
    h.stopCore();
    await continued;
    expect(h.runs()).toBe(1);
    expect(h.coreStartOrder).toEqual(['explicit start']);
    expect(h.state()).toBe('connected');
  });

  it('stopAllAndContinue → server.stopAll, wait finished, start rule', async () => {
    const h = await harness({ supervisorLive: true, serverVersion: '0.53.0' });
    await h.lifecycle.start();
    h.c2.on('server.stopAll', () => {
      setTimeout(() => {
        h.flags.serverVersion = APP_VERSION;
        h.c2.dropClients();
        void h.killSupervisorTerminal();
      }, 20);
      return { killed: 2 };
    });
    await h.lifecycle.stopAllAndContinue();
    expect(h.c2.calls('server.stopAll')).toHaveLength(1);
    expect(h.runs()).toBe(1);
    expect(h.state()).toBe('connected');
  });
});

describe('createServerLifecycle F9 and explicit actions', () => {
  it.each(['c2-first', 'hc-first'] as const)(
    'orderly stopAll and idle exits preserve the crash budget (%s)',
    async (ordering) => {
      const h = await harness();
      await h.lifecycle.start();
      let expectedRuns = 1;
      for (const reason of ['stopAll', 'idle', 'stopAll', 'idle'] as const) {
        h.stopping(reason);
        if (ordering === 'c2-first') {
          h.c2.dropClients();
          await until(() => h.state() === 'reconnecting', 'C2 dropped');
          await h.killSupervisorTerminal();
        } else {
          await h.killSupervisorTerminal();
          h.c2.dropClients();
        }
        expectedRuns++;
        await until(
          () => h.runs() === expectedRuns && h.state() === 'connected',
          'orderly restart',
        );
        expect(h.logs).toContainEqual({
          message: 'orderly end: no restart budget spent',
          data: undefined,
        });
      }
      for (let crash = 0; crash < VANISHED_RESTART_BUDGET.attempts; crash++) {
        await h.killSupervisorTerminal();
        h.c2.dropClients();
        expectedRuns++;
        await until(() => h.runs() === expectedRuns && h.state() === 'connected', 'crash restart');
      }
      await h.killSupervisorTerminal();
      h.c2.dropClients();
      await until(() => h.state() === 'stopped', 'crash budget spent');
    },
  );

  it('clears a recorded orderly end on a new hello before a later unannounced crash', async () => {
    const h = await harness();
    await h.lifecycle.start();
    h.lifecycle.noteStopping('stopAll');
    h.c2.dropClients();
    await until(() => h.state() === 'reconnecting', 'reconnecting');
    await vi.waitFor(() => expect(h.state()).toBe('connected'));
    for (let crash = 1; crash <= VANISHED_RESTART_BUDGET.attempts; crash++) {
      await h.killSupervisorTerminal();
      h.c2.dropClients();
      await until(() => h.runs() === crash + 1 && h.state() === 'connected', 'crash restart');
    }
    await h.killSupervisorTerminal();
    h.c2.dropClients();
    await until(() => h.state() === 'stopped', 'no stale orderly end');
  });

  it('a real hello timeout during lostConnection becomes unavailable', async () => {
    const h = await harness({ supervisorLive: true });
    await h.lifecycle.start();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const timers = vi.spyOn(globalThis, 'setTimeout');
    h.c2.silent = true;
    h.c2.dropClients();
    await until(() => h.state() === 'reconnecting', 'reconnecting');
    await until(
      () => h.fake.calls.filter((c) => c.method === 'terminal.get').length >= 2,
      'supervisor check',
    );
    await until(() => timers.mock.calls.some(([, ms]) => ms === 500), 'backoff timer');
    timers.mockRestore();
    await vi.advanceTimersByTimeAsync(500);
    await until(() => h.c2.calls('hello').length >= 2, 'reconnect hello');
    vi.advanceTimersByTime(20_000);
    await new Promise((resolve) => setImmediate(resolve));
    expect(h.lifecycle.current()).toMatchObject({ state: 'unavailable', reason: 'hello-timeout' });
  });
  it('auth refusals back off between redials and end unavailable', async () => {
    const h = await harness({ supervisorLive: true });
    let subscribes = 0;
    // A server that is up but refuses every subscribe: the secret is missing or wrong.
    h.c2.on('events.subscribe', () => {
      subscribes++;
      throw {
        code: SERVER_ERROR_RPC_CODE,
        message: AUTH_REQUIRED_MESSAGE,
        data: { kind: 'refused' },
      };
    });
    h.lifecycle.onConnected((c) => {
      c.subscribe({ snapshot() {}, event() {} }).catch(() => {});
    });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const timers = vi.spyOn(globalThis, 'setTimeout');
    try {
      await h.lifecycle.start();
      await until(() => subscribes === 1, 'first refusal');
      // Each redial waits twice as long as the last: 500, 1000, 2000, 4000 ms.
      for (const [n, wait] of [
        [2, 500],
        [3, 1000],
        [4, 2000],
        [5, 4000],
      ] as const) {
        timers.mockClear();
        await until(() => timers.mock.calls.some(([, ms]) => ms === wait), `backoff ${wait}`);
        await vi.advanceTimersByTimeAsync(wait - 1);
        await new Promise((resolve) => setImmediate(resolve));
        expect(subscribes).toBe(n - 1);
        await vi.advanceTimersByTimeAsync(1);
        await until(() => subscribes === n, `refusal ${n}`);
      }
      await until(() => h.state() === 'unavailable', 'unavailable');
      expect(h.lifecycle.current()).toMatchObject({
        state: 'unavailable',
        reason: 'auth-refused',
      });
    } finally {
      timers.mockRestore();
      vi.useRealTimers();
    }
  });

  it('closes failed setup without letting stale failures drop a replacement', async () => {
    const h = await harness({ supervisorLive: true });
    await h.lifecycle.start();
    const first = h.lifecycle.client();
    if (!first) throw new Error('missing initial client');
    h.lifecycle.setupFailed(first, 'Window presence did not settle');
    expect(h.lifecycle.current()).toMatchObject({
      state: 'unavailable',
      reason: 'start-failed',
      detail: 'Window presence did not settle',
    });
    expect(h.lifecycle.client()).toBeNull();

    await h.lifecycle.retry();
    const replacement = h.lifecycle.client();
    expect(replacement).not.toBeNull();
    expect(replacement).not.toBe(first);
    h.lifecycle.setupFailed(first, 'late failure');
    expect(h.lifecycle.client()).toBe(replacement);
    expect(h.state()).toBe('connected');
  });

  it('a setup that goes on failing stays unavailable until one works', async () => {
    const h = await harness({ supervisorLive: true });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    let works = false;
    let setups = 0;
    h.lifecycle.onConnected((c) => {
      setups++;
      expect(h.lifecycle.client()).toBe(c);
      queueMicrotask(() =>
        works ? h.lifecycle.setupDone(c) : h.lifecycle.setupFailed(c, 'no presence'),
      );
    });
    await h.lifecycle.start();
    for (let setup = 2; setup <= 4; setup++) {
      vi.advanceTimersByTime(30_000);
      await until(() => setups === setup, `setup ${setup}`);
    }
    expect(h.states.map(({ state }) => state)).toEqual([
      'connecting',
      'connected',
      ...Array(4).fill('unavailable'),
    ]);
    works = true;
    vi.advanceTimersByTime(30_000);
    await until(() => h.state() === 'connected', 'connected');
    expect(h.lifecycle.client()).not.toBeNull();
  });
  it('a setup that is done late does not show a service as connected that is being stopped', async () => {
    const h = await harness({ supervisorLive: true });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const clients: ServerClient[] = [];
    h.lifecycle.onConnected((c) => {
      clients.push(c);
      if (clients.length === 1) queueMicrotask(() => h.lifecycle.setupFailed(c, 'no presence'));
    });
    await h.lifecycle.start();
    vi.advanceTimersByTime(30_000);
    await until(() => clients.length === 2, 'the second setup');
    const requested = Promise.withResolvers<void>();
    h.c2.on('server.stopAll', () => {
      requested.resolve();
      return new Promise(() => {});
    });
    void h.lifecycle.stopAllAndContinue();
    await requested.promise;
    h.lifecycle.setupDone(clients[1]);
    expect(h.state()).toBe('connecting');
  });
  it('trying again by itself starts the service no more often than the budget allows', async () => {
    const h = await harness();
    let hangs = false;
    h.fake.onCall('terminal.get', () => {
      // The first look finds nothing, and the one after the start gets no answer.
      hangs = !hangs;
      if (hangs) throw new HcRpcError(-32000, 'missing', { kind: 'not_found' });
      return new Promise(() => {});
    });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    void h.lifecycle.start();
    for (let i = 0; i < 40 && h.state() !== 'stopped'; i++) {
      vi.advanceTimersByTime(30_000);
      for (let turn = 0; turn < 50; turn++) await new Promise((r) => setImmediate(r));
    }
    expect(h.lifecycle.current()).toMatchObject({
      state: 'stopped',
      reason: `after failing to start ${1 + VANISHED_RESTART_BUDGET.attempts} times within an hour`,
    });
    expect(h.runs()).toBe(1 + VANISHED_RESTART_BUDGET.attempts);
  });
  it('stopAll reports unavailable after the server connection drops', async () => {
    const h = await harness({ supervisorLive: true });
    await h.lifecycle.start();
    await h.c2.close();
    await until(() => h.state() === 'reconnecting', 'reconnecting');
    expect(await h.lifecycle.stopAll()).toEqual({
      ok: false,
      reason: 'The background service is unavailable.',
    });
  });
  it('failed stopAll restores connection monitoring for a later drop', async () => {
    const h = await harness({ supervisorLive: true });
    await h.lifecycle.start();
    h.c2.on('server.stopAll', () => {
      throw new Error('stop failed');
    });
    expect(await h.lifecycle.stopAll()).toEqual({ ok: false, reason: 'server error' });
    h.c2.dropClients();
    await until(() => h.state() === 'reconnecting', 'reconnect after failed stop');
  });
  it('tracks the unique-name supervisor address before the first hello', async () => {
    const h = await harness({ supervisorLive: true });
    let hellos = 0;
    h.c2.on('hello', () => {
      if (++hellos === 1) return new Promise(() => {});
      return {
        serverVersion: APP_VERSION,
        generation: 1,
        instance: 'abc',
        pid: 1,
        supervisor: { name: SUPERVISOR, terminal: h.supervisor()?.address },
      };
    });
    const started = h.lifecycle.start();
    await until(() => h.c2.calls('hello').length === 1, 'first hello');
    await h.killSupervisorTerminal();
    await vi.waitFor(() => expect(h.runs()).toBe(1));
    await vi.waitFor(() => expect(h.state()).toBe('connected'));
    await started;
    expect(h.c2.calls('hello')).toHaveLength(2);
  });

  it('observes exhaustion reached during C2 recovery', async () => {
    const h = await harness({ supervisorLive: true });
    await h.lifecycle.start();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const timers = vi.spyOn(globalThis, 'setTimeout');
    await h.c2.close();
    await until(
      () => h.state() === 'reconnecting' && timers.mock.calls.some(([, ms]) => ms === 500),
      'recovery backoff',
    );
    timers.mockRestore();
    vi.advanceTimersByTime(500);
    await until(() => h.settled() === 2 && vi.getTimerCount() > 0, 'failed reconnect');
    h.flags.marker = true;
    vi.advanceTimersByTime(1000);
    await new Promise((resolve) => setImmediate(resolve));
    expect(h.lifecycle.current()).toMatchObject({ state: 'unavailable', reason: 'exhausted' });
    expect(h.cliCalls).toEqual([]);
  });

  it.each(['missed', 'ended', 'reconnect'])(
    'reconciles a supervisor exit in a %s subscription gap without a finished event',
    async (recovery) => {
      const h = await harness({ supervisorLive: true });
      await h.lifecycle.start();
      const old = h.supervisor();
      if (!old) throw new Error('missing supervisor');
      h.c2.dropClients();
      await until(
        () =>
          h.state() === 'reconnecting' &&
          h.fake.calls.filter((c) => c.method === 'terminal.get').length >= 2,
        'live recovery check',
      );
      h.fake.terminals.splice(h.fake.terminals.indexOf(old), 1);
      if (recovery === 'reconnect') h.fake.disconnect();
      else if (recovery === 'ended') h.fake.end(h.fake.channels[0]);
      else
        h.fake.notify(h.fake.channels[0], {
          jsonrpc: '2.0',
          method: 'missed',
          params: { seq: 1, terminals: [] },
        });
      await vi.waitFor(() => expect(h.runs()).toBe(1));
      await vi.waitFor(() => expect(h.state()).toBe('connected'));
      expect(h.supervisor()?.address).not.toBe(old.address);
    },
  );

  it('finished of supervisor without marker → start rule, 4th within the hour → stopped', async () => {
    const h = await harness();
    await h.lifecycle.start();
    expect(h.runs()).toBe(1);
    for (let restart = 1; restart <= VANISHED_RESTART_BUDGET.attempts; restart++) {
      h.clock.now += 10 * 60_000;
      await h.killSupervisorTerminal();
      h.c2.dropClients();
      await until(
        () => h.runs() === restart + 1 && h.state() === 'connected',
        `restart ${restart}`,
      );
    }
    h.clock.now += 10 * 60_000;
    await h.killSupervisorTerminal();
    h.c2.dropClients();
    await until(() => h.state() === 'stopped', 'stopped');
    expect(h.runs()).toBe(VANISHED_RESTART_BUDGET.attempts + 1);
    expect(h.lifecycle.current()).toMatchObject({ logPath: expect.stringContaining('server.log') });
  });

  it('vanishes spread over more than the hour never stop it', async () => {
    const h = await harness();
    await h.lifecycle.start();
    for (let restart = 1; restart <= VANISHED_RESTART_BUDGET.attempts + 2; restart++) {
      h.clock.now += VANISHED_RESTART_BUDGET.windowMs / 2;
      await h.killSupervisorTerminal();
      await until(
        () => h.runs() === restart + 1 && h.state() === 'connected',
        `restart ${restart}`,
      );
    }
  });

  it('C2 close with no live supervisor → start rule (a plain-spawned supervisor has no watch)', async () => {
    const h = await harness();
    h.cliResult.code = 1;
    h.cliResult.stderr = 'error: spawn failed';
    await h.lifecycle.start();
    expect(h.spawned).toHaveLength(1);
    h.c2.dropClients();
    await until(() => h.spawned.length === 2 && h.state() === 'connected', 'restarted');
  });

  it('retry deletes marker then applies start rule', async () => {
    const h = await harness({ marker: true });
    await h.lifecycle.start();
    expect(h.state()).toBe('unavailable');
    await h.lifecycle.retry();
    expect(h.flags.marker).toBe(false);
    expect(h.runs()).toBe(1);
    expect(h.state()).toBe('connected');
  });

  it('restartService kills by supervisorName then starts', async () => {
    const h = await harness({ supervisorLive: true });
    await h.lifecycle.start();
    expect(h.cliCalls).toEqual([]);
    await h.lifecycle.restartService();
    expect(h.cliCalls.map((a) => a.slice(0, 2))).toEqual([
      ['kill', SUPERVISOR],
      ['run', '--'],
    ]);
    expect(h.state()).toBe('connected');
  });

  it('restartService uses explicit startup after the kill finds no core', async () => {
    const h = await harness({ coreUnavailableOnKill: true });
    await h.lifecycle.restartService();
    expect(h.coreStartOrder).toEqual(['kill RPC', 'explicit start']);
    expect(h.runs()).toBe(1);
    expect(h.state()).toBe('connected');
  });

  it('stopAll returns killed and does not treat the following exit as a vanish', async () => {
    const h = await harness();
    await h.lifecycle.start();
    h.c2.on('server.stopAll', () => {
      setTimeout(() => {
        h.c2.dropClients();
        void h.killSupervisorTerminal();
      }, 10);
      return { killed: 3 };
    });
    expect(await h.lifecycle.stopAll()).toEqual({ ok: true, killed: 3 });
    await until(() => h.supervisor() === undefined, 'supervisor gone');
    await new Promise((r) => setTimeout(r, 50));
    expect(h.runs()).toBe(1);
  });

  it('looks often for a server that was just started, and less often for one that stays away', async () => {
    const h = await harness();
    await h.c2.close();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const timers = vi.spyOn(globalThis, 'setTimeout');
    onTestFinished(() => timers.mockRestore());
    const PAUSES = [50, 500, 1000, 2000];
    const pauses = () =>
      timers.mock.calls.flatMap(([, ms]) => (ms && PAUSES.includes(ms) ? [ms] : []));
    const waits = [50, 50, 50, 500, 1000, 2000];
    const started = h.lifecycle.start();
    for (const [i, delay] of waits.entries()) {
      if (i === 2) h.clock.now += 2_999;
      if (i === 3) h.clock.now += 1;
      await until(() => pauses().length === i + 1, `pause ${i + 1}`);
      expect(pauses()).toEqual(waits.slice(0, i + 1));
      expect(h.clients()).toBe(i + 1);
      if (i === waits.length - 1) await h.c2.listen();
      vi.advanceTimersByTime(delay);
    }
    await started;
    expect(h.state()).toBe('connected');
    expect(h.runs()).toBe(1);
  });

  it('C2 close with live supervisor → reconnecting, reopen with backoff 500ms→5s', async () => {
    const h = await harness({ supervisorLive: true });
    await h.lifecycle.start();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const opened = h.clients();
    const timers = vi.spyOn(globalThis, 'setTimeout');
    await h.c2.close();
    await until(
      () => h.state() === 'reconnecting' && timers.mock.calls.some(([, ms]) => ms === 500),
      'reconnecting backoff',
    );
    timers.mockRestore();
    const attempts = () => h.clients() - opened;
    for (const [i, delay] of [500, 1000, 2000, 4000, 5000, 5000].entries()) {
      await until(() => h.settled() === opened + i && vi.getTimerCount() > 0, `sleep ${i}`);
      vi.advanceTimersByTime(delay - 1);
      await new Promise((r) => setImmediate(r));
      expect(attempts()).toBe(i);
      vi.advanceTimersByTime(1);
      await until(() => attempts() === i + 1, `attempt ${i + 1}`);
    }
    expect(h.runs()).toBe(0);
    await h.c2.listen();
    await until(() => h.settled() === opened + 6 && vi.getTimerCount() > 0, 'last sleep');
    vi.advanceTimersByTime(5000);
    await until(() => h.state() === 'connected', 'reconnected');
    expect(h.states.map((s) => s.state)).toEqual([
      'connecting',
      'connected',
      'reconnecting',
      'connected',
    ]);
  });
});
