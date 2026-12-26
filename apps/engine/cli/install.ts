import { cp, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { delimiter, join, resolve } from 'node:path';
import {
  intact,
  publishDirectory,
  sealDirectory,
  syncDirectory,
} from '@conduit/runtime/runtime-dir/prepare';
import { cloudOrigin } from '@conduit/workspace/cloud-origin';
import { version } from '../../../package.json';
import { checkProfile, engine, inspectEngine, profile, runtimeUsers } from './engine';
import {
  checkPending,
  installLock,
  launcherKey,
  launcherText,
  originKey,
  previousRelease,
  publishFile,
} from './launcher';
import { login } from './login';
import { cleanInstallStages, cleanRuntimes, collectReleases } from './releases';
import { startsWithComputer } from './service';
import { checkRollback, RepairRequired, switchEngine } from './switch';

export async function install(kit = __dirname, configure = true) {
  const [base, url, expected, digest, option, ...rest] = process.argv.slice(2);
  if (rest.length || (option !== undefined && option !== '--use-lite'))
    throw Error('Unknown installer option. Expected --use-lite.');
  const mode = option === '--use-lite' ? 'use-lite' : 'install';
  const origin = cloudOrigin({ CONDUIT_CLOUD_ORIGIN: url });
  if (!origin || version !== expected || !/^[a-f0-9]{64}$/.test(digest))
    throw Error('Invalid release or Cloud origin.');
  const prefix = resolve(base);
  const releases = join(prefix, 'share', 'conduit-lite');
  const bin = join(prefix, 'bin');
  const win = process.platform === 'win32';
  const command = join(bin, win ? 'conduit.cmd' : 'conduit');
  await installLock(async () => {
    await checkPending(releases);
    const previous = await previousRelease(command, releases, win);
    const { live, damaged } = await inspectEngine(origin, version, mode);
    checkRollback(process.env.CONDUIT_LITE_UPDATING === '1', previous, live);
    if (!previous && live)
      console.error(
        'Previous installation files are missing. If startup fails, run the installer again.',
      );
    let key = `${version}-${digest}-${originKey(origin)}`;
    // Never move a launcher’s target out of the way. A repair can publish
    // alongside the damaged copy and switch the command atomically.
    const current = (await launcherKey(command, win))?.key;
    if (current === key && !previous?.complete) key += '.repair';
    else if (current === `${key}.repair` && previous?.complete) key = current;
    const release = join(releases, key);
    await mkdir(releases, { recursive: true, mode: 0o700 });
    await mkdir(bin, { recursive: true });
    await cleanInstallStages(releases, command);
    if (!(previous?.dir === release && previous.complete) && !(await intact(release))) {
      const stage = await mkdtemp(join(releases, '.install-'));
      try {
        await cp(kit, stage, {
          recursive: true,
          filter: (p) => p !== join(kit, 'bundle') && p !== join(kit, 'bundle.tar.gz'),
        });
        await writeFile(join(stage, 'origin'), origin, { mode: 0o600 });
        await sealDirectory(stage);
        await publishDirectory(stage, release);
      } finally {
        await rm(stage, { recursive: true, force: true });
      }
    }

    const script = launcherText(key, win);
    let stopStarted: (() => Promise<void>) | undefined;
    const pending = join(releases, 'switch-version');
    const stop = new AbortController();
    const interrupt = () => stop.abort(Error('Installation interrupted.'));
    process.on('SIGHUP', interrupt);
    process.on('SIGINT', interrupt);
    process.on('SIGTERM', interrupt);
    try {
      await publishFile(pending, key, 0o600);
      await switchEngine(
        async () => {
          const api = await engine(release, origin, {
            command,
            mode,
            started(stop) {
              stopStarted = stop;
            },
          });
          const state = await api.state();
          if (damaged && (await checkProfile(profile(), version, mode)))
            await publishFile(
              join(profile(), 'profile-version'),
              JSON.stringify({ form: 'lite', version }),
              0o600,
            );
          if (state.state === 'connected' && state.origin !== origin)
            throw Error('Already connected to another Cloud. Run conduit logout first.');
        },
        () => publishFile(command, script, 0o700),
        async () => {
          await stopStarted?.();
          if (previous)
            await engine(previous.dir, previous.origin, {
              target: previous.version,
              mode,
              command,
            });
          await rm(pending, { force: true });
        },
        stop.signal,
      );
    } finally {
      process.off('SIGINT', interrupt);
      process.off('SIGTERM', interrupt);
      process.off('SIGHUP', interrupt);
    }
    await rm(pending, { force: true });
    await syncDirectory(releases);
    // On a repair, the launcher points to this version already. Keep the
    // last rollback release until another version replaces it.
    if (previous?.dir !== release) {
      try {
        const used = await runtimeUsers();
        if (mode !== 'use-lite')
          await cleanRuntimes(join(profile(), 'runtime'), version, previous?.version, used);
        // A repair can reuse a running engine whose update worker still lives in an earlier release.
        if (live?.serverVersion !== version)
          await collectReleases(releases, release, previous?.dir, used);
      } catch {
        console.error('Could not clean old releases. Cleanup will retry on the next update.');
      }
    }
    if (!configure || process.env.CONDUIT_LITE_UPDATING === '1') return;
    const service = startsWithComputer(command);
    if (service) {
      try {
        await service.set(true);
        if (service.boot) console.log(`To start before sign-in, run ${service.boot}`);
      } catch {
        console.error(
          'Conduit is running. Automatic startup could not be enabled. Run the installer again in your desktop session.',
        );
      }
    }
    console.log(`Installed ${command}`);
    if (!win && !process.env.PATH?.split(delimiter).includes(bin))
      console.log(
        `To use conduit in this shell, run export PATH='${bin.replaceAll("'", "'\\''")}':"$PATH"`,
      );
  });
  if (configure && process.env.CONDUIT_LITE_UPDATING !== '1') {
    const { pipe } = await inspectEngine(origin);
    await login(pipe.api, origin, console.log);
  }
}
if (require.main === module)
  void install().catch((error) => {
    console.error(error.message);
    process.exitCode = error instanceof RepairRequired ? 78 : 1;
  });
