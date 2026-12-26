import type { Dirent } from 'node:fs';
import { type FileHandle, lstat, open, readdir, readlink } from 'node:fs/promises';
import path from 'node:path';
import { isCode } from './place-new';

const CHUNK = 1024 * 1024;
const AT_ONCE = 16;
const windows = process.platform === 'win32';

async function fill(file: FileHandle, into: Buffer): Promise<number> {
  let have = 0;
  while (have < into.length) {
    const { bytesRead } = await file.read(into, have, into.length - have, null);
    if (bytesRead === 0) break;
    have += bytesRead;
  }
  return have;
}

/** How `copy` relates to `file`: the same bytes, only the first part of them, or something else. */
export async function compareFiles(file: string, copy: string): Promise<'same' | 'part' | 'other'> {
  const a = await open(file, 'r');
  try {
    const b = await open(copy, 'r');
    try {
      const [left, right] = [Buffer.allocUnsafe(CHUNK), Buffer.allocUnsafe(CHUNK)];
      for (;;) {
        const [has, copied] = [await fill(a, left), await fill(b, right)];
        if (copied > has || !left.subarray(0, copied).equals(right.subarray(0, copied)))
          return 'other';
        if (copied < has) return 'part';
        if (has < CHUNK) return 'same';
      }
    } finally {
      await b.close();
    }
  } finally {
    await a.close();
  }
}

const sorted = async (folder: string) =>
  (await readdir(folder, { withFileTypes: true })).sort((a, b) => (a.name < b.name ? -1 : 1));

/** Both hold the same names with the same content. A link counts as itself. What is neither file, folder nor link never does. */
export async function isAlike(a: string, b: string): Promise<boolean> {
  const [left, right] = await Promise.all([lstat(a), lstat(b)]);
  if (left.isSymbolicLink() && right.isSymbolicLink())
    return (await readlink(a)) === (await readlink(b));
  if (left.isFile() && right.isFile())
    return left.size === right.size && (await compareFiles(a, b)) === 'same';
  if (!left.isDirectory() || !right.isDirectory()) return false;
  const [names, others] = await Promise.all([sorted(a), sorted(b)]);
  if (names.length !== others.length || names.some((e, i) => e.name !== others[i].name))
    return false;
  for (const { name } of names)
    if (!(await isAlike(path.join(a, name), path.join(b, name)))) return false;
  return true;
}

async function sync(at: string, flags: string): Promise<void> {
  const handle = await open(at, flags);
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

/** The names in a folder are on the disk once this settles. Windows can't be asked to, nor can some network drives. */
export async function flushFolder(folder: string): Promise<void> {
  if (windows) return;
  try {
    await sync(folder, 'r');
  } catch (error) {
    if (!isCode(error, 'EINVAL', 'ENOTSUP', 'EOPNOTSUPP')) throw error;
  }
}

/** An item and all it holds is on the disk once this settles, so another copy of it may go. */
export async function flush(top: string): Promise<void> {
  const files: string[] = [];
  const folders: string[] = [];
  async function add(at: string, entry: Pick<Dirent, 'isDirectory' | 'isFile'>) {
    if (entry.isFile()) files.push(at);
    if (!entry.isDirectory()) return;
    folders.push(at);
    for (const e of await readdir(at, { withFileTypes: true })) await add(path.join(at, e.name), e);
  }
  await add(top, await lstat(top));
  const work = async () => {
    for (let at = files.pop(); at; at = files.pop())
      try {
        await sync(at, windows ? 'r+' : 'r');
      } catch (error) {
        // Windows flushes only what is open for writing, and a read-only file can't be.
        if (!windows || !isCode(error, 'EPERM', 'EACCES')) throw error;
      }
  };
  await Promise.all(Array.from({ length: AT_ONCE }, work));
  for (const folder of folders) await flushFolder(folder);
}
