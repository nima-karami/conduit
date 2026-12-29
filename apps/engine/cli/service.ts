import { existsSync } from 'node:fs';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { homedir, userInfo } from 'node:os';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { execFile } from '@conduit/node-support/start-process';
import { powershellEnv } from '../windows-powershell';
import { linux } from './service-linux';
import { macos } from './service-macos';
import { windows } from './service-windows';

const execute = async ([exe, ...args]: string[]) =>
  promisify(execFile)(exe, args, {
    env: powershellEnv(),
    windowsHide: true,
    timeout: 15000,
  });
export function createService(
  plan: ReturnType<typeof linux> & {
    daemon?: ReturnType<typeof macos>['daemon'];
    encoding?: BufferEncoding;
  },
  dryRun: boolean,
  run: (args: string[]) => Promise<unknown> = execute,
) {
  const daemon = plan.daemon;
  async function startsAtBoot() {
    if (!daemon) return false;
    try {
      return (await readFile(daemon.path, 'utf8')).includes(daemon.owner);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
      throw error;
    }
  }
  async function enabled() {
    if (dryRun) return existsSync(plan.path);
    try {
      await run(plan.query);
      return true;
    } catch (error) {
      if (typeof (error as NodeJS.ErrnoException).code === 'number') return false;
      throw error;
    }
  }

  return {
    boot: plan.boot,
    async get() {
      return (await startsAtBoot()) || enabled();
    },
    async set(on: boolean) {
      if (on) {
        await mkdir(dirname(plan.path), { recursive: true });
        await writeFile(plan.path, plan.text, { mode: 0o600, encoding: plan.encoding });
        if (!dryRun && !(await enabled())) for (const cmd of plan.enable) await run(cmd);
      } else {
        if (!dryRun && (await enabled())) for (const cmd of plan.disable) await run(cmd);
        await rm(plan.path, { force: true });
        if (daemon && (await startsAtBoot())) {
          const message = `To disable startup before sign-in, run ${daemon.remove}`;
          if (!dryRun) console.error(message);
          throw Error(message);
        }
      }
    },
  };
}
export function startsWithComputer(command = process.env.CONDUIT_LITE_COMMAND) {
  if (!command) return null;
  if (/[\r\n]/.test(command)) throw Error('Invalid launcher path');
  const home = homedir(),
    user = userInfo().username;
  const plan =
    process.platform === 'linux'
      ? linux(
          home,
          command,
          user,
          existsSync(join('/var/lib/systemd/linger', user)),
          process.env.XDG_CONFIG_HOME || undefined,
        )
      : process.platform === 'darwin'
        ? macos(home, command, user, userInfo().uid, process.env.XDG_CONFIG_HOME || undefined)
        : process.platform === 'win32'
          ? windows(home, command, `${process.env.USERDOMAIN}\\${user}`)
          : null;
  return plan && createService(plan, process.env.CONDUIT_LITE_DRY_RUN === '1');
}
