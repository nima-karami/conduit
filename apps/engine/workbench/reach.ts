import { type FileHandle, lstat, opendir, readdir } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { setImmediate } from 'node:timers/promises';
import { createPathCheck, gitWriteDenied } from '@conduit/workspace/network/fs-deny';
import { openRegular, openResolved } from '@conduit/workspace/open-regular';
import { isInsideAnyRoot } from '@conduit/workspace/path-guard';
import { findEntryPlace, findPlace, findPlaces, type Place } from '@conduit/workspace/place';

/** Which files one request may touch. */
export interface Reach {
  /** Read, watch, change or make this file. */
  opens(path: string): Promise<boolean>;
  /** Those of them that `opens` allows, for a list that can be long. */
  opensAll(paths: string[]): Promise<string[]>;
  /** Show its name in a folder. */
  lists(path: string): boolean;
  /** What `read` finds in a folder, or null when this isn't one they may have, also when it was changed for a link meanwhile. */
  reads<T>(folder: string, read: (real: string) => Promise<T>): Promise<T | null>;
  /** Take it along whole, with everything a folder holds: under a new name a secret would no longer look like one.
   *  `staged` is where the item is by now; it is judged by the name it had. */
  takes(
    path: string,
    limit: number,
    staged?: string,
    project?: boolean,
  ): Promise<'yes' | 'no' | 'too-large'>;
  /** Load it because a document asks, with nobody choosing it. */
  embeds(path: string): Promise<boolean>;
  /** Checks again and opens exactly the file it checked: between a check and an opening, a link can take its place. */
  open(path: string, asked: 'person' | 'document', attempts?: number): Promise<FileHandle>;
  /** Delete for good, with no trash to take it back from. */
  erases: boolean;
  /** The person sits at this computer. */
  here: boolean;
}
/** Who saves a file often replaces it, so the one that was checked can be gone again. */
const TRIES = 3;
/** Opens exactly the file that `check` names, and null when it names none. */
export async function openChecked(
  check: () => Promise<string | null>,
  attempts = TRIES,
): Promise<FileHandle | null> {
  for (let left = attempts; left > 0; left--) {
    const real = await check();
    const file = real && (await openResolved(real));
    if (file || !real) return file || null;
  }
  throw new Error('This file is being changed. Try again.');
}
export const NO_ACCESS = 'You do not have access to this file.';
type Roots = () => readonly string[];

const foldCase = process.platform === 'darwin' || process.platform === 'win32';

/** What nobody but the machine's owner gets. Made once, when the engine starts: it looks up where the profile really is. */
export const secretsOf = (profile: string) => createPathCheck(profile, foldCase);

/** Looks at every name in a folder. Only a link can lead elsewhere, so only links are followed, by one step. */
async function lookThrough(
  top: string,
  named: string,
  limit: number,
  allowed: (real: string, directory: boolean, link: boolean) => boolean,
  project: boolean,
): Promise<'yes' | 'no' | 'too-large'> {
  const info = await lstat(top).catch(() => null);
  if (!info?.isDirectory()) return 'yes';
  const place = await findPlace(named);
  if (place === null) return 'no';
  const waiting = [{ at: top, real: place }];
  let seen = 0;
  for (let next = waiting.pop(); next; next = waiting.pop())
    for await (const entry of await opendir(next.at)) {
      if (++seen > limit) return 'too-large';
      const at = join(next.at, entry.name);
      if (project && entry.name === '.git' && !entry.isSymbolicLink()) continue;
      const real = join(next.real, entry.name);
      if (!allowed(real, entry.isDirectory(), entry.isSymbolicLink())) return 'no';
      if (entry.isSymbolicLink()) {
        // Without a place it leads nobody anywhere, also under its new name: only the link goes along.
        const leads = await findPlace(at);
        if (leads !== null && !allowed(leads, false, true)) return 'no';
      }
      if (entry.isDirectory()) waiting.push({ at, real });
    }
  return 'yes';
}

