// Lightweight fuzzy subsequence matcher for the command palette. Not a full
// fzf — just enough to rank file paths / session names by a typed query.

export interface FuzzyResult<T> {
  item: T;
  score: number;
  positions: number[]; // matched character indices in the target (for highlight)
}

const isSep = (c: string) =>
  c === '/' || c === '\\' || c === '-' || c === '_' || c === '.' || c === ' ';

/** Bonuses for consecutive matches, matches after a separator, and matches at the start. */
function scoreAt(positions: number[], t: string, lastSlash: number): number {
  let score = 0;
  positions.forEach((ti, i) => {
    score += 1;
    if (i > 0 && ti === positions[i - 1] + 1) score += 5; // consecutive run
    if (ti === 0 || isSep(t[ti - 1])) score += 8; // word/segment start
  });
  // Prefer shorter targets and matches nearer the end of the path (filename).
  score -= t.length * 0.05;
  if (positions.length && positions[0] > lastSlash) score += 6; // match is in the basename
  return score;
}

/**
 * Score `query` against `text` (case-insensitive subsequence). Returns null when
 * the query is not a subsequence. Higher score = better.
 */
export function fuzzyScore(
  query: string,
  text: string,
): { score: number; positions: number[] } | null {
  if (!query) return { score: 1, positions: [] };
  const q = query.toLowerCase();
  const t = text.toLowerCase();
  const positions: number[] = [];
  for (let ti = 0; ti < t.length && positions.length < q.length; ti++) {
    if (t[ti] === q[positions.length]) positions.push(ti);
  }
  if (positions.length < q.length) return null;

  const lastSlash = Math.max(t.lastIndexOf('/'), t.lastIndexOf('\\'));
  const best = { score: scoreAt(positions, t, lastSlash), positions };
  // Taking each letter where it first appears misses the word itself, as in "docs/catalogue".
  for (const at of new Set([t.indexOf(q), t.lastIndexOf(q)])) {
    if (at < 0) continue;
    const run = Array.from({ length: q.length }, (_, i) => at + i);
    const score = scoreAt(run, t, lastSlash);
    if (score > best.score) Object.assign(best, { score, positions: run });
  }
  return best;
}

/** Filter + rank `items` by `query` using `key` to extract the searchable text. */
export function fuzzyFilter<T>(
  query: string,
  items: T[],
  key: (t: T) => string,
  limit = 50,
): FuzzyResult<T>[] {
  const out: FuzzyResult<T>[] = [];
  for (const item of items) {
    const m = fuzzyScore(query, key(item));
    if (m) out.push({ item, score: m.score, positions: m.positions });
  }
  out.sort((a, b) => b.score - a.score);
  return out.slice(0, limit);
}
