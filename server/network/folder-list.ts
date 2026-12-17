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
  readdir(path: string): Promise<readonly string[]>;
  stat(path: string): Promise<{ isDirectory(): boolean }>;
}

const MAX_FOLDERS = 1000;

function pathStyle(path: string): typeof posix {
  return /^[a-zA-Z]:[\\/]|^\\\\/.test(path) ? win32 : posix;
}

async function openFolder(path: string, io: FolderIo): Promise<string | null> {
  if (!pathStyle(path).isAbsolute(path) || isDenied(path)) return null;
  try {
    const real = await io.realpath(path);
    if (!pathStyle(real).isAbsolute(real) || isDenied(real)) return null;
    return (await io.stat(real)).isDirectory() ? real : null;
  } catch {
    return null;
  }
}

export async function listFolders(
  path: string | null,
  io: FolderIo,
): Promise<FolderListing | null> {
  const directory = await openFolder(path ?? io.home, io);
  if (directory === null) return null;
  const style = pathStyle(directory);
  let children: readonly string[];
  try {
    children = await io.readdir(directory);
  } catch {
    return null;
  }

  const names: string[] = [];
  let truncated = false;
  for (const name of [...children].sort()) {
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
