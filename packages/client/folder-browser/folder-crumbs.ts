import { FOLDER_STR } from './folder-browser-strings';

export interface Crumb {
  label: string;
  path: string;
}

/** A backslash is an ordinary character in a POSIX name, so the machine's own paths decide. */
const separatorOf = (path: string) => (/^[/~]/u.test(path) ? '/' : '\\');

/** Cuts the machine's path into the folders above it. Every crumb is a piece the machine sent, never a joined string. */
export function crumbsOf({
  path,
  home,
  roots,
}: {
  path: string;
  home: string;
  roots: readonly string[];
}): Crumb[] {
  const separator = separatorOf(path);
  const holds = (base: string) =>
    path === base || path.startsWith(base.endsWith(separator) ? base : `${base}${separator}`);
  const root = roots.find(holds);
  const base = holds(home) ? home : root;
  if (base === undefined) return [{ label: path, path }];
  const crumbs: Crumb[] = [
    { label: base === home ? FOLDER_STR.home : rootLabel(base, roots), path: base },
  ];
  let start = base.endsWith(separator) ? base.length : base.length + 1;
  while (start < path.length) {
    const next = path.indexOf(separator, start);
    const end = next < 0 ? path.length : next;
    crumbs.push({ label: path.slice(start, end), path: path.slice(0, end) });
    start = end + 1;
  }
  return crumbs;
}

export function rootLabel(root: string, roots: readonly string[]): string {
  return roots.length === 1 ? FOLDER_STR.thisMachine : root;
}

/** What to call a folder in a sentence or a list. */
export function folderName(path: string): string {
  const separator = separatorOf(path);
  if (path === separator || /^[A-Za-z]:\\?$/u.test(path)) return path;
  const end = path.endsWith(separator) ? path.length - 1 : path.length;
  const start = path.lastIndexOf(separator, end - 1) + 1;
  return path.slice(start, end);
}
