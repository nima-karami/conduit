import { closeSync, constants, fstatSync, openSync, readSync } from 'node:fs';
import { type FileHandle, lstat, open, realpath } from 'node:fs/promises';

// Opening a pipe waits for its other end, and four of those stop all file work of the process. Windows has no such flag.
const NO_WAIT = constants.O_NONBLOCK ?? 0;

const NOT_A_FILE = 'This is not a regular file.';
const STEP = 64 * 1024;

export type Opener = (path: string) => Promise<FileHandle>;

/** The type is asked of the opened file, so nothing can take its place in between. Rejects for anything but a file. */
export async function openRegular(path: string): Promise<FileHandle> {
  const file = await open(path, constants.O_RDONLY | NO_WAIT);
  try {
    if ((await file.stat()).isFile()) return file;
  } catch (error) {
    await file.close();
    throw error;
  }
  await file.close();
  throw new Error(NOT_A_FILE);
}

/** Opens a path that is already resolved and checked. Null when something else has taken its place since. */
export async function openResolved(path: string): Promise<FileHandle | null> {
  const file = await openRegular(path);
  try {
    const opened = await file.stat({ bigint: true });
    const real = await realpath(path);
    const there = await lstat(path, { bigint: true });
    if (real === path && opened.dev === there.dev && opened.ino === there.ino) return file;
  } catch (error) {
    await file.close();
    throw error;
  }
  await file.close();
  return null;
}

/** Its size is no limit: a file can grow meanwhile, and one that the system makes up says 0. */
function createCollector(size: number, max: number) {
  const parts: Buffer[] = [];
  let total = 0;
  const room = () => Buffer.allocUnsafe(Math.max(size + 1 - total, STEP));
  const read = {
    more: true,
    next: room(),
    add(count: number) {
      parts.push(read.next.subarray(0, count));
      total += count;
      read.more = count > 0 && total <= max;
      if (read.more) read.next = room();
    },
    result: () => (total > max ? total : Buffer.concat(parts, total)),
  };
  return read;
}

/** The whole file, or a size over `max` when it is larger: its own, or as far as it was read. */
export function readRegular(path: string): Promise<Buffer>;
export function readRegular(path: string, max: number, open?: Opener): Promise<Buffer | number>;
export async function readRegular(
  path: string,
  max = Infinity,
  open: Opener = openRegular,
): Promise<Buffer | number> {
  const file = await open(path);
  try {
    const { size } = await file.stat();
    if (size > max) return size;
    if (max === Infinity) return await file.readFile();
    const read = createCollector(size, max);
    while (read.more) read.add((await file.read(read.next, 0, read.next.length)).bytesRead);
    return read.result();
  } finally {
    await file.close();
  }
}

/** The same for a caller that can't wait. It holds up the whole process, so `max` has to be small. */
export function readRegularSync(path: string, max: number): Buffer | number {
  const file = openSync(path, constants.O_RDONLY | NO_WAIT);
  try {
    const stat = fstatSync(file);
    if (!stat.isFile()) throw new Error(NOT_A_FILE);
    if (stat.size > max) return stat.size;
    const read = createCollector(stat.size, max);
    while (read.more) read.add(readSync(file, read.next, 0, read.next.length, null));
    return read.result();
  } finally {
    closeSync(file);
  }
}
