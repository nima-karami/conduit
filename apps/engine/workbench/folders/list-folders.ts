import type { Dirent } from 'node:fs';
import { posix, win32 } from 'node:path';
import {
  FOLDER_CHILD_MS,
  FOLDER_FIRST,
  FOLDER_LIST_MAX,
  FOLDER_PARALLEL,
  type FolderEntry,
  type FolderError,
  type FolderListing,
  type FolderReply,
} from '@conduit/protocol/network/folders';
import { createPathCheck } from '@conduit/workspace/network/fs-deny';
import { withTimeout } from '@conduit/workspace/with-timeout';

export type FolderChild = Pick<Dirent, 'name' | 'isDirectory' | 'isSymbolicLink'>;
export interface FolderIo {
  profile: string;
  home: string;
  platform: NodeJS.Platform;
  realpath(path: string): Promise<string>;
  stat(path: string): Promise<{ isDirectory(): boolean }>;
  readdir(path: string): Promise<readonly FolderChild[]>;
  /** Opens and closes the folder: one without permissions still passes `stat`. */
  open(path: string): Promise<void>;
  mkdir(path: string): Promise<void>;
}
/** `filtered` leaves out what `isDenied` names. The owner's own client is refused nothing. */
export type FolderFiles = 'owner' | 'filtered';
/** `stuck`: a call to the disk never came back, so this process has lost a file thread. */
export type FolderResult<T, E extends string = FolderError> = {
  reply: FolderReply<T, E>;
  stuck: boolean;
};

const LATE = Symbol('late');
/** For all the children of a folder together. Whatever is left then is `denied`, like a child that is late alone. */
const CHILDREN_MS = 5000;
const errors: Record<string, FolderError> = {
  ENOENT: 'not-found',
  ENAMETOOLONG: 'not-found',
  ELOOP: 'not-found',
  // Node's own answer to a path no disk can hold, such as one with a NUL.
  ERR_INVALID_ARG_VALUE: 'not-found',
  ENOTDIR: 'not-a-folder',
  EACCES: 'denied',
  EPERM: 'denied',
};
const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

/** One request's view of the disk. */
function createFolderTarget(
  io: Pick<FolderIo, 'platform' | 'home' | 'profile' | 'realpath' | 'stat'>,
  files: FolderFiles,
) {
  const style = io.platform === 'win32' ? win32 : posix;
  const blocked =
    files === 'filtered'
      ? createPathCheck(io.profile, io.platform === 'darwin' || io.platform === 'win32')
      : () => false;
  /** The folder's real path, or why it can't be opened. */
  async function target(path: string): Promise<FolderReply<string>> {
    const home = path === '~' || path.startsWith('~/') || path.startsWith(`~${style.sep}`);
    const asked = home ? style.join(io.home, path.slice(1)) : path;
    if (!style.isAbsolute(asked)) return { ok: false, error: 'not-found' };
    if (blocked(asked)) return { ok: false, error: 'blocked' };
    try {
      const real = await io.realpath(asked);
      if (blocked(real)) return { ok: false, error: 'blocked' };
      if (!(await io.stat(real)).isDirectory()) return { ok: false, error: 'not-a-folder' };
      return { ok: true, value: real };
    } catch (error) {
      return { ok: false, error: folderErrorOf(error) };
    }
  }

  return { style, blocked, target };
}
export function createFolderReader(io: FolderIo, files: FolderFiles) {
  const { style, blocked, target } = createFolderTarget(io, files);
  let stuck = false;

  /** Null when the disk didn't answer in time. */
  const within = async <T>(work: Promise<T>, ms = FOLDER_CHILD_MS): Promise<T | null> => {
    const value = await withTimeout<T | typeof LATE>(work, ms, LATE);
    if (value !== LATE) return value;
    stuck = true;
    return null;
  };

  /** What a folder's name alone says. */
  const unopened = (parent: string, child: FolderChild): FolderEntry => {
    const path = style.join(parent, child.name);
    return { name: child.name, path, access: blocked(path) ? 'blocked' : 'ok' };
  };

  /** Null for a link that isn't a folder, and for a folder that has gone since it was read. */
  async function inspect(
    parent: string,
    child: FolderChild,
    ms = FOLDER_CHILD_MS,
  ): Promise<FolderEntry | null> {
    const path = style.join(parent, child.name);
    const entry = (access: FolderEntry['access']) => ({ name: child.name, path, access });
    if (blocked(path)) return entry('blocked');
    if (ms <= 0) return entry('denied');
    const link = child.isSymbolicLink();
    const check = async () => {
      if (link && blocked(await io.realpath(path))) return 'blocked' as const;
      await io.open(path);
      return 'ok' as const;
    };
    try {
      return entry((await within(check(), ms)) ?? 'denied');
    } catch (error) {
      const code = codeOf(error);
      if (code === 'ENOENT' || (link && (code === 'ENOTDIR' || code === 'ELOOP'))) return null;
      return entry('denied');
    }
  }

  /** Folders, and links that may be folders, in the order a person reads them. */
  const children = async (path: string, hidden: boolean): Promise<FolderChild[]> =>
    (await io.readdir(path))
      .filter(
        (c) =>
          c.name !== '' && c.name !== '.' && c.name !== '..' && style.basename(c.name) === c.name,
      )
      .filter((c) => (c.isDirectory() || c.isSymbolicLink()) && (hidden || !c.name.startsWith('.')))
      .sort((a, b) => collator.compare(a.name, b.name) || (a.name < b.name ? -1 : 1));

  return { style, blocked, within, target, inspect, unopened, children, stuck: () => stuck };
}

