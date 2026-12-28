import { cp, lstat, mkdir, readdir, rename, rm, rmdir } from 'node:fs/promises';
import path from 'node:path';
import { checkEntries } from '@conduit/workspace/place';
import { flush, flushFolder } from './item-content';
import {
  type Copying,
  endWait,
  inTurn,
  isCode,
  isTaken,
  moveNew,
  TakenError,
  textOf,
  waitingIn,
} from './place-new';
import type { MoveRecord, Unfinished, UnfinishedMoves } from './unfinished-moves';

export interface MoveIo {
  trash(path: string): Promise<void>;
  /** Looks at the item in the place where it waits for its new name, and says why it may not have it. */
  inspect?(staged: string): Promise<string | null>;
  /** Nothing has to be looked through: go straight to the new name. A power cut then leaves nothing halfway. */
  direct?: boolean;
  /** Remembers what waits under a hidden name, for after a power cut. */
  moves?: Pick<UnfinishedMoves, 'begin'>;
}
interface Job extends Partial<MoveIo> {
  beforePlace?(): void;
  /** Both are places: see files/place.ts. They are asked for again right before each step. */
  from: string;
  to: string;
  keepSource: boolean;
  /** Only an item that is put in the trash first is ever replaced. */
  replace: boolean;
  /** Another free name, for who would rather keep both. */
  next?(): string;
}

/** False when `run` would have to reach another drive, where only a copy gets it. */
async function sameDrive(run: () => Promise<unknown>): Promise<boolean> {
  try {
    await run();
    return true;
  } catch (error) {
    if (isCode(error, 'EXDEV')) return false;
    throw error;
  }
}

async function removeMade(folder: string, first: string | undefined): Promise<void> {
  if (!first) return;
  for (let at = folder; at.length >= first.length; at = path.dirname(at))
    try {
      await rmdir(at);
    } catch {
      // Not empty: somebody else uses it by now.
      return;
    }
}

/** Every name in an item, with what changes when somebody writes to it. A link counts as itself: it can lead in circles. */
async function contents(top: string): Promise<string> {
  const lines: string[] = [];
  async function add(name: string, isFolder: boolean) {
    const at = path.join(top, name);
    const { ino, size, mtimeNs } = await lstat(at, { bigint: true });
    lines.push(JSON.stringify([name, `${ino}`, `${size}`, `${mtimeNs}`]));
    if (!isFolder) return;
    const entries = await readdir(at, { withFileTypes: true });
    for (const e of entries.sort((a, b) => (a.name < b.name ? -1 : 1)))
      await add(path.join(name, e.name), e.isDirectory());
  }
  await add('', (await lstat(top)).isDirectory());
  return lines.join('\n');
}

/** Puts the names on the way to a new folder on the disk, up to the one that was there before. */
export async function flushNames(folder: string, first?: string): Promise<void> {
  const top = first ? path.dirname(first) : folder;
  for (let at = folder; at.length >= top.length; at = path.dirname(at)) {
    await flushFolder(at);
    if (at === path.dirname(at)) return;
  }
}

/** Deletes an original that is at `to` on another drive too, unless it is no longer what was copied. */
export async function removeCopied(
  from: string,
  to: string,
  isCopied: (aside: string) => Promise<boolean>,
  record?: MoveRecord,
): Promise<void> {
  const aside = waitingIn(path.dirname(from));
  try {
    await removeAside(from, to, aside, isCopied, record);
  } finally {
    endWait(aside);
  }
}

