import { createHash, randomUUID } from 'node:crypto';
import { lstat, open, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

const receipt = '.conduit-files.json';
export async function syncDirectory(dir: string) {
  if (process.platform === 'win32') return;
  const handle = await open(dir, 'r');
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}
async function inventory(root: string, flush: boolean) {
  const files: [string, string, number][] = [];
  async function scan(dir: string) {
    const entries = await readdir(join(root, dir), { withFileTypes: true });
    for (const entry of entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
      const name = join(dir, entry.name);
      if (name === receipt) continue;
      const path = join(root, name);
      if (entry.isDirectory()) {
        await scan(name);
        continue;
      }
      if (!entry.isFile()) throw Error('Unexpected installer entry.');
      const file = await open(path, flush && process.platform === 'win32' ? 'r+' : 'r');
      try {
        const hash = createHash('sha256');
        for await (const chunk of file.createReadStream({ autoClose: false })) hash.update(chunk);
        files.push([name, hash.digest('hex'), (await file.stat()).mode & 0o111]);
        if (flush) await file.sync();
      } finally {
        await file.close();
      }
    }
    if (flush) await syncDirectory(join(root, dir));
  }
  await scan('');
  return JSON.stringify(files);
}
export async function sealDirectory(dir: string) {
  const data = await inventory(dir, true);
  await writeFile(join(dir, receipt), data, { mode: 0o600, flag: 'wx', flush: true });
  await syncDirectory(dir);
}
export async function intact(dir: string) {
  try {
    if (!(await lstat(dir)).isDirectory() || !(await lstat(join(dir, receipt))).isFile())
      return false;
    const expected = await readFile(join(dir, receipt), 'utf8');
    return expected === (await inventory(dir, false));
  } catch {
    return false;
  }
}
// Keep a damaged copy until its complete replacement has been published.
export async function publishDirectory(stage: string, target: string) {
  const old = `${target}.tmp-${process.pid}-${randomUUID()}`;
  let moved = false;
  try {
    try {
      await rename(target, old);
      moved = true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    await rename(stage, target);
  } catch (error) {
    if (moved) await rename(old, target);
    throw error;
  }
  await syncDirectory(dirname(target));
  if (moved) await rm(old, { recursive: true, force: true });
}
