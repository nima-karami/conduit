import * as fs from 'node:fs';
import * as path from 'node:path';

/**
 * A path is used only at a place the system itself has named. Null is everything else: something is there and the system
 * won't say where it is, so nobody may guess. An answer and not an error, because it is asked in timers and lists too.
 */
export type Place = string | null;

type Entry = Pick<fs.Dirent, 'name' | 'isFile' | 'isDirectory'>;
type Failed = { code: string | undefined };
/** One question to the system. `steps` asks them, so that a caller that waits and one that can't follow the same rule. */
export type Ask =
  | { ask: 'real'; of: string }
  | { ask: 'isLink'; of: string }
  | { ask: 'list'; of: string };
export type Answer = string | boolean | Entry[] | Failed;
type Steps<T> = Generator<Ask, T, Answer>;

const failed = (answer: Answer): answer is Failed =>
  typeof answer === 'object' && !Array.isArray(answer);
const isMissing = (answer: Failed) => answer.code === 'ENOENT' || answer.code === 'ENOTDIR';
/** What Windows answers on a drive it can't name anything on, such as a RAM disk. */
const isUnnamed = (answer: Answer) => failed(answer) && answer.code === 'EISDIR';

/** A save puts a new file in place of the old one, so a file can be missing and there a moment later. */
const TRIES = 3;
const MISSING = Symbol('missing');

/**
 * On a drive without names a path is its own place, when each folder on the way lists the next part as an ordinary file
 * or folder. The list also settles short names and other spellings, which nothing else resolves there.
 */
function* onUnnamedDrive(abs: string, on: typeof path.win32): Steps<Place> {
  const { root } = on.parse(abs);
  if (!isUnnamed(yield { ask: 'real', of: root })) return null;
  let place = root;
  for (const part of abs.slice(root.length).split(on.sep).filter(Boolean)) {
    const listed = yield { ask: 'list', of: place };
    if (!Array.isArray(listed)) return null;
    const entry =
      listed.find((e) => e.name === part) ??
      listed.find((e) => e.name.toLowerCase() === part.toLowerCase());
    if (!entry || !(entry.isFile() || entry.isDirectory())) return null;
    place = on.join(place, entry.name);
  }
  return place;
}

function* existing(abs: string, on: typeof path.win32): Steps<Place | typeof MISSING> {
  for (let left = TRIES; left > 0; left--) {
    const real = yield { ask: 'real', of: abs };
    if (typeof real === 'string') return real;
    if (on.sep === '\\' && isUnnamed(real)) return yield* onUnnamedDrive(abs, on);
    if (!failed(real) || !isMissing(real)) return null;
    const isLink = yield { ask: 'isLink', of: abs };
    if (failed(isLink)) return isMissing(isLink) ? MISSING : null;
    if (isLink) return null;
  }
  return null;
}

/** The rule. A missing item is placed by its folder and its name. */
export function* steps(target: string, on: typeof path.win32 = path): Steps<Place> {
  const missing: string[] = [];
  let at = on.resolve(target);
  for (;;) {
    const place = yield* existing(at, on);
    if (place !== MISSING) return place && on.join(place, ...missing.reverse());
    const folder = on.dirname(at);
    if (folder === at) return null;
    missing.push(on.basename(at));
    at = folder;
  }
}

const codeOf = (error: unknown): Failed => ({ code: (error as NodeJS.ErrnoException).code });

function askNow({ ask, of }: Ask): Answer {
  try {
    if (ask === 'real') return fs.realpathSync.native(of);
    if (ask === 'isLink') return fs.lstatSync(of).isSymbolicLink();
    return fs.readdirSync(of, { withFileTypes: true });
  } catch (error) {
    return codeOf(error);
  }
}

async function askLater({ ask, of }: Ask): Promise<Answer> {
  try {
    if (ask === 'real') return await fs.promises.realpath(of);
    if (ask === 'isLink') return (await fs.promises.lstat(of)).isSymbolicLink();
    return await fs.promises.readdir(of, { withFileTypes: true });
  } catch (error) {
    return codeOf(error);
  }
}

/** Where a path leads: to read, list, save or create there. */
export function placeOf(target: string): Place {
  const asking = steps(target);
  let step = asking.next();
  while (!step.done) step = asking.next(askNow(step.value));
  return step.value;
}

/** `placeOf` for code that must not wait: on a dead network drive the other one stops the whole process. */
export async function findPlace(target: string): Promise<Place> {
  const asking = steps(target);
  let step = asking.next();
  while (!step.done) step = asking.next(await askLater(step.value));
  return step.value;
}

const inFolder = (abs: string, folder: Place): Place =>
  folder === null ? null : path.join(folder, path.basename(abs));

/** Where the entry itself is, which for a link is not where it leads: to delete, rename or move it. */
export function entryPlaceOf(target: string): Place {
  const abs = path.resolve(target);
  return inFolder(abs, placeOf(path.dirname(abs)));
}

export async function findEntryPlace(target: string): Promise<Place> {
  const abs = path.resolve(target);
  return inFolder(abs, await findPlace(path.dirname(abs)));
}

/** Of these folders, those with a place. One without has no say about the others. */
export const placesOf = (folders: readonly string[]): string[] =>
  folders.map(placeOf).filter((place) => place !== null);

export const findPlaces = async (folders: readonly string[]): Promise<string[]> =>
  (await Promise.all(folders.map(findPlace))).filter((place) => place !== null);

/** Two paths without a place are never the same. */
export function samePlace(a: string, b: string): boolean {
  const place = placeOf(a);
  return place !== null && place === placeOf(b);
}

/** True while a place still is one. A drive can store a new name in another Unicode form than it was given. */
export const stillAt = (place: string, where: (target: string) => Place = placeOf): boolean =>
  where(place)?.normalize() === place.normalize();

/** For right before a change to an entry. */
export function checkEntries(...places: string[]): void {
  if (!places.every((place) => stillAt(place, entryPlaceOf)))
    throw new Error('A folder was changed meanwhile, so nothing was done. Try again.');
}
