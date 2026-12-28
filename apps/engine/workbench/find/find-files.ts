import { setImmediate } from 'node:timers/promises';
import { FIND_LIMITS } from '@conduit/workspace/contracts/find';
import { fuzzyScore } from '@conduit/workspace/workbench/fuzzy';
import { readableFiles } from '../search/file-access';

/** Scoring is synchronous, so a large folder is scored in pieces. */
const SCORED_AT_ONCE = 4096;

/** The best names of one folder, best first. `more`: files beyond the limit that this client may read match too. */
export async function bestNames(
  files: readonly { abs: string; rel: string }[],
  term: string,
  canRead: (file: string) => Promise<boolean>,
  cancelled: () => boolean,
) {
  const matching: { abs: string; rel: string; score: number }[] = [];
  for (let at = 0; at < files.length; at += SCORED_AT_ONCE) {
    await setImmediate();
    if (cancelled()) return { found: [], more: false };
    for (const { abs, rel } of files.slice(at, at + SCORED_AT_ONCE)) {
      const match = fuzzyScore(term, rel);
      if (match) matching.push({ abs, rel, score: match.score });
    }
  }
  matching.sort((a, b) => b.score - a.score);
  const found: typeof matching = [];
  // Permission after the order, so the disk is asked about the best names only.
  for (let at = 0; at < matching.length && found.length <= FIND_LIMITS.place; at += 64) {
    const next = matching.slice(at, at + 64);
    found.push(...(await readableFiles(next, (file) => file.abs, canRead, cancelled)));
    if (cancelled()) break;
  }
  return { found: found.slice(0, FIND_LIMITS.place), more: found.length > FIND_LIMITS.place };
}
