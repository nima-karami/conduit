import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { runInNewContext } from 'node:vm';
import { transformSync } from 'esbuild';
import { describe, expect, it, vi } from 'vitest';
import {
  claimStartup,
  createStopAllRunner,
  jumpListTasks,
  runStopAllAgents,
  STOP_ALL_AGENTS_FLAG,
  stopFromJumpList,
} from '../../electron/jump-list';

const mainSource = readFileSync(path.resolve(__dirname, '../../electron/main.ts'), 'utf8');

function startupBoundary(
  input: { packaged?: boolean; platform?: string; argv?: string[]; lock?: boolean } = {},
) {
  const calls: string[] = [];
  const tasks: Electron.Task[][] = [];
  const normal = claimStartup({
    app: {
      isPackaged: input.packaged ?? true,
      requestSingleInstanceLock: () => input.lock ?? true,
      quit: () => void calls.push('quit'),
      setUserTasks: (value) => tasks.push(value) > 0,
    },
    platform: input.platform ?? 'win32',
    argv: input.argv ?? ['/Conduit.exe'],
    execPath: '/Conduit.exe',
    stopHeadless: () => void calls.push('headless'),
  });
  if (normal) calls.push('normal-start');
  return { calls, tasks };
}

describe('Electron Jump List startup boundary', () => {
  it('returns into the headless flow immediately after taking the lock', () => {
    const h = startupBoundary({ argv: ['/Conduit.exe', '--stop-all-agents'] });
    expect(h.calls).toEqual(['headless']);
  });

  it('losing the lock quits without starting the headless flow', () => {
    const h = startupBoundary({ argv: ['/Conduit.exe', '--stop-all-agents'], lock: false });
    expect(h.calls).toEqual(['quit']);
  });

  it('starts normally with the lock and no flag', () => {
    expect(startupBoundary().calls).toEqual(['normal-start']);
  });

  it('registers the installed Windows task only', () => {
    expect(startupBoundary().tasks).toEqual([jumpListTasks('/Conduit.exe')]);
    expect(startupBoundary({ packaged: false }).tasks).toEqual([]);
    expect(startupBoundary({ platform: 'darwin' }).tasks).toEqual([]);
  });
});

function mainFunction(name: string): string {
  const source = mainSource.match(new RegExp(`^async function ${name}\\([\\s\\S]*?^\\}`, 'm'))?.[0];
  if (!source) throw new Error(`missing production ${name}`);
  return transformSync(source, { loader: 'ts', target: 'es2022' }).code;
}

describe('Electron Jump List native boundaries', () => {
  it.each([
    [{ CONDUIT_E2E_STOP_CONFIRM: 'accept' }, 1],
    [{ CONDUIT_E2E: '1' }, 1],
    [{ CONDUIT_E2E: '1', CONDUIT_E2E_STOP_CONFIRM: 'accept' }, 0],
  ] as const)('requires both seam environment values (%j)', async (env, expectedDialogs) => {
    const showMessageBox = vi.fn(async (..._args: unknown[]) => ({ response: 0 }));
    const result = await runInNewContext(
      `${mainFunction('confirmStopAllAgents')} confirmStopAllAgents();`,
      {
        process: { env },
        dialog: { showMessageBox },
      },
    );
    expect(result).toBe(expectedDialogs === 0);
    expect(showMessageBox).toHaveBeenCalledTimes(expectedDialogs);
    if (expectedDialogs)
      expect(showMessageBox.mock.calls[0]).toEqual([
        expect.objectContaining({
          buttons: ['Cancel', 'Stop all agents'],
          defaultId: 0,
          cancelId: 0,
        }),
      ]);
  });

  it('stops headlessly through C2 and relaunches a normal instance received while it waits', async () => {
    const app = Object.assign(new EventEmitter(), {
      isPackaged: true,
      getAppPath: () => '/installed/app',
      quit: vi.fn(),
    });
    const relaunchApp = vi.fn();
    const stop = vi.fn(async (_options: unknown) => {
      app.emit('second-instance', {}, ['/Conduit.exe', '/workspace']);
      return { ok: true, killed: 2, fallback: false };
    });
    const showErrorBox = vi.fn();
    await runInNewContext(`${mainFunction('stopAllAgentsHeadless')} stopAllAgentsHeadless();`, {
      app,
      relaunchApp,
      process: { argv: ['/Conduit.exe', '--stop-all-agents'], platform: 'win32', env: {} },
      STOP_ALL_AGENTS_FLAG,
      runStopAllAgents,
      confirmStopAllAgents: async () => true,
      instanceNames: () => ({ serverEndpoint: '/pipe' }),
      userData: () => '/profile',
      readServerSecret: () => 'headless-secret',
      os: { tmpdir: () => '/temp' },
      coreStartEnv: () => ({}),
      runtimeLayout: () => ({ hcExe: '/hc.exe' }),
      aboutInfo: { version: '1.2.3' },
      stopAll: stop,
      dialog: { showErrorBox },
      log: { error() {}, warn() {} },
    });
    expect(stop).toHaveBeenCalledWith(
      expect.objectContaining({ endpoint: '/pipe', version: '1.2.3' }),
    );
    // The headless stop is a C2 client: without the secret the gated server refuses the stop with
    // 'auth required' and the stop reports failure.
    expect(stop.mock.calls[0][0]).toMatchObject({ auth: 'headless-secret' });
    expect(relaunchApp).toHaveBeenCalledWith(['/workspace']);
    expect(app.quit).toHaveBeenCalledTimes(1);
    expect(app.listenerCount('second-instance')).toBe(0);
    expect(showErrorBox).not.toHaveBeenCalled();
  });
});

