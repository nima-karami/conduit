import { setImmediate } from 'node:timers/promises';
import { FIND_LIMITS } from '@conduit/workspace/contracts/find';
import { fuzzyScore } from '@conduit/workspace/workbench/fuzzy';
import { readableFiles } from '../search/file-access';

/** Scoring is synchronous, and a name takes longer the longer it and the term are, so the turns go by the clock. */
const TURN_MS = 12;

/** The best names of one folder, best first. `more`: files beyond the limit that this client may read match too. */
export async function bestNames(
  files: readonly { abs: string; rel: string }[],
  term: string,
  canRead: (file: string) => Promise<boolean>,
  cancelled: () => boolean,
) {
  const matching: { abs: string; rel: string; score: number }[] = [];
  // Cut like a longer term of any kind: what is past it narrows a list of names no further that anyone would read.
  const words = term.slice(0, FIND_LIMITS.name);
  let turn = Number.NEGATIVE_INFINITY;
  for (const { abs, rel } of files) {
    if (performance.now() - turn >= TURN_MS) {
      await setImmediate();
      if (cancelled()) return { found: [], more: false };
      turn = performance.now();
    }
    const match = fuzzyScore(words, rel);
    if (match) matching.push({ abs, rel, score: match.score });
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