async function removeAside(
  from: string,
  to: string,
  aside: string,
  isCopied: (aside: string) => Promise<boolean>,
  record?: MoveRecord,
): Promise<void> {
  // Out of the way first: whoever saves to the old name from here on makes a file that is not deleted.
  try {
    await record?.set({ from, staged: aside, to, copy: false, moving: true });
    checkEntries(from);
    await rename(from, aside);
  } catch (error) {
    await record?.clear();
    throw new Error(`It was copied, but the original could not be deleted. ${textOf(error)}`);
  }
  let why = 'the original changed meanwhile, so it was kept.';
  try {
    if (await isCopied(aside)) {
      await record?.set({ from, staged: aside, to, copy: true });
      checkEntries(aside);
      await rm(aside, { recursive: true, force: true });
      return await record?.clear();
    }
  } catch (error) {
    why = `the original could not be deleted. ${textOf(error)}`;
  }
  try {
    const copying: Copying = async (made) =>
      record?.set({ from, staged: aside, to: from, copy: false, made });
    checkEntries(aside, from);
    await moveNew(aside, from, { hidden: true, copying });
    await record?.clear();
  } catch {
    why += ` It is now at ${aside}.`;
  }
  throw new Error(`It was copied, but ${why}`);
}

/**
 * Moves or copies an item by way of a place beside its destination, and returns the name it got. All that can fail
 * happens before the item there goes to the trash, and a failure leaves everything as it was. Never overwrites: see
 * place-new.ts. Rejects with what the person should read.
 */
export async function stagedMove(job: Job): Promise<string> {
  const folder = path.dirname(job.to);
  const made = await mkdir(folder, { recursive: true });
  const staged = waitingIn(folder);
  try {
    return await moveBy(staged, folder, made, job);
  } finally {
    endWait(staged);
  }
}

async function moveBy(
  staged: string,
  folder: string,
  made: string | undefined,
  job: Job,
): Promise<string> {
  const { from } = job;
  let { to } = job;
  const record = job.moves?.begin();
  let entry: Unfinished = { from, copy: false };
  const tell = async (more: Partial<Unfinished>) => {
    entry = { ...entry, ...more };
    await record?.set(entry);
  };
  const copying: Copying = (made, at) => tell({ made, to: at });
  let moved = false;
  let trashed = false;
  let copied = '';
  try {
    if (job.direct && !job.keepSource) {
      const done = await inTurn(folder, async () => {
        // A name that differs only in its letters' case is taken by the item itself.
        checkEntries(from, to);
        return !isTaken(to) && (await sameDrive(() => moveNew(from, to, { copying })));
      });
      if (done) {
        if (entry.made) await record?.clear();
        return to;
      }
    }
    await tell({ staged, to, copy: job.keepSource });
    checkEntries(from, staged);
    moved = !job.keepSource && (await sameDrive(() => rename(from, staged)));
    if (!moved) {
      if (!job.keepSource) {
        await tell({ copy: true, moving: true });
        copied = await contents(from);
      }
      await cp(from, staged, { recursive: true, verbatimSymlinks: true, preserveTimestamps: true });
      // Its original goes, and until then a power cut can still take what was only written.
      if (!job.keepSource) await flush(staged);
    }
    const refusal = await job.inspect?.(staged);
    if (refusal) throw new Error(refusal);
    await inTurn(folder, async () => {
      if (job.replace && job.trash && isTaken(to)) {
        job.beforePlace?.();
        checkEntries(to);
        await job.trash(to);
        trashed = true;
      }
      for (;;)
        try {
          job.beforePlace?.();
          checkEntries(staged, to);
          return await moveNew(staged, to, { hidden: true, copying });
        } catch (error) {
          if (!(error instanceof TakenError) || !job.next) throw error;
          to = job.next();
          if (!job.keepSource) await tell({ to, made: undefined });
        }
    });
  } catch (error) {
    let why = textOf(error);
    if (trashed) why += ' The item it should replace is in the trash.';
    if (moved)
      try {
        checkEntries(staged, from);
        await moveNew(staged, from, { hidden: true, copying });
        await record?.clear();
      } catch {
        throw new Error(`${why} The moved item is now at ${staged}.`);
      }
    else
      try {
        checkEntries(staged);
        await rm(staged, { recursive: true, force: true });
        await record?.clear();
      } catch {
        why += ` An unfinished copy is left at ${staged}.`;
      }
    await removeMade(folder, made);
    throw new Error(why);
  }
  if (!job.keepSource && !moved) {
    await flushNames(folder, made);
    const isCopied = async (aside: string) => (await contents(aside)) === copied;
    await removeCopied(from, to, isCopied, record);
  } else await record?.clear();
  return to;
}
