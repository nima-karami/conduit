import type { DirEntryDTO } from '../protocol';

// A folder kept and sent as one text: see docs/specs/2026-12-26-session-prewarm.md §5.2.

/** The one character no name can hold on any platform. */
const BETWEEN = '/';
const markOf = ({ kind, ignored }: DirEntryDTO) =>
  kind === 'dir' ? (ignored ? 'D' : 'd') : ignored ? 'F' : 'f';

export function folderText(entries: readonly DirEntryDTO[]): string {
  return entries.map((entry) => markOf(entry) + entry.name).join(BETWEEN);
}

export function folderEntries(text: string): DirEntryDTO[] {
  if (!text) return [];
  return text.split(BETWEEN).map((item) => {
    const mark = item[0];
    const kind = mark === 'd' || mark === 'D' ? 'dir' : 'file';
    const name = item.slice(1);
    return mark === 'D' || mark === 'F' ? { name, kind, ignored: true } : { name, kind };
  });
}

/** Whether that folder's text lists this name as a folder. Asked for every folder that arrives, so it splits nothing. */
export function listsFolder(text: string, name: string): boolean {
  for (let at = text.indexOf(name, 1); at !== -1; at = text.indexOf(name, at + 1)) {
    const end = at + name.length;
    const mark = text[at - 1];
    if (
      (mark === 'd' || mark === 'D') &&
      (at === 1 || text[at - 2] === BETWEEN) &&
      (end === text.length || text[end] === BETWEEN)
    )
      return true;
  }
  return false;
}

/** What the map entry, both texts' headers and the folder's own expansion take, rounded up. */
const FOLDER_COST = 200;
/** Two bytes a character, though plain names take one. `rel` is the folder's path inside its project. */
export const folderCost = (rel: string, text: string) =>
  2 * (rel.length + text.length) + FOLDER_COST;