export async function listFolders(
  q: { path: string | null; hidden: boolean; files: FolderFiles; roots: readonly string[] | null },
  io: FolderIo,
): Promise<FolderResult<FolderListing>> {
  const disk = createFolderReader(io, q.files);
  const refuse = (error: FolderError) => ({
    reply: { ok: false, error } as const,
    stuck: disk.stuck(),
  });
  const opened = await disk.target(q.path ?? io.home);
  if (!opened.ok) return refuse(opened.error);
  const path = opened.value;
  let found: FolderChild[];
  try {
    found = await disk.children(path, q.hidden);
  } catch (error) {
    return refuse(folderErrorOf(error));
  }
  const until = Date.now() + CHILDREN_MS;
  const [entries, roots] = await Promise.all([
    // A link needs the disk to say whether it is a folder at all. Past the first screenful a folder
    // goes out unopened: opening thousands is what kept the names waiting.
    mapParallel(found.slice(0, FOLDER_LIST_MAX), FOLDER_PARALLEL, async (c, i) =>
      i < FOLDER_FIRST || c.isSymbolicLink()
        ? disk.inspect(path, c, Math.min(FOLDER_CHILD_MS, until - Date.now()))
        : disk.unopened(path, c),
    ),
    q.roots ?? readRoots(disk, io),
  ]);
  const parent = disk.style.dirname(path);
  return {
    reply: {
      ok: true,
      value: {
        path,
        parent: parent === path ? null : parent,
        home: io.home,
        roots: [...roots],
        entries: entries.filter((e) => e !== null),
        truncated: found.length > FOLDER_LIST_MAX,
      },
    },
    stuck: disk.stuck(),
  };
}

export async function createFolder(
  q: { parent: string; name: string; files: FolderFiles },
  io: FolderIo,
): Promise<FolderResult<FolderEntry, FolderError | 'bad-name' | 'exists'>> {
  const disk = createFolderReader(io, q.files);
  const refuse = (error: FolderError | 'bad-name' | 'exists') => ({
    reply: { ok: false, error } as const,
    stuck: disk.stuck(),
  });
  if (!isFolderName(q.name, io.platform)) return refuse('bad-name');
  const parent = await disk.target(q.parent);
  if (!parent.ok) return refuse(parent.error);
  const path = disk.style.join(parent.value, q.name);
  if (disk.blocked(path)) return refuse('blocked');
  try {
    await io.mkdir(path);
  } catch (error) {
    const code = codeOf(error);
    if (code === 'EEXIST') return refuse('exists');
    return refuse(code === 'ENAMETOOLONG' ? 'bad-name' : folderErrorOf(error));
  }
  return {
    reply: { ok: true, value: { name: q.name, path, access: 'ok' } },
    stuck: disk.stuck(),
  };
}

function isFolderName(name: string, platform: NodeJS.Platform): boolean {
  if (name.trim() === '' || name === '.' || name === '..' || /[/\p{Cc}]/u.test(name)) return false;
  if (platform !== 'win32') return true;
  return !/[\\<>:"|?*]|[. ]$|^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(name);
}

async function readRoots(
  disk: ReturnType<typeof createFolderReader>,
  io: FolderIo,
): Promise<string[]> {
  if (io.platform !== 'win32') return ['/'];
  const letters = Array.from({ length: 26 }, (_, i) => `${String.fromCharCode(65 + i)}:\\`);
  const present = await mapParallel(letters, letters.length, async (drive) => {
    try {
      return (await disk.within(io.open(drive).then(() => true))) ?? false;
    } catch (error) {
      codeOf(error);
      return false;
    }
  });
  const home = win32.parse(io.home).root;
  return [...new Set([...letters.filter((_, i) => present[i]), home])];
}

/** A fault without a code isn't the disk's: it is ours, and goes up. */
export function codeOf(error: unknown): string {
  if (error instanceof Error && 'code' in error && typeof error.code === 'string')
    return error.code;
  throw error;
}
/** Storage that fails to answer may answer the next time, which is what `timeout` tells a person. */
const folderErrorOf = (error: unknown): FolderError => errors[codeOf(error)] ?? 'timeout';

export async function mapParallel<T, R>(
  items: readonly T[],
  limit: number,
  work: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const run = async () => {
    while (next < items.length) {
      const i = next++;
      results[i] = await work(items[i], i);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, run));
  return results;
}