/** Where these files of one folder really are. The folder is asked once; only a link or a name it doesn't list is asked for itself. */
async function realFiles(folder: string, files: string[]): Promise<[string, Place][]> {
  const alone = files.length === 1;
  const listed = alone ? [] : await readdir(folder, { withFileTypes: true }).catch(() => []);
  const plain = new Set(listed.flatMap((e) => (e.isSymbolicLink() ? [] : [e.name])));
  const real = alone ? null : await findPlace(folder);
  const found: [string, Place][] = [];
  for (const file of files) {
    const name = basename(file);
    found.push([file, real && plain.has(name) ? join(real, name) : await findPlace(file)]);
  }
  return found;
}

/** This computer's own app: its person can open any file. Changes are still held to the projects. */
export const localReach = (roots: Roots): Reach => ({
  opens: async () => true,
  opensAll: async (paths) => paths,
  lists: () => true,
  reads: (folder, read) => read(folder),
  takes: async () => 'yes',
  embeds: async (path) => isInsideAnyRoot(path, roots()),
  open: (path) => openRegular(path),
  erases: true,
  here: true,
});

/** A client elsewhere. `filtered` is anyone but the machine's owner. */
export function remoteReach(d: {
  roots: Roots;
  files: 'owner' | 'filtered';
  isSecret(path: string): boolean;
}): Reach {
  const secret = (path: string) => d.files === 'filtered' && d.isSecret(path);
  const realRoots = () => findPlaces(d.roots());
  const staysInside = async (real: string) => isInsideAnyRoot(real, await realRoots());

  /** The real file behind a path this client may have, or null. */
  async function allowed(path: string, asked: 'person' | 'document'): Promise<string | null> {
    if (secret(path) || !isInsideAnyRoot(path, d.roots())) return null;
    // The name can be harmless and the file it leads to not.
    const real = await findPlace(path);
    if (real === null || (d.files === 'owner' && asked === 'person')) return real;
    return !secret(real) && (await staysInside(real)) ? real : null;
  }
  const opens = async (path: string) => (await allowed(path, 'person')) !== null;
  /** A link that leads nowhere can't be opened, and is still an entry that can be moved or deleted. */
  async function holds(path: string): Promise<boolean> {
    if ((await findPlace(path)) !== null) return opens(path);
    if (secret(path) || !isInsideAnyRoot(path, d.roots())) return false;
    const entry = await findEntryPlace(path);
    return entry !== null && !secret(entry) && (await staysInside(entry));
  }
  async function opensAll(paths: string[]): Promise<string[]> {
    const near = d.roots();
    const named = paths.filter((path) => !secret(path) && isInsideAnyRoot(path, near));
    if (d.files === 'owner') return named;
    const roots = await realRoots();
    const folders = Map.groupBy(named, (path) => dirname(path));
    const may = new Set<string>();
    let looked = 0;
    for (const [folder, files] of folders)
      for (const [path, real] of await realFiles(folder, files)) {
        if (real !== null && !secret(real) && isInsideAnyRoot(real, roots)) may.add(path);
        // Terminals and other clients are served in between.
        if (++looked % 200 === 0) await setImmediate();
      }
    return named.filter((path) => may.has(path));
  }
  return {
    opens,
    opensAll,
    lists: (path) => !secret(path),
    async reads(folder, read) {
      const real = await allowed(folder, 'person');
      if (!real) return null;
      const found = await read(real);
      return (await findPlace(real)) === real ? found : null;
    },
    async takes(path, limit, staged = path, project = false) {
      if (!(await holds(path))) return 'no';
      const denies = await gitWriteDenied(() => {});
      if (denies(path)) return 'no';
      const roots = await realRoots();
      return lookThrough(
        staged,
        path,
        limit,
        (real, directory, link) =>
          !(link ? denies(real) : denies.entry(real, directory)) &&
          (d.files === 'owner' || (!secret(real) && isInsideAnyRoot(real, roots))),
        project && d.files === 'owner',
      );
    },
    embeds: async (path) => (await allowed(path, 'document')) !== null,
    async open(path, asked, attempts) {
      const file = await openChecked(() => allowed(path, asked), attempts);
      if (!file) throw new Error(NO_ACCESS);
      return file;
    },
    erases: d.files === 'owner',
    here: false,
  };
}
