import { runGit } from '@conduit/git/git-exec';
import { GIT_TIMEOUT } from '@conduit/protocol/git';
import { isCommitId } from '@conduit/workspace/workbench/commit-token';

/** No repository has it. Asked about in place of a commit that isn't shared, so that both get the same answer. */
export const NO_COMMIT = 'f'.repeat(40);

/** Those of these commits that the worktree is on or came from. */
export async function inOwnHistory(
  cwd: string,
  commits: readonly string[],
): Promise<ReadonlySet<string>> {
  const asked = new Set(commits.filter(isCommitId));
  if (!asked.size) return asked;
  // Lists what they reach and HEAD doesn't, which includes each of them that HEAD doesn't reach.
  const r = await runGit(['rev-list', '--stdin'], {
    cwd,
    timeoutMs: GIT_TIMEOUT.metadata,
    maxBuffer: 4 * 1024 * 1024,
    stdin: `${[...asked].join('\n')}\n^HEAD\n`,
  });
  // A list that was cut short says nothing about the rest.
  if (!r.ok) return new Set();
  for (const id of r.stdout.split('\n')) asked.delete(id);
  return asked;
}

/** The branch the worktree is on, also before its first commit. */
export async function ownBranch(cwd: string): Promise<string | null> {
  const r = await runGit(['symbolic-ref', '--quiet', 'HEAD'], {
    cwd,
    timeoutMs: GIT_TIMEOUT.metadata,
  });
  const branch = /^refs\/heads\/(.+)$/.exec(r.ok ? r.stdout.trim() : '');
  return branch?.[1] ?? null;
}

export async function ownCommit(cwd: string): Promise<string | null> {
  const r = await runGit(['rev-parse', '--verify', '--quiet', 'HEAD^{commit}'], {
    cwd,
    timeoutMs: GIT_TIMEOUT.metadata,
  });
  return r.ok ? r.stdout.trim() || null : null;
}
