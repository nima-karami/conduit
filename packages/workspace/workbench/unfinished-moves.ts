import { randomUUID } from 'node:crypto';
import { existsSync, lstatSync, readdirSync, readlinkSync } from 'node:fs';
import { mkdir, open, readFile, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import { STAGED_PREFIX } from '@conduit/workspace/network/fs-deny';
import { isInsideAnyRoot } from '@conduit/workspace/path-guard';
import { entryPlaceOf, placesOf, stillAt } from '@conduit/workspace/place';
import { z } from 'zod';
import { compareFiles, flush, flushFolder, isAlike } from './item-content';
import { type FileId, inTurn, isTaken, type Made, moveNew, removeIf } from './place-new';
import { flushNames, removeCopied } from './staged-move';

const fileId = z.strictObject({ ino: z.string(), dev: z.string() });
const unfinished = z.object({
  from: z.string().refine(path.isAbsolute),
  staged: z
    .string()
    .refine((at) => path.isAbsolute(at) && path.basename(at).startsWith(STAGED_PREFIX))
    .optional(),
  /** The name it was to get. */
  to: z.string().refine(path.isAbsolute).optional(),
  /** The original, or a finished copy of it, is somewhere else: what waits can go. */
  copy: z.boolean(),
  /** A move to another drive: the original has to go once `to` is there. */
  moving: z.boolean().optional(),
  /** These names are places. 0.85.0 and earlier recorded names that can go through a link or differ in case. */
  placed: z.literal(true).optional(),
  /** The file this move made as `to` and may not have filled. */
  made: z.union([z.literal('next'), fileId.extend({ source: fileId })]).optional(),
});
type Recorded = z.infer<typeof unfinished>;
export type Unfinished = Omit<Recorded, 'placed'>;

export interface MoveRecord {
  /** Settles once it is on the disk, so what it tells about may begin. Replaces what it said before. */
  set(move: Unfinished): Promise<void>;
  clear(): Promise<void>;
}
export interface UnfinishedMoves {
  begin(): MoveRecord;
  /** Finishes what was cut off before. Called once, before the first `begin`. `left` can't be done now; a next start tries again. */
  recover(): Promise<{ restored: number; left: number }>;
  /**
   * Finishes what an earlier version recorded by a name that is no place, once that leads into one of these projects.
   * Answers where the others wait, each only once.
   */
  settle(projects: () => readonly string[]): Promise<string[]>;
}

const infoOf = (at: string) => lstatSync(at, { bigint: true, throwIfNoEntry: false });
type Result = 'done' | 'nothing' | 'later';

/** It has this name already, and the hidden one only had to go. */
function isSame(staged: string, at: string): boolean {
  const [a, b] = [infoOf(staged), infoOf(at)];
  return a?.isFile() === true && a.ino === b?.ino && a.dev === b.dev;
}

/** A link can't have a second name everywhere, so the old name got another link that leads to the same place. */
const isBack = (staged: string, from: string) =>
  isSame(staged, from) ||
  (infoOf(staged)?.isSymbolicLink() === true &&
    infoOf(from)?.isSymbolicLink() === true &&
    readlinkSync(staged) === readlinkSync(from));

type Info = NonNullable<ReturnType<typeof infoOf>>;
const isFile = (now: Info, { ino, dev }: FileId) => `${now.ino}` === ino && `${now.dev}` === dev;
/** Without its id only the content tells, and a file that holds the start of `source` holds nothing that gets lost. */
const canBeMade = (now: Info, source: Info, made: Made) =>
  made === 'next' ? now.size === 0n : isFile(now, made) || !isFile(source, made.source);

/** Whether the file this move made as `to` holds all of `source`. One that holds only its start is deleted. */
async function isFilled(source: string, to: string, made: Made): Promise<boolean> {
  const [now, original] = [infoOf(to), infoOf(source)];
  if (!now?.isFile() || !original?.isFile() || !canBeMade(now, original, made)) return false;
  const holds = await compareFiles(source, to);
  if (holds === 'part')
    await removeIf(
      to,
      ({ ino, size, mtimeNs }) => ino === now.ino && size === now.size && mtimeNs === now.mtimeNs,
    );
  return holds === 'same';
}

const namesOf = ({ from, staged, to }: Unfinished) =>
  [from, staged, to].filter((at) => at !== undefined);
const arePlaces = (move: Unfinished) => namesOf(move).every((at) => stillAt(at, entryPlaceOf));

/** The same move by its places, or null when one is in none of these projects. */
function placedIn(projects: readonly string[], move: Unfinished): Unfinished | null {
  const roots = placesOf(projects);
  const placeIn = (at: string) => {
    const place = entryPlaceOf(at);
    return place !== null && isInsideAnyRoot(place, roots) ? place : null;
  };
  const from = placeIn(move.from);
  const staged = move.staged && placeIn(move.staged);
  const to = move.to && placeIn(move.to);
  return from === null || staged === null || to === null ? null : { ...move, from, staged, to };
}

/** Whether this is the item the record tells of, and not another one at the same names. */
function isRecorded({ from, staged, made }: Unfinished): boolean {
  if (staged) return isTaken(staged);
  const now = infoOf(from);
  return now !== undefined && made !== undefined && made !== 'next' && isFile(now, made.source);
}

/** Where items wait under a hidden name, so that a power cut can't leave them there. */
export function createUnfinishedMoves(folder: string): UnfinishedMoves {
  const clear = (file: string) => rm(file, { force: true });
  const recordIn = (file: string): MoveRecord => ({
    async set(move) {
      await mkdir(folder, { recursive: true, mode: 0o700 });
      const next = `${file}.tmp`;
      const handle = await open(next, 'w', 0o600);
      try {
        await handle.writeFile(JSON.stringify({ ...move, placed: true }));
        await handle.sync();
      } finally {
        await handle.close();
      }
      await rename(next, file);
      await flushFolder(folder);
    },
    // The item is where it belongs. A record that stays finds nothing at the next start.
    clear: () => clear(file).catch(() => {}),
  });

  /** The original goes only when all it holds is at the new name too. */
  async function finishMove(from: string, to: string, record: MoveRecord): Promise<Result> {
    if (!existsSync(path.dirname(from)) || !existsSync(path.dirname(to))) return 'later';
    if (!isTaken(from) || !isTaken(to) || !(await isAlike(from, to))) return 'nothing';
    await flush(to);
    await flushNames(path.dirname(to));
    await removeCopied(from, to, (aside) => isAlike(aside, to), record);
    return 'done';
  }

  async function finish(move: Unfinished, record: MoveRecord): Promise<Result> {
    const { from, staged, to, copy, moving, made } = move;
    const source = staged ?? from;
    // A folder can have become a link since.
    if (!arePlaces(move)) return 'later';
    // Without its folder nothing is known: the drive can be unplugged.
    if (!existsSync(path.dirname(source))) return 'later';
    if (!isTaken(source)) {
      // A drive that is not there can leave its folder, empty. An original on its way out never goes by itself.
      const isOut = moving && staged && !copy;
      if (!isTaken(from) && (isOut || !to || !isTaken(to))) return 'later';
      return moving && to ? finishMove(from, to, record) : 'nothing';
    }
    if (staged && !copy && isBack(staged, from)) {
      await rm(staged, { force: true });
      return 'done';
    }
    const placed =
      to !== undefined &&
      ((staged && isSame(staged, to)) || (made && (await isFilled(source, to, made))));
    if (!staged) return placed ? finishMove(from, to, record) : 'done';
    if (copy || placed) {
      if (placed) await flush(to);
      await rm(staged, { recursive: true, force: true });
      return placed && moving ? finishMove(from, to, record) : 'done';
    }
    if (moving && to && isTaken(to) && (await isAlike(staged, to))) {
      // Cut off while it is deleted, it must not come back in part.
      await record.set({ from, staged, to, copy: true });
      await rm(staged, { recursive: true, force: true });
      return 'done';
    }
    const copying = (file: Made) => record.set({ from, staged, to: from, copy: false, made: file });
    await inTurn(path.dirname(from), () => moveNew(staged, from, { hidden: true, copying }));
    return 'done';
  }

  /** `unread`: the record can tell more than `move` by now, so nothing is done until it was read again. */
  type Old = { move: Unfinished; told?: true; unread?: boolean };
  const byOldNames = new Map<string, Old>();
  let recovered: Promise<unknown> = Promise.resolve();

  /** What put an item back or let it be has no record any more. */
  const settled = (file: string, move: Unfinished) =>
    finish(move, recordIn(file)).catch(() => (existsSync(file) ? 'later' : 'nothing'));

  /** Null when it is gone or makes no sense. One that can't be read now still tells of an item that waits. */
  async function recordedIn(file: string): Promise<Recorded | null | 'unread'> {
    let text: string;
    try {
      text = await readFile(file, 'utf8');
    } catch (error) {
      return error instanceof Error && 'code' in error && error.code === 'ENOENT' ? null : 'unread';
    }
    try {
      return unfinished.parse(JSON.parse(text));
    } catch {
      return null;
    }
  }

  /** Whether it got further and wrote down how far. */
  async function gotFurther(file: string, old: Old): Promise<boolean> {
    const now = await recordedIn(file);
    old.unread = now === 'unread';
    return now !== 'unread' && now?.placed === true;
  }

  async function recover() {
    const names = lstatSync(folder, { throwIfNoEntry: false })?.isDirectory()
      ? readdirSync(folder)
      : [];
    const count = { restored: 0, left: 0 };
    for (const name of names) {
      const file = path.join(folder, name);
      // Cut off while it was written, so what it was to tell about had not begun.
      const move = name.endsWith('.tmp') ? null : await recordedIn(file);
      let result: Result = 'nothing';
      if (move === 'unread') result = 'later';
      else if (move) {
        if (move.placed || arePlaces(move)) result = await settled(file, move);
        else {
          byOldNames.set(file, { move });
          result = 'later';
        }
      }
      if (result === 'later') count.left += 1;
      else await clear(file);
      if (result === 'done') count.restored += 1;
    }
    return count;
  }

  async function settle(projects: () => readonly string[]) {
    const waiting: string[] = [];
    for (const [file, old] of byOldNames) {
      // The next start goes on from there.
      if (old.unread && (await gotFurther(file, old))) {
        byOldNames.delete(file);
        continue;
      }
      const placed = old.unread ? null : placedIn(projects(), old.move);
      // One that isn't there waits somewhere else, and its record is all that tells of it.
      if (placed && isRecorded(placed)) {
        if ((await settled(file, placed)) !== 'later') {
          await clear(file);
          byOldNames.delete(file);
          continue;
        }
        if (await gotFurther(file, old)) byOldNames.delete(file);
      }
      // Without a hidden name it never left its place.
      const place = old.move.staged ? entryPlaceOf(old.move.staged) : null;
      if (old.told || !place || !isTaken(place)) continue;
      old.told = true;
      waiting.push(place);
    }
    return waiting;
  }

  return {
    begin() {
      return recordIn(path.join(folder, `${randomUUID()}.json`));
    },
    recover() {
      const count = recover();
      // Only for the order: the caller gets the error from `count`.
      recovered = count.catch(() => {});
      return count;
    },
    settle(projects) {
      // One at a time: two windows can open at once.
      const waiting = recovered.then(() => settle(projects));
      // Only for the order, as above.
      recovered = waiting.catch(() => {});
      return waiting;
    },
  };
}
