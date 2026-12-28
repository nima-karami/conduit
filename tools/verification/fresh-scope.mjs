/**
 * What verify.yml's `fresh` job checks: a change answers for its own commits, and everything else
 * for the whole history. Why: docs/plans/2026-12-26-reliable-tests.plan.md, decision 6.
 */
import { spawnSync } from 'node:child_process';
import { appendFileSync, readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

/** What the audit gate reads: both lockfiles, and the exceptions that let an advisory through. */
const AUDITED = ['package-lock.json', 'tools/storybook/package-lock.json', 'audit-exceptions.json'];

/**
 * @param {{ eventName: string, refType: string, event: any }} run
 * @param {{ hasCommit: (sha: string) => boolean, changedFiles: (range: string) => string[] }} git
 */
export function freshScope({ eventName, refType, event }, { hasCommit, changedFiles }) {
  const everything = { range: '', audit: true };
  let base;
  let head;
  if (eventName === 'pull_request') {
    base = event.pull_request.base.sha;
    head = event.pull_request.head.sha;
  } else if (eventName === 'push' && refType === 'branch') {
    base = event.before;
    head = event.after;
  } else return everything;
  // A new branch has no earlier commit, and a force push can leave it out of the clone.
  if (![base, head].every((sha) => /^[0-9a-f]{40}$/.test(sha ?? '') && hasCommit(sha))) {
    return everything;
  }
  // Three dots leave out what the base branch changed meanwhile.
  const changed = changedFiles(`${base}...${head}`);
  return { range: `${base}..${head}`, audit: AUDITED.some((file) => changed.includes(file)) };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const git = (...args) => spawnSync('git', args, { encoding: 'utf8' });
  const { range, audit } = freshScope(
    {
      eventName: process.env.GITHUB_EVENT_NAME,
      refType: process.env.GITHUB_REF_TYPE,
      event: JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8')),
    },
    {
      hasCommit: (sha) => git('cat-file', '-e', `${sha}^{commit}`).status === 0,
      changedFiles: (between) => {
        const diff = git('diff', '--name-only', '--no-renames', between);
        if (diff.status !== 0) throw new Error(`git diff ${between}: ${diff.stderr}`);
        return diff.stdout.split('\n').filter(Boolean);
      },
    },
  );
  console.log(
    `Secret scan: ${range || 'full history'}. Dependency audit: ${audit ? 'yes' : 'no'}.`,
  );
  appendFileSync(process.env.GITHUB_OUTPUT, `range=${range}\naudit=${audit}\n`);
}
