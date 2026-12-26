/**
 * Pure host-side helpers for terminal commit-hash validation. The renderer detects
 * candidate hex tokens (packages/client/terminal/terminal-links.ts); the host re-asserts the hex class and
 * confirms each is a real commit object before linking. See
 * docs/specs/archive/2026-06-29-terminal-commit-link.md §3.2.
 */

const COMMIT_HEX_RE = /^[0-9a-f]{7,64}$/;
const COMMIT_ID_RE = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

/**
 * Host re-assertion of the renderer's shape: lowercase hex, 7–40 chars, or up to 64 with SHA-256. A candidate string is
 * never passed to git until this passes (defense in depth, mirrors `git:switch`'s ref check).
 */
export function isCommitHex(token: string): boolean {
  return COMMIT_HEX_RE.test(token);
}

/** A whole id, by SHA-1 or SHA-256. */
export function isCommitId(id: string): boolean {
  return COMMIT_ID_RE.test(id);
}

/** One token → its resolved full sha, or null when it is not a commit object. */
export interface CommitValidation {
  token: string;
  commit: string | null;
}

/**
 * Parse `git cat-file --batch-check` stdout, zipping its one-line-per-input output back to the
 * `tokens` fed on stdin (in order). A line resolves only when it names a real `commit` object
 * (`<id> commit <size>`); `missing`, `ambiguous`, and non-commit types (blob/tree/tag) → null.
 */
export function parseBatchCheck(stdout: string, tokens: string[]): CommitValidation[] {
  const lines = stdout.split('\n');
  if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
  return tokens.map((token, i) => {
    const [id, type] = (lines[i] ?? '').split(' ');
    return { token, commit: type === 'commit' && isCommitId(id) ? id : null };
  });
}
