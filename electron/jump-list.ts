export const STOP_ALL_AGENTS_FLAG = '--stop-all-agents';

export function jumpListTasks(execPath: string): Electron.Task[] {
  return [
    {
      program: execPath,
      arguments: STOP_ALL_AGENTS_FLAG,
      title: 'Stop all agents…',
      description: 'Stop every agent Conduit is running in the background',
      iconPath: execPath,
      iconIndex: 0,
    },
  ];
}

export async function runStopAllAgents(deps: {
  confirm(): Promise<boolean>;
  stopAll(): Promise<{ ok: boolean; reason?: string }>;
  error(message: string): Promise<void>;
  secondInstanceArrived(): boolean;
}): Promise<'quit' | 'relaunch'> {
  if (await deps.confirm()) {
    const result = await deps.stopAll();
    if (!result.ok) await deps.error(result.reason ?? 'The agents could not be stopped.');
  }
  return deps.secondInstanceArrived() ? 'relaunch' : 'quit';
}

/** False when this launch ends here: another instance runs, or it only came to stop the agents. */
export function claimStartup(d: {
  app: Pick<Electron.App, 'isPackaged' | 'requestSingleInstanceLock' | 'quit' | 'setUserTasks'>;
  platform: string;
  argv: readonly string[];
  execPath: string;
  stopHeadless(): void;
}): boolean {
  if (!d.app.requestSingleInstanceLock()) {
    d.app.quit();
    return false;
  }
  if (d.app.isPackaged && d.platform === 'win32') d.app.setUserTasks(jumpListTasks(d.execPath));
  if (!d.argv.includes(STOP_ALL_AGENTS_FLAG)) return true;
  d.stopHeadless();
  return false;
}

export interface StopAllRunner {
  pending(): boolean;
  run(confirm: () => Promise<boolean>): void;
}

/** Stops all agents from outside a window, one request at a time. */
export function createStopAllRunner(d: {
  stop(): Promise<void>;
  failed(error: unknown): void;
}): StopAllRunner {
  let pending = false;
  return {
    pending: () => pending,
    run(confirm) {
      if (pending) return;
      pending = true;
      void (async () => {
        if (await confirm()) await d.stop();
      })()
        .catch(d.failed)
        .finally(() => {
          pending = false;
        });
    },
  };
}

type OwnerWindow = Pick<Electron.BrowserWindow, 'isMinimized' | 'restore' | 'show' | 'focus'>;

/** A second launch from the Jump List. False when the launch asked for something else. */
export function stopFromJumpList<W extends OwnerWindow>(
  argv: readonly string[],
  d: {
    owner: W | undefined;
    runner: StopAllRunner;
    confirm(owner: W | undefined): Promise<boolean>;
  },
): boolean {
  if (!argv.includes(STOP_ALL_AGENTS_FLAG)) return false;
  if (d.runner.pending()) return true;
  if (d.owner) {
    if (d.owner.isMinimized()) d.owner.restore();
    d.owner.show();
    d.owner.focus();
  }
  d.runner.run(() => d.confirm(d.owner));
  return true;
}