describe('a stop asked of the running app', () => {
  const FLAGGED = ['/Conduit.exe', STOP_ALL_AGENTS_FLAG];
  const setup = () => {
    const owner = { isMinimized: () => true, restore: vi.fn(), show: vi.fn(), focus: vi.fn() };
    const confirm = vi.fn(async (_owner: typeof owner | undefined) => false);
    const stop = vi.fn(async () => {});
    const failed = vi.fn();
    const runner = createStopAllRunner({ stop, failed });
    const launch = (argv: readonly string[]) => stopFromJumpList(argv, { owner, runner, confirm });
    return { owner, confirm, stop, failed, runner, launch };
  };

  it('owns warm confirmation with the focused window and stops only after accepting', async () => {
    const { owner, confirm, stop, launch } = setup();
    expect(launch(FLAGGED)).toBe(true);
    expect(confirm).toHaveBeenCalledWith(owner);
    expect([owner.restore, owner.show, owner.focus].map((f) => f.mock.calls.length)).toEqual([
      1, 1, 1,
    ]);
    await new Promise((resolve) => setImmediate(resolve));
    expect(stop).not.toHaveBeenCalled();
    confirm.mockResolvedValue(true);
    launch(FLAGGED);
    await vi.waitFor(() => expect(stop).toHaveBeenCalledOnce());
  });

  it('leaves any other launch to the open-file path', () => {
    const { owner, confirm, launch } = setup();
    expect(launch(['/Conduit.exe', '/workspace'])).toBe(false);
    expect(confirm).not.toHaveBeenCalled();
    expect(owner.focus).not.toHaveBeenCalled();
  });

  it('asks once while a stop is under way, and again after it failed', async () => {
    const { owner, confirm, stop, failed, launch } = setup();
    confirm.mockResolvedValue(true);
    stop.mockRejectedValueOnce(new Error('no service'));
    launch(FLAGGED);
    expect(launch(FLAGGED)).toBe(true);
    expect(confirm).toHaveBeenCalledOnce();
    expect(owner.focus).toHaveBeenCalledOnce();
    await vi.waitFor(() => expect(failed).toHaveBeenCalledExactlyOnceWith(new Error('no service')));
    await new Promise((resolve) => setImmediate(resolve));
    launch(FLAGGED);
    expect(confirm).toHaveBeenCalledTimes(2);
  });

  it('runs one request at a time, whoever asks', () => {
    const { runner } = setup();
    const first = vi.fn(() => new Promise<boolean>(() => {}));
    const second = vi.fn(async () => true);
    runner.run(first);
    runner.run(second);
    expect(runner.pending()).toBe(true);
    expect(second).not.toHaveBeenCalled();
  });
});

describe('Jump List stop task', () => {
  it('launches the installed app with the headless flag and its icon', () => {
    expect(STOP_ALL_AGENTS_FLAG).toBe('--stop-all-agents');
    expect(jumpListTasks('/installed/Conduit.exe')).toEqual([
      {
        program: '/installed/Conduit.exe',
        arguments: '--stop-all-agents',
        title: 'Stop all agents…',
        description: 'Stop every agent Conduit is running in the background',
        iconPath: '/installed/Conduit.exe',
        iconIndex: 0,
      },
    ]);
  });

  it('quits on cancel without stopping agents', async () => {
    const trace: string[] = [];
    expect(
      await runStopAllAgents({
        confirm: async () => {
          trace.push('confirm');
          return false;
        },
        stopAll: async () => {
          trace.push('stop');
          return { ok: true };
        },
        error: async () => {
          trace.push('error');
        },
        secondInstanceArrived: () => false,
      }),
    ).toBe('quit');
    expect(trace).toEqual(['confirm']);
  });

  it('shows a failed stop before quitting', async () => {
    const trace: string[] = [];
    expect(
      await runStopAllAgents({
        confirm: async () => true,
        stopAll: async () => {
          trace.push('stop');
          return { ok: false, reason: 'permission denied' };
        },
        error: async (message) => {
          trace.push(message);
        },
        secondInstanceArrived: () => false,
      }),
    ).toBe('quit');
    expect(trace).toEqual(['stop', 'permission denied']);
  });

  it.each([false, true])(
    'relaunches for a second instance received while confirmation is open (accept=%s)',
    async (accepted) => {
      let secondInstance = false;
      expect(
        await runStopAllAgents({
          confirm: async () => {
            secondInstance = true;
            return accepted;
          },
          stopAll: async () => ({ ok: true }),
          error: async () => {},
          secondInstanceArrived: () => secondInstance,
        }),
      ).toBe('relaunch');
    },
  );

  it('rechecks a second instance arriving while the failure dialog is open', async () => {
    let secondInstance = false;
    expect(
      await runStopAllAgents({
        confirm: async () => true,
        stopAll: async () => ({ ok: false }),
        error: async () => {
          secondInstance = true;
        },
        secondInstanceArrived: () => secondInstance,
      }),
    ).toBe('relaunch');
  });
});
