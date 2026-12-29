import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { lstat, readdir, readFile, rm, rmdir } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as sleep } from 'node:timers/promises';
import { spawn } from '@conduit/node-support/start-process';
import { powershellEnv } from '../windows-powershell';
import { engine, inspectEngine, profile } from './engine';
import { launcherKey } from './launcher';
import { releaseDirs } from './releases';
import { startsWithComputer } from './service';
import { acknowledgeRemovalWarning, removalWarning } from './status';
import { currentUpdate } from './update-state';

async function confirm(prompt: string) {
  if (!process.stdin.isTTY)
    throw Error('Run conduit uninstall in an interactive terminal to confirm.');
  const input = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return /^(y|yes)$/i.test((await input.question(`${prompt} [y/N] `)).trim());
  } finally {
    input.close();
  }
}

async function assertLite(dir: string) {
  if (!(await lstat(dir)).isDirectory()) throw Error('Expected a Lite data directory.');
  const saved = JSON.parse(await readFile(join(dir, 'profile-version'), 'utf8'));
  if (saved?.form !== 'lite') throw Error('Cannot uninstall Conduit Desktop with this command.');
}

async function removeWindowsPath(releases: string, bin: string) {
  const marker = join(releases, 'windows-path');
  const owned = await readFile(marker, 'utf8').catch((error) => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  if (owned !== bin) return;
  execFileSync(
    'powershell.exe',
    [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      `
    $ErrorActionPreference='Stop'
    $entries = [Collections.Generic.List[string]]::new()
    $entries.AddRange([string[]]([Environment]::GetEnvironmentVariable('Path','User') -split ';'))
    if ($entries.Remove($env:CONDUIT_REMOVE_BIN)) {
      [Environment]::SetEnvironmentVariable('Path',($entries -join ';'),'User')
    }`,
    ],
    { windowsHide: true, env: { ...powershellEnv(), CONDUIT_REMOVE_BIN: bin } },
  );
  await rm(marker);
}

// Windows keeps the running node.exe locked. Delete just that executable on exit.
async function removeRunningBinary(root: string) {
  const child = spawn(
    'powershell.exe',
    [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      `
   Wait-Process -Id $env:CONDUIT_PARENT -ErrorAction SilentlyContinue
   $dir=$env:CONDUIT_REMOVE_RELEASE
   Remove-Item -LiteralPath (Join-Path $dir 'runtime/node.exe') -Force
   [IO.Directory]::Delete((Join-Path $dir 'runtime'))
   [IO.Directory]::Delete($dir)
 `,
    ],
    {
      env: {
        ...powershellEnv(),
        CONDUIT_PARENT: String(process.pid),
        CONDUIT_REMOVE_RELEASE: root,
      },
      detached: true,
      windowsHide: true,
      stdio: 'ignore',
    },
  );
  await new Promise<void>((resolve, reject) => {
    child.once('error', reject);
    child.once('spawn', resolve);
  });
  child.unref();
}

async function needsRemoval(dir: string, origin: string) {
  const folder = join(dir, 'network', 'device');
  const membership = join(folder, 'device.json');
  if (existsSync(membership)) {
    try {
      const saved = JSON.parse(await readFile(membership, 'utf8'));
      if (saved?.id && saved.certificate) return true;
    } catch (error) {
      if (error instanceof SyntaxError) return true;
      throw error;
    }
  }
  const file = join(folder, 'removals.sqlite');
  if (!existsSync(file)) return false;
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    return !!db.prepare('SELECT 1 FROM removals WHERE origin=? LIMIT 1').get(origin);
  } finally {
    db.close();
  }
}

// Windows keeps a folder while the terminal core runs from it. Retried as a whole: rm's own
// maxRetries multiplies with folder depth and can run for an hour.
export async function removeData(dir: string, { remove = rm, waitMs = 30_000 } = {}) {
  const deadline = Date.now() + waitMs;
  for (;;) {
    try {
      return await remove(dir, { recursive: true, force: true });
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code ?? '';
      if (!['EBUSY', 'EPERM', 'ENOTEMPTY'].includes(code)) throw error;
      if (Date.now() >= deadline)
        throw Error(
          `Removed Conduit Lite, but some of its data is still in use. Restart this computer, then delete ${dir}.`,
        );
      await sleep(200);
    }
  }
}

export async function uninstall(
  root: string,
  command: string,
  origin: string,
  deleteData: boolean,
  ask = confirm,
) {
  const win = process.platform === 'win32';
  const releases = dirname(root);
  const dir = profile();
  const check = async () => {
    await assertLite(dir);
    if ((await launcherKey(command, win))?.key !== basename(root))
      throw Error('Run uninstall from the installed Lite launcher.');
  };
  await check();
  if (currentUpdate(root)) throw Error('Wait for the update to finish before uninstalling.');
  const { live, pipe, hello } = await inspectEngine(origin);
  let owner = live?.supervisor?.terminal;
  if (live && !owner) throw Error('Stop the Lite engine before uninstalling.');
  if (
    owner &&
    (await pipe.hasAgents(owner)) &&
    !(await ask('Agents are running. Stop them and uninstall Conduit Lite?'))
  )
    return;
  if (deleteData && !(await ask(`Permanently delete all Conduit data in ${dir}?`))) return;
  await check();
  const warn = () => console.warn(removalWarning);
  if (!owner) {
    let attempted = false;
    try {
      if (await needsRemoval(dir, origin)) {
        attempted = true;
        await engine(root, origin, { command });
      }
    } catch {
      attempted = true;
    }
    if (attempted) {
      const running = await hello();
      if (running && running.form !== 'lite') throw Error('Cannot uninstall Conduit Desktop.');
      owner = running?.supervisor?.terminal;
      if (!owner) warn();
      else if (await pipe.hasAgents(owner)) throw Error('An agent started. Run uninstall again.');
    }
  }
  if (owner) {
    await pipe.leaveForUninstall(owner);
    const state = await pipe.api.state();
    if (state.state !== 'signed_out') throw Error('Conduit did not sign out. Try again.');
    if (state.removalPending || state.removalFailed) warn();
    await acknowledgeRemovalWarning(pipe.api, state);
    await pipe.stopAll(owner);
    const deadline = Date.now() + 15000;
    while (await hello()) {
      if (Date.now() >= deadline) throw Error('Conduit did not stop. Try again.');
      await sleep(100);
    }
  }
  if (await hello()) throw Error('Conduit restarted. Try again.');
  await check();
  await startsWithComputer(command)?.set(false);
  if (win) await removeWindowsPath(releases, dirname(command));
  for (const { name, path } of await releaseDirs(releases)) {
    if (win && name === basename(root)) {
      for (const file of await readdir(path)) {
        if (file !== 'runtime') await rm(join(path, file), { recursive: true, force: true });
      }
      for (const file of await readdir(join(path, 'runtime'))) {
        if (file !== 'node.exe')
          await rm(join(path, 'runtime', file), { recursive: true, force: true });
      }
      await removeRunningBinary(path);
    } else await rm(path, { recursive: true, force: true });
  }
  for (const file of ['switch-version', 'update-result.json', 'update-state.sqlite'])
    await rm(join(releases, file), { force: true });
  await rm(command);
  if (!win)
    await rmdir(releases).catch((error) => {
      if (error.code !== 'ENOTEMPTY') throw error;
    });
  if (deleteData) {
    await assertLite(dir);
    await removeData(dir);
    console.log(`Removed Conduit Lite and its data in ${dir}.`);
  } else console.log(`Removed Conduit Lite. Your data remains in ${dir}.`);
}
