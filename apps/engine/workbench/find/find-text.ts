import type { SearchQuery } from '@conduit/workspace/content-search';
import { FIND_LIMITS } from '@conduit/workspace/contracts/find';
import { searchContentFs } from '@conduit/workspace/workbench/content-search-fs';

/** A worker takes a while to start, and what it found has to be back before it is ended. */
const WORKER_MARGIN_MS = 400;
/** A plain search needs no worker, only its result back before the whole search ends. */
const PLAIN_MARGIN_MS = 200;

export interface TextMatch {
  /** Which of the folders, by position. */
  folder: number;
  abs: string;
  rel: string;
  line: number;
  column: number;
  text: string;
  at: [number, number];
}

/**
 * The matching lines in these files of several folders, as one search. A regular expression runs in one worker,
 * which is ended when `ms` have passed, also in the middle of a match that never ends.
 */
export async function findText(
  folders: readonly { root: string; files: readonly { abs: string; rel: string }[] }[],
  query: Pick<SearchQuery, 'text' | 'matchCase' | 'wholeWord' | 'regex'>,
  { ms, cancelled, person }: { ms: number; cancelled: () => boolean; person?: string },
): Promise<{ matches: TextMatch[]; more: boolean; late: boolean; failed: boolean }> {
  const folderOf = new Map<string, number>();
  const files = folders.flatMap((folder, place) =>
    folder.files.flatMap(({ abs, rel }) => {
      // A file that two folders hold is read once.
      if (folderOf.has(abs)) return [];
      folderOf.set(abs, place);
      return [{ abs, rel, place }];
    }),
  );
  const budget = ms - (query.regex ? WORKER_MARGIN_MS : PLAIN_MARGIN_MS);
  const caps = {
    perFileCap: FIND_LIMITS.place,
    totalCap: FIND_LIMITS.all,
    placeCap: FIND_LIMITS.place,
    timeBudgetMs: budget,
  };
  const result = await searchContentFs(
    folders[0]?.root ?? '',
    { ...query, around: FIND_LIMITS.text, linesOnly: true },
    cancelled,
    files,
    person,
    { deadlineMs: ms, caps },
  );
  const late = result.truncatedBy === 'time';
  let more = result.truncatedBy === 'limit';
  const found = new Map<number, number>();
  const matches: TextMatch[] = [];
  for (const file of result.files) {
    const folder = folderOf.get(file.abs);
    if (folder === undefined) continue;
    for (const { line, column, lineText, at } of file.matches) {
      const count = found.get(folder) ?? 0;
      if (count === FIND_LIMITS.place) {
        more = true;
        break;
      }
      if (!at) continue;
      found.set(folder, count + 1);
      const { abs, rel } = file;
      matches.push({ folder, abs, rel, line, column, text: lineText, at });
    }
  }
  // Its text can quote the expression or a path, so only that it failed goes on.
  return { matches, more, late, failed: !late && result.error !== undefined };
}
