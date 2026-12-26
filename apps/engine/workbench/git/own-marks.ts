import type { ReviewMark } from '@conduit/workspace/review-marks';
import { inOwnHistory, ownBranch } from './own-history';

/** What a mark was made in, by name: `c:` a commit, `b:` a branch, `t:` a tag (see `rangeKey`). */
function namesIn(source: string): string[] {
  if (source.startsWith('commit:')) return [`c:${source.slice('commit:'.length)}`];
  if (source.startsWith('range:')) return source.slice('range:'.length).split('...');
  return [source];
}

/** Those that name only the worktree's own branch and commits it is on or came from. */
export async function marksOfOwnBranch(
  cwd: string,
  marks: readonly ReviewMark[],
): Promise<ReviewMark[]> {
  const commits = marks.flatMap(({ source }) =>
    namesIn(source).flatMap((name) => (name.startsWith('c:') ? [name.slice(2)] : [])),
  );
  const [history, branch] = [await inOwnHistory(cwd, commits), await ownBranch(cwd)];
  const own = (name: string) =>
    /^working(:|$)/.test(name) ||
    (branch !== null && name === `b:${branch}`) ||
    (name.startsWith('c:') && history.has(name.slice(2)));
  return marks.filter(({ source }) => namesIn(source).every(own));
}
