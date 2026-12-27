import { randomUUID } from 'node:crypto';
import { lstatSync } from 'node:fs';
import { link, lstat, open, readlink, rename, symlink, unlink } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { arrived, STAGED_PREFIX, setOut } from '@conduit/workspace/on-its-way';
import { UNPLACED_FOLDER } from '@conduit/workspace/path-guard';
import { findPlace } from '@conduit/workspace/place';

export class TakenError extends Error {
  constructor() {
    super('A file or folder with that name already exists.');
  }
}
/** One of these faults of the system, or any of them when none is named. */
export const isCode = (error: unknown, ...codes: string[]) =>
  error instanceof Error &&
  'code' in error &&
  (codes.length === 0 || codes.includes(String(error.code)));

export const textOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** Something has this name, be it a link that leads nowhere. */
export const isTaken = (target: string) =>
  lstatSync(target, { throwIfNoEntry: false }) !== undefined;

/** A drive without hard links, or a file this user may not link to. */
const NO_LINK = ['EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'ENOSYS', 'EMLINK', 'EACCES'];

const infoOf = (path: string) => lstat(path, { bigint: true });
type Info = Awaited<ReturnType<typeof infoOf>>;

/** A name beside others that nobody else uses. No list shows it until `endWait`. */
export function waitingIn(folder: string): string {
  const name = `${STAGED_PREFIX}${randomUUID()}`;
  setOut(name);
  return join(folder, name);
}
/** The move is over. What is still there now is left over, and its owner has to see it. */
export const endWait = (waiting: string) => arrived(basename(waiting));

export interface FileId {
  ino: string;
  dev: string;
}
/**
 * The very file that was made, whatever has its name by now, and what it is a copy of: when that one has another id
 * too, the drive has numbered its files anew. `next`: it is about to be made, so it is empty if it is there at all.
 */
export type Made = 'next' | (FileId & { source: FileId });
/** Hears of a file before it is made under its final name and before it is filled: a cut would leave it looking finished. */
export type Copying = (made: Made, to: string) => Promise<void>;
interface NewName {
  /** `from` is a waiting name, so nobody else saves to it. */
  hidden?: boolean;
  copying?: Copying;
}

/** Fills a new file by the handle that made it, so never one that another program puts in its place. */
async function copyNew(from: string, to: string, item: Info, copying?: Copying): Promise<bigint> {
  const source = await open(from, 'r');
  try {
    const mode = Number(item.mode & 0o777n);
    if (copying) {
      // An empty file that is somebody else's must not be recorded as this one.
      if (isTaken(to)) throw new TakenError();
      await copying('next', to);
    }
    const target = await open(to, 'wx', mode);
    const { ino, dev } = await target.stat({ bigint: true });
    try {
      const copied = { ino: `${item.ino}`, dev: `${item.dev}` };
      await copying?.({ ino: `${ino}`, dev: `${dev}`, source: copied }, to);
      const chunk = Buffer.allocUnsafe(1024 * 1024);
      for (;;) {
        const { bytesRead } = await source.read(chunk, 0, chunk.length, null);
        if (bytesRead === 0) break;
        for (let at = 0; at < bytesRead; )
          at += (await target.write(chunk, at, bytesRead - at)).bytesWritten;
      }
      try {
        await target.chmod(mode);
      } catch (error) {
        // Such a drive often has no permissions either.
        if (!isCode(error, ...NO_LINK)) throw error;
      }
      await target.utimes(item.atime, item.mtime);
      await target.sync();
      await target.close();
    } catch (error) {
      await target.close();
      try {
        await removeIf(to, (now) => now.ino === ino);
      } catch (undo) {
        if (!isCode(undo, 'ENOENT'))
          throw new Error(`${textOf(error)} An unfinished copy is left at ${to}.`);
      }
      throw error;
    }
    return ino;
  } finally {
    await source.close();
  }
}

/** `same`: `to` is the same file as `from` now, and not a copy of it. */
async function secondName(from: string, to: string, item: Info, copying?: Copying) {
  if (item.isSymbolicLink()) {
    await symlink(await readlink(from), to);
    return { same: false, ino: (await infoOf(to)).ino };
  }
  try {
    // Unlike a rename, this fails when the name is taken, also when it was taken this very moment.
    await link(from, to);
    // Not what has the name now: another program can have put its own file there already.
    return { same: true, ino: item.ino };
  } catch (error) {
    if (!isCode(error, ...NO_LINK)) throw error;
    return { same: false, ino: await copyNew(from, to, item, copying) };
  }
}

/**
 * Deletes a file if it is the one that was meant, and says whether it did. It is taken aside before it is looked at:
 * whoever saves to its name from then on makes a file that stays. Another file goes back to its name.
 */
export async function removeIf(
  path: string,
  isMeant: (now: Info) => boolean,
  copying?: Copying,
): Promise<boolean> {
  const aside = waitingIn(dirname(path));
  try {
    return await removeAside(path, aside, isMeant, copying);
  } finally {
    endWait(aside);
  }
}

async function removeAside(
  path: string,
  aside: string,
  isMeant: (now: Info) => boolean,
  copying?: Copying,
): Promise<boolean> {
  await rename(path, aside);
  let fault: unknown;
  try {
    if (isMeant(await infoOf(aside))) {
      await unlink(aside);
      return true;
    }
  } catch (error) {
    fault = error;
  }
  try {
    if (!fault) await moveNew(aside, path, { hidden: true, copying });
    // Giving it a name the careful way ends in a delete, and that is what just failed.
    else if (isTaken(path)) throw new TakenError();
    else await rename(aside, path);
  } catch {
    throw new Error(`The original could not be put back. It is now at ${aside}.`);
  }
  if (fault) throw fault;
  return false;
}

/**
 * Gives an item a new name on the same drive and never replaces what has it, or throws `TakenError`. For a folder that
 * is not certain against another program: an empty folder it makes in the same moment is replaced. So is, on Windows,
 * a file it makes there while a link is moved.
 */
export async function moveNew(
  from: string,
  to: string,
  { hidden = false, copying }: NewName = {},
): Promise<void> {
  const item = await infoOf(from);
  // A Mac has links whose text can't be read, so nobody can make a second one.
  const linksToo =
    process.platform !== 'win32' &&
    (!item.isSymbolicLink() || (await readlink(from).then(Boolean, () => false)));
  let second: Awaited<ReturnType<typeof secondName>>;
  try {
    if (item.isDirectory() || (item.isSymbolicLink() && !linksToo)) {
      if (isTaken(to)) throw new TakenError();
      return await rename(from, to);
    }
    second = await secondName(from, to, item, copying);
  } catch (error) {
    // Over a folder with files, or a folder over a file.
    if (isCode(error, 'EEXIST', 'ENOTEMPTY', 'ENOTDIR')) throw new TakenError();
    throw error;
  }
  const { same, ino: made } = second;
  // What is written into the same file is there under both names. A copy lacks it.
  const isMoved = (now: Info) =>
    same
      ? now.ino === made
      : now.ino === item.ino && now.mtimeNs === item.mtimeNs && now.size === item.size;
  let removed: boolean;
  try {
    if (hidden) await unlink(from);
    removed = hidden || (await removeIf(from, isMoved));
  } catch (error) {
    if (isCode(error, 'ENOENT')) return;
    if (!isCode(error)) throw error;
    try {
      await removeIf(to, (now) => now.ino === made);
    } catch (undo) {
      if (!isCode(undo, 'ENOENT')) throw new Error(`${textOf(error)} It is now at ${to} too.`);
    }
    throw error;
  }
  if (!removed) throw new Error(`It changed while it was moved. The earlier version is at ${to}.`);
}

const tails = new Map<string, Promise<unknown>>();
/** One at a time for each folder: between looking for a free name and taking it, no other move of this process comes. */
export async function inTurn<T>(folder: string, run: () => Promise<T>): Promise<T> {
  const key = await findPlace(folder);
  if (key === null) throw new Error(UNPLACED_FOLDER);
  const mine = (tails.get(key) ?? Promise.resolve()).then(run);
  // Only for the order: the caller gets the error from `mine`.
  const tail = mine.catch(() => {});
  tails.set(key, tail);
  try {
    return await mine;
  } finally {
    if (tails.get(key) === tail) tails.delete(key);
  }
}
