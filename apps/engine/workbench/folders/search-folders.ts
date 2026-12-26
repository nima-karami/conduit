import {
  FOLDER_CHILD_MS,
  FOLDER_PARALLEL,
  FOLDER_SEARCH,
  type FolderEntry,
} from '@conduit/protocol/network/folders';
import {
  codeOf,
  createFolderReader,
  type FolderFiles,
  type FolderIo,
  type FolderResult,
  mapParallel,
} from './list-folders';

/** Level by level, so the nearest matches come first and survive the limits. */
export async function searchFolders(
  q: { under: string; text: string; hidden: boolean; files: FolderFiles },
  io: FolderIo,
): Promise<FolderResult<{ matches: FolderEntry[]; truncated: boolean }>> {
  const ends = Date.now() + FOLDER_SEARCH.ms;
  const left = () => Math.min(FOLDER_CHILD_MS, ends - Date.now());
  const disk = createFolderReader(io, q.files);
  const under = await disk.target(q.under);
  if (!under.ok) return { reply: under, stuck: disk.stuck() };
  const text = q.text.toLowerCase();
  const matches: FolderEntry[] = [];
  let truncated = false;
  let level = [under.value];

  const read = async (parent: string) => {
    if (left() <= 0) return [];
    try {
      const found = (await disk.within(disk.children(parent, q.hidden), left())) ?? [];
      return found
        .map((child) => ({ parent, child, path: disk.style.join(parent, child.name) }))
        .filter(({ path }) => !disk.blocked(path));
    } catch (error) {
      codeOf(error);
      return [];
    }
  };

  for (let depth = 0; depth < FOLDER_SEARCH.depth && level.length > 0 && !truncated; depth++) {
    const found = (await mapParallel(level, FOLDER_PARALLEL, read)).flat();
    const named = found.filter(({ child }) => child.name.toLowerCase().includes(text));
    const room = FOLDER_SEARCH.results - matches.length;
    const checked = await mapParallel(named.slice(0, room), FOLDER_PARALLEL, (f) =>
      // Out of time to check it: opening the folder will tell.
      left() <= 0
        ? Promise.resolve<FolderEntry>({ name: f.child.name, path: f.path, access: 'ok' })
        : disk.inspect(f.parent, f.child, left()),
    );
    matches.push(...checked.filter((m) => m !== null));
    truncated = named.length > room || left() <= 0;
    // A link is matched by name but never entered: it may lead back here.
    level = found.filter(({ child }) => !child.isSymbolicLink()).map(({ path }) => path);
  }
  return { reply: { ok: true, value: { matches, truncated } }, stuck: disk.stuck() };
}
