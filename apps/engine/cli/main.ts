import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { intact, syncDirectory } from '@conduit/runtime/runtime-dir/prepare';
import { cloudOrigin } from '@conduit/workspace/cloud-origin';
import { engine } from './engine';
import {
  installLock,
  launcherKey,
  launcherText,
  pendingRelease,
  previousRelease,
  publishFile,
} from './launcher';
import { login } from './login';
import { logout } from './logout';
import { status } from './status';
import { uninstall } from './uninstall';

function configuredOrigin(root: string) {
  const origin = cloudOrigin({
    CONDUIT_CLOUD_ORIGIN: readFileSync(join(root, 'origin'), 'utf8').trim(),
  });
  if (!origin) throw Error('Missing Cloud origin.');
  return origin;
}
export async function main() {
  const [command, ...rest] = process.argv.slice(2);
  const removeData = command === 'uninstall' && rest.length === 1 && rest[0] === '--remove-data';
  if ((rest.length && !removeData) || !['login', 'logout', 'status', 'uninstall'].includes(command))
    throw Error('Usage: conduit login | logout | status | uninstall [--remove-data]');
  // argv retains the path through a symlinked share directory. __dirname
  // points at its physical destination, which need not be beside bin.
  const root = dirname(process.argv[1]);
  const releases = dirname(root);
  const self = basename(root);
  const win = process.platform === 'win32';
  const launcher = join(releases, '..', '..', 'bin', win ? 'conduit.cmd' : 'conduit');
  if (command === 'uninstall')
    return installLock(() => uninstall(root, launcher, configuredOrigin(root), removeData));
  const clear = async () => {
    await rm(join(releases, 'switch-version'), { force: true });
    await syncDirectory(releases);
  };
  const start = async () => {
    const origin = configuredOrigin(root);
    return { origin, api: await engine(root, origin, { command: launcher }) };
  };
  // Serialize startup only. Waiting for a login code must not block updates.
  const waitMs = 45_000;
  const result = await installLock(
    async () => {
      const active = (await launcherKey(launcher, win))?.key;
      const pending = await pendingRelease(releases);
      const target = pending ?? active;
      if (target && target !== self) {
        if (await intact(join(releases, target))) return { handoff: target };
        if (!pending || active !== self || !(await previousRelease(launcher, releases, win)))
          throw Error('Incomplete Conduit update. Run the installer again.');
        const ready = await start();
        await clear();
        return ready;
      }
      if (!pending) return start();
      const previous = await previousRelease(launcher, releases, win);
      if (!(await intact(root))) throw Error('Incomplete Conduit update. Run the installer again.');
      let ready: Awaited<ReturnType<typeof start>>;
      try {
        ready = await start();
      } catch (error) {
        if (!previous || active === self) throw error;
        const api = await engine(previous.dir, previous.origin, {
          target: previous.version,
          command: launcher,
        });
        await clear();
        return { origin: previous.origin, api };
      }
      await publishFile(launcher, launcherText(self, win), 0o700);
      await clear();
      return ready;
    },
    undefined,
    waitMs,
  );
  const run = async ({ api, origin }: Awaited<ReturnType<typeof start>>) => {
    if (command === 'login') await login(api, origin, console.log);
    else if (command === 'logout') await logout(api, console.log);
    else await status(api, console.log);
  };
  if ('handoff' in result) {
    const next = join(releases, result.handoff);
    const handoff = spawnSync(
      join(next, 'runtime', win ? 'node.exe' : 'node'),
      [join(next, 'conduit.js'), command],
      { stdio: 'inherit' },
    );
    // A staged CLI can exit before reaching its own rollback code. Once
    // the marker is gone the user command may have run, so never replay it.
    if ((await pendingRelease(releases)) === result.handoff) {
      const recovered = await installLock(
        async () => {
          if (
            (await pendingRelease(releases)) !== result.handoff ||
            (await launcherKey(launcher, win))?.key !== self ||
            !(await previousRelease(launcher, releases, win))
          )
            return null;
          const ready = await start();
          await clear();
          return ready;
        },
        undefined,
        waitMs,
      );
      if (recovered) return run(recovered);
    }
    if (handoff.error) throw handoff.error;
    process.exitCode = handoff.status ?? 1;
    return;
  }
  return run(result);
}
if (require.main === module)
  void main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
