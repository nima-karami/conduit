import type { Dirent } from 'node:fs';
import { posix, win32 } from 'node:path';
import { isDenied } from '../../src/network/fs-deny';

export interface FolderListing {
  path: string;
  parent: string | null;
  names: string[];
  truncated: boolean;
}

interface FolderIo {
  home: string;
  realpath(path: string): Promise<string>;
  readdir(path: string, options: { withFileTypes: true }): Promise<readonly FolderEntry[]>;
  stat(path: string): Promise<{ isDirectory(): boolean }>;
}

type FolderEntry = Pick<Dirent, 'name' | 'isDirectory' | 'isSymbolicLink'>;

const MAX_FOLDERS = 1000;
const MAX_ENTRIES = 4096;
const inaccessible = new Set(['ENOENT', 'ENOTDIR', 'EACCES', 'EPERM', 'ELOOP', 'ENAMETOOLONG']);

function isInaccessible(error: unknown): boolean {
  return (
    !!error &&
    typeof error === 'object' &&
    'code' in error &&
    typeof error.code === 'string' &&
    inaccessible.has(error.code)
  );
}

function pathStyle(path: string): typeof posix {
  return /^[a-zA-Z]:[\\/]|^\\\\/.test(path) ? win32 : posix;
}

async function openFolder(path: string, io: FolderIo): Promise<string | null> {
  if (!pathStyle(path).isAbsolute(path) || isDenied(path)) return null;
  try {
    const real = await io.realpath(path);
    if (!pathStyle(real).isAbsolute(real) || isDenied(real)) return null;
    return (await io.stat(real)).isDirectory() ? real : null;
  } catch (error) {
    if (isInaccessible(error)) return null;
    throw error;
  }
}

export async function listFolders(
  path: string | null,
  io: FolderIo,
): Promise<FolderListing | null> {
  const directory = await openFolder(path ?? io.home, io);
  if (directory === null) return null;
  const style = pathStyle(directory);
  let children: readonly FolderEntry[];
  try {
    children = await io.readdir(directory, { withFileTypes: true });
  } catch (error) {
    if (isInaccessible(error)) return null;
    throw error;
  }

  const names: string[] = [];
  let truncated = children.length > MAX_ENTRIES;
  const candidates = children
    .slice(0, MAX_ENTRIES)
    .filter((entry) => entry.isDirectory() || entry.isSymbolicLink())
    .map(({ name }) => name)
    .sort();
  for (const name of candidates) {
    if (name === '.' || name === '..' || name === '' || style.basename(name) !== name) continue;
    if ((await openFolder(style.join(directory, name), io)) === null) continue;
    if (names.length === MAX_FOLDERS) {
      truncated = true;
      break;
    }
    names.push(name);
  }
  const parent = style.dirname(directory);
  return { path: directory, parent: parent === directory ? null : parent, names, truncated };
}
