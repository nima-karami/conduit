import { createHash, randomUUID } from 'node:crypto';
import { lstat, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as sleep } from 'node:timers/promises';
import { intact, syncDirectory } from '@conduit/runtime/runtime-dir/prepare';
import { cloudOrigin } from '@conduit/workspace/cloud-origin';
import { checkVersion, profile, runtimeIntact } from './engine';

export function launcherText(key: string, win: boolean) {
  const rel = `../share/conduit-lite/${key}`;
  return win
    ? `@echo off\r\n"%~dp0${rel}/runtime/node.exe" "%~dp0${rel}/conduit.js" %*\r\n`
    : `#!/bin/sh\nroot="$(dirname "$0")/${rel}"\nexec "$root/runtime/node" "$root/conduit.js" "$@"\n`;
}
export const releaseKey =
  /^(\d+\.\d+\.\d+(?:-[A-Za-z0-9.-]+)?)-[a-f0-9]{64}-[a-f0-9]{16}(?:\.repair)?$/;
export async function launcherKey(command: string, win: boolean) {
  const stat = await lstat(command).catch((error) => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  if (!stat || (stat.isFile() && stat.size === 0)) return null;
  const body = stat.isFile() && stat.size < 2048 ? await readFile(command, 'utf8') : '';
  const key = body.match(/\.\.\/share\/conduit-lite\/([\w.-]+)/)?.[1] ?? '';
  const version = releaseKey.exec(key)?.[1];
  if (!version || body !== launcherText(key, win))
    throw Error(
      `Refusing to replace another program at ${command}. Move it or choose a different installation prefix.`,
    );
  return { key, version };
}
export function originKey(origin: string) {
  return createHash('sha256').update(origin).digest('hex').slice(0, 16);
}
export async function previousRelease(
  command: string,
  releases: string,
  win: boolean,
  userData = profile(),
) {
  const current = await launcherKey(command, win);
  if (!current) return null;
  const { key, version } = current;
  checkVersion(version);
  const dir = join(releases, key);
  const saved = await readFile(join(dir, 'origin'), 'utf8').catch(() => null);
  if (!saved) return null;
  const origin = cloudOrigin({ CONDUIT_CLOUD_ORIGIN: saved });
  if (!origin) return null;
  const complete = await intact(dir);
  if (!complete) {
    // Only the verified profile runtime is usable when release files are damaged.
    if (
      !key.replace(/\.repair$/, '').endsWith(`-${originKey(origin)}`) ||
      !(await runtimeIntact(userData, version))
    )
      return null;
  }
  return { dir, version, origin, complete };
}
// An OS-backed lock is released even if the installer dies mid-copy.
export async function installLock<T>(run: () => Promise<T>, home = homedir(), waitMs = 0) {
  const db = new DatabaseSync(join(home, '.conduit-lite-install.sqlite'));
  try {
    const deadline = Date.now() + waitMs;
    for (;;) {
      try {
        db.exec('BEGIN EXCLUSIVE');
        break;
      } catch (error) {
        if (
          !(error instanceof Error && 'errcode' in error && [5, 6].includes(Number(error.errcode)))
        )
          throw error;
        if (Date.now() < deadline) {
          await sleep(100);
          continue;
        }
        throw Error(
          'Another Conduit installation is in progress. Wait for it to finish, then retry.',
        );
      }
    }
    return await run();
  } finally {
    db.close();
  }
}
// A crash between starting the replacement and publishing its launcher must
// not let the old command open a newer profile on the next boot.
export async function pendingRelease(releases: string, installing = false) {
  const file = join(releases, 'switch-version');
  const current = await readFile(file, 'utf8').catch((error) => {
    if (error.code === 'ENOENT' || (installing && error.code === 'EACCES')) return null;
    throw error;
  });
  if (!current) return null;
  if (releaseKey.test(current)) return current;
  if (!/^\d+\.\d+\.\d+(?:-[A-Za-z0-9.-]+)?$/.test(current)) {
    if (installing) return null;
    throw Error('Incomplete update. Run the Conduit installer again.');
  }
  checkVersion(current);
  return null;
}
export async function checkPending(releases: string) {
  const key = await pendingRelease(releases, true);
  if (key) checkVersion(releaseKey.exec(key)?.[1] ?? '');
}
export async function publishFile(path: string, body: string, mode: number) {
  const tmp = `${path}.${randomUUID()}`;
  try {
    await writeFile(tmp, body, { mode, flag: 'wx', flush: true });
    await rename(tmp, path);
    await syncDirectory(dirname(path));
  } finally {
    await rm(tmp, { force: true });
  }
}
