import { randomUUID } from 'node:crypto';
import { readdir, rename, rm } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path';
import { releaseKey } from './launcher';

function usedByTerminal(dir: string, paths: string[]) {
  return paths.some((path) => {
    if (!isAbsolute(path)) return path.includes(dir + sep);
    const part = relative(dir, path);
    return !isAbsolute(part) && part !== '..' && !part.startsWith(`..${sep}`);
  });
}
/** The installed releases, each in its own directory. */
export async function releaseDirs(releases: string) {
  return (await readdir(releases, { withFileTypes: true }))
    .filter((item) => item.isDirectory() && releaseKey.test(item.name))
    .map(({ name }) => ({ name, path: join(releases, name) }));
}

export async function collectReleases(
  releases: string,
  active: string,
  previous?: string,
  inUse: string[] = [],
) {
  for (const { path } of await releaseDirs(releases)) {
    if (path === active || path === previous || usedByTerminal(path, inUse)) continue;
    const files = await readdir(path);
    if (['origin', 'install.js', 'conduit.js'].every((name) => files.includes(name)))
      await rm(path, { recursive: true, force: true });
  }
}

// Stages and temporary launchers are created only under the exclusive install lock.
export async function cleanInstallStages(releases: string, command: string) {
  for (const item of await readdir(releases, { withFileTypes: true })) {
    const backup = /^(.+)\.tmp-[1-9]\d{0,9}-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.exec(
      item.name,
    );
    if (item.isDirectory() && backup && releaseKey.test(backup[1]))
      await rm(join(releases, item.name), { recursive: true, force: true });
    if (item.isDirectory() && /^\.install-[a-zA-Z0-9]{6}$/.test(item.name))
      await rm(join(releases, item.name), { recursive: true, force: true });
    if (item.isFile() && /^switch-version\.[a-f0-9-]{36}$/.test(item.name))
      await rm(join(releases, item.name), { force: true });
  }
  const prefix = `${basename(command)}.`;
  for (const entry of await readdir(dirname(command), { withFileTypes: true })) {
    if (
      entry.isFile() &&
      entry.name.startsWith(prefix) &&
      /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(entry.name.slice(prefix.length))
    )
      await rm(join(dirname(command), entry.name), { force: true });
  }
}
export async function cleanRuntimes(
  root: string,
  active: string,
  previous: string | undefined,
  inUse: string[],
) {
  for (const item of await readdir(root, { withFileTypes: true })) {
    if (
      !item.isDirectory() ||
      !/^\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]+)?$/.test(item.name) ||
      item.name === active ||
      item.name === previous
    )
      continue;
    const dir = join(root, item.name);
    if (usedByTerminal(dir, inUse)) continue;
    const files = await readdir(join(dir, 'server')).catch(() => [] as string[]);
    if (!files.includes('supervise.js')) continue;
    const trash = `${dir}.tmp-${process.pid}-${randomUUID()}`;
    try {
      await rename(dir, trash);
    } catch {
      continue;
    }
    await rm(trash, { recursive: true, force: true });
  }
}
