import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runGitBin, withGitEnv } from '@conduit/git/git-exec';
import type { HostToWebview, WebviewToHost } from '@conduit/workspace/protocol';
import type { Session } from '@conduit/workspace/types';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { testTempDir } from '../../../../test/helpers/temp-roots';
import { createChanges } from './changes';
import { inOwnHistory } from './own-history';
import { createWindowProject } from './window-project';

/** `shared` is a linked worktree on the branch `feature`; its repository is in `main`. */
let main: string;
let shared: string;
let ids: Record<'first' | 'fork' | 'feature' | 'trunk' | 'secret', string>;
const git = async (cwd: string, ...args: string[]) => {
  const r = await runGitBin('git', args, { cwd });
  if (!r.ok) throw new Error(r.stderr);
  return r.stdout.trim();
};
async function commit(cwd: string, file: string, text: string, message: string) {
  writeFileSync(join(cwd, file), text);
  await git(cwd, 'add', '--', file);
  await git(cwd, 'commit', '-q', '-m', message);
  return git(cwd, 'rev-parse', 'HEAD');
}
beforeEach(async () => {
  const base = testTempDir('shared-worktree-');
  main = join(base, 'main');
  shared = join(base, 'shared');
  await git(base, 'init', '-q', '-b', 'trunk', main);
  await git(main, 'config', 'user.name', 'Test');
  await git(main, 'config', 'user.email', 'test@example.invalid');
  const first = await commit(main, 'a.txt', 'one\n', 'first');
  const fork = await commit(main, 'a.txt', 'two\n', 'fork');
  await git(main, 'worktree', 'add', '-q', '-b', 'feature', shared);
  const feature = await commit(shared, 'b.txt', 'mine\n', 'feature work');
  const trunk = await commit(main, 'c.txt', 'later\n', 'trunk work');
  await git(main, 'checkout', '-q', '-b', 'secret-plan');
  const secret = await commit(main, 'secret.txt', 'secret text\n', 'secret work');
  await git(main, 'checkout', '-q', 'trunk');
  await git(main, 'branch', 'secret-name', first);
  await git(main, 'tag', 'secret-tag', fork);
  // Git prefers a tag to a branch of the same name.
  await git(main, 'tag', 'feature', secret);
  writeFileSync(join(main, 'a.txt'), 'secret stash\n');
  await git(main, 'stash', 'push', '-q', '-m', 'secret stash');
  ids = { first, fork, feature, trunk, secret };
});

const open = new Set<{ close(): void }>();
afterEach(() => {
  for (const project of open) project.close();
  open.clear();
});
function setup(over: { roots?: () => string[]; owner?: boolean } = {}) {
  const session: Session = {
    id: 's',
    name: 'session',
    home: shared,
    roots: [],
    agentId: 'agent',
    status: 'running',
    createdAt: 0,
    lastActiveAt: 0,
  };
  const messages: HostToWebview[] = [];
  const project = createWindowProject({
    changes: createChanges(),
    who: { person: 'ben', device: 'd', via: 'client' },
    sessions: () => [session],
    roots: (id) => (id ? [shared] : (over.roots?.() ?? [shared])),
    allow: (action) => action !== 'machine.settings' || over.owner === true,
    emit: (m) => messages.push(m),
    userData: testTempDir('user-'),
    suspect: vi.fn(),
    warn: vi.fn(),
    setRepos: () => true,
    pinRepo: vi.fn(),
    unpinRepo: vi.fn(),
    setAutoRepo: vi.fn(),
    mergeRepoGit: vi.fn(),
  });
  open.add(project);
  async function ask(message: WebviewToHost) {
    messages.length = 0;
    await project.post(message);
    // A branch switch waits for the first scan, which also says that the files are listed.
    const answers = messages.filter((m) => m.type !== 'fileIndexChanged');
    expect(answers).toHaveLength(1);
    return answers[0];
  }
  const history = async (more: { before?: string; query?: string; limit?: number } = {}) => {
    const m = await ask({ type: 'git:history', sessionId: 's', ...more });
    if (m.type !== 'git:historyResult') throw new Error(m.type);
    return m;
  };
  const commitDiff = async (sha: string) => {
    const m = await ask({ type: 'git:commitDiff', sessionId: 's', sha, requestId: 1 });
    if (m.type !== 'git:commitDiffResult') throw new Error(m.type);
    return m;
  };
  const range = async (base: object, head: object) => {
    const post = { type: 'git:rangeDiff', sessionId: 's', base, head, requestId: 1 };
    const m = await ask(post as WebviewToHost);
    if (m.type !== 'git:rangeDiffResult') throw new Error(m.type);
    return m;
  };
  return { project, ask, history, commitDiff, range, messages };
}
const NOWHERE = 'deadbeef'.repeat(5);
const commitOf = (sha: string) => ({ kind: 'commit', sha });

it('shows only the history that the shared worktree is on, and no other name', async () => {
  const { history } = setup();
  const all = await history();
  expect(all.commits.map((c) => c.subject)).toEqual(['feature work', 'fork', 'first']);
  expect(all.commits.map((c) => c.refs)).toEqual([
    [
      { kind: 'head', name: 'HEAD' },
      { kind: 'branch', name: 'feature' },
    ],
    [],
    [],
  ]);
  expect((await history({ query: 'work' })).commits.map((c) => c.subject)).toEqual([
    'feature work',
  ]);
  expect((await history({ query: 'secret' })).state).toBe('empty');
  expect((await history({ query: 'fork' })).commits).toMatchObject([{ sha: ids.fork, refs: [] }]);
  expect((await history({ before: ids.fork })).commits.map((c) => c.subject)).toEqual(['first']);
  expect(await history({ before: ids.secret })).toEqual(await history({ before: NOWHERE }));
});

it('answers about a commit elsewhere as about one that does not exist', async () => {
  const { ask, commitDiff, range } = setup();
  expect((await commitDiff(ids.feature)).files).toMatchObject([{ path: 'b.txt', work: 'mine\n' }]);
  const tree = await git(main, 'rev-parse', `${ids.secret}^{tree}`);
  const stash = await git(main, 'rev-parse', 'refs/stash');
  const nothing = await commitDiff(NOWHERE);
  for (const sha of [ids.secret, ids.trunk, ids.secret.slice(0, 9), tree, stash])
    expect(await commitDiff(sha)).toEqual({ ...nothing, sha });
  const none = await range(commitOf(NOWHERE), commitOf(ids.feature));
  expect(none.error).toBeTruthy();
  for (const [base, head] of [
    [ids.secret, ids.feature],
    [ids.first, ids.secret],
  ]) {
    const { error, files } = await range(commitOf(base), commitOf(head));
    expect({ error, files }).toEqual({ error: none.error, files: [] });
  }
  expect(
    await ask({
      type: 'validateCommits',
      sessionId: 's',
      tokens: [ids.secret, ids.first, NOWHERE, ids.trunk.slice(0, 8), ids.feature.slice(0, 8)],
    }),
  ).toMatchObject({
    results: [null, ids.first, null, null, ids.feature].map((commit) => ({ commit })),
  });
});

it('takes no commit for its own when Git could not say so', async () => {
  expect([...(await inOwnHistory(shared, [ids.secret, ids.fork]))]).toEqual([ids.fork]);
  expect([...(await inOwnHistory(shared, [ids.secret, ids.fork, NOWHERE]))]).toEqual([]);
});

it('names and compares no other branch or tag', async () => {
  const { ask, range } = setup();
  expect(await ask({ type: 'git:refs', sessionId: 's' })).toEqual({
    type: 'git:refsResult',
    sessionId: 's',
    branches: ['feature'],
    current: 'feature',
    remotes: [],
    tags: [],
  });
  const from = commitOf(ids.first);
  const unknown = await range(from, { kind: 'branch', ref: 'no-such-branch' });
  expect(unknown.error).toBeTruthy();
  for (const head of [
    { kind: 'branch', ref: 'secret-plan' },
    { kind: 'branch', ref: 'trunk' },
    { kind: 'tag', ref: 'secret-tag' },
    { kind: 'tag', ref: 'feature' },
  ]) {
    const { error, files } = await range(from, head);
    expect({ error, files }).toEqual({ error: unknown.error, files: [] });
  }
  const own = await range(from, { kind: 'branch', ref: 'feature' });
  expect(own.files.map((f) => f.path)).toEqual(['a.txt', 'b.txt']);
});

it('finds where the branch began, without showing what came after it elsewhere', async () => {
  const { ask } = setup();
  await git(main, 'branch', '-m', 'trunk', 'main');
  const preset = { type: 'git:resolveRange', sessionId: 's', requestId: 1 } as const;
  expect(await ask({ ...preset, preset: 'branchPoint' })).toMatchObject({
    base: commitOf(ids.fork),
    head: commitOf(ids.feature),
  });
  await git(shared, 'branch', '-q', '--set-upstream-to=main');
  const ahead = await ask({ ...preset, preset: 'unpushed' });
  expect(ahead).toMatchObject({ error: expect.any(String) });
  expect(JSON.stringify(ahead)).not.toContain(ids.trunk);
});

it("neither takes the owner's stash nor adds to it, and stays on its branch", async () => {
  const { project, ask } = setup();
  const stashes = await git(main, 'stash', 'list');
  writeFileSync(join(shared, 'b.txt'), 'changed\n');
  for (const op of ['stashPush', 'stashPop'] as const)
    expect(await project.calls.gitAction({ root: shared, op })).toEqual({
      ok: false,
      error: expect.stringMatching(/worktree/),
    });
  expect(await git(main, 'stash', 'list')).toBe(stashes);
  expect(await git(shared, 'status', '--porcelain')).toBe('M b.txt');
  await git(shared, 'checkout', '-q', '--', 'b.txt');
  const to = (ref: string) =>
    ask({ type: 'git:switch', sessionId: 's', target: { kind: 'branch', ref } });
  const refused = await to('no-such-branch');
  expect(refused).toMatchObject({ ok: false });
  expect(await to('secret-name')).toEqual(refused);
  expect(await git(shared, 'symbolic-ref', 'HEAD')).toBe('refs/heads/feature');
  writeFileSync(join(shared, 'b.txt'), 'changed\n');
  expect(await project.calls.gitAction({ root: shared, op: 'stageAll' })).toEqual({ ok: true });
});

it('shows a worktree without a branch or a commit as it is', async () => {
  const { ask, history } = setup();
  await git(shared, 'checkout', '-q', '--detach', ids.fork);
  expect((await history()).commits.map((c) => c.refs)).toEqual([
    [{ kind: 'head', name: 'HEAD' }],
    [],
  ]);
  const refs = { type: 'git:refs', sessionId: 's' } as const;
  expect(await ask(refs)).toMatchObject({ branches: [], current: null });
  await git(shared, 'checkout', '-q', '--orphan', 'new');
  expect(await history()).toMatchObject({ state: 'empty', commits: [] });
  expect(await history({ query: 'work' })).toMatchObject({ state: 'empty', commits: [] });
  expect(await ask(refs)).toMatchObject({ branches: ['new'], current: 'new' });
});

it.each([
  ['the owner of this computer', () => ({ owner: true })],
  ['who has the whole repository too', () => ({ roots: () => [shared, main] })],
])('shows all of it to %s', async (_, over) => {
  const { project, ask, history, commitDiff } = setup(over());
  expect((await history()).commits.map((c) => c.subject)).toContain('secret work');
  expect((await commitDiff(ids.secret)).files).toMatchObject([{ path: 'secret.txt' }]);
  const refs = await ask({ type: 'git:refs', sessionId: 's' });
  expect(refs).toMatchObject({
    branches: expect.arrayContaining(['secret-plan']),
    tags: expect.arrayContaining(['secret-tag']),
  });
  expect(await project.calls.gitAction({ root: shared, op: 'stashPop' })).toEqual({ ok: true });
  expect(await git(main, 'stash', 'list')).toBe('');
});

it('shows and takes nothing more when the rest of the repository stops being shared meanwhile', async () => {
  let left = Infinity;
  let asked = 0;
  const { project, messages } = setup({
    roots: () => {
      asked++;
      return left-- > 0 ? [shared, main] : [shared];
    },
  });
  await project.post({ type: 'git:history', sessionId: 's' });
  expect(JSON.stringify(messages)).toContain('secret work');
  const moments = asked;
  // It can happen between any two steps.
  for (let after = 0; after < moments; after++) {
    messages.length = 0;
    left = after;
    await project.post({ type: 'git:history', sessionId: 's' });
    expect(JSON.stringify(messages)).not.toContain('secret');
  }
  const stashes = await git(main, 'stash', 'list');
  for (let after = 0; ; after++) {
    left = after;
    asked = 0;
    if ((await project.calls.gitAction({ root: shared, op: 'stashPop' })).ok) {
      // Only once access lasted until the last look at it.
      expect(asked - after).toBeLessThanOrEqual(1);
      break;
    }
    expect(await git(main, 'stash', 'list')).toBe(stashes);
  }
}, 30_000);

it('follows no replaced or grafted commit out of the worktree’s own history', async () => {
  const { history, commitDiff } = setup();
  const [own, nothing] = [await history(), await commitDiff(NOWHERE)];
  await git(main, 'replace', '--graft', ids.feature, ids.secret);
  const check = async () => {
    expect((await history()).commits).toEqual(own.commits);
    expect(await commitDiff(ids.secret)).toEqual({ ...nothing, sha: ids.secret });
  };
  await check();
  await git(main, 'replace', '-d', ids.feature);
  mkdirSync(join(main, '.git', 'info'), { recursive: true });
  writeFileSync(join(main, '.git', 'info', 'grafts'), `${ids.feature} ${ids.secret}\n`);
  await check();
  const whole = setup({ owner: true });
  expect((await whole.history({ query: 'secret work' })).commits).not.toHaveLength(0);
});

it('takes the worktree’s own part of the Git folder for no more than that', async () => {
  const { history, ask } = setup({
    roots: () => [shared, join(main, '.git', 'worktrees', 'shared')],
  });
  expect(JSON.stringify(await history())).not.toContain('secret');
  expect(JSON.stringify(await ask({ type: 'git:refs', sessionId: 's' }))).not.toContain('secret');
});

it.each([true, false])('pages through all of it, each commit once, whole %s', async (owner) => {
  await git(shared, 'checkout', '-q', '-b', 'side', ids.first);
  await commit(shared, 's.txt', 'side\n', 'side work');
  await git(shared, 'checkout', '-q', 'feature');
  await git(shared, 'merge', '-q', '--no-edit', 'refs/heads/side');
  // A computer whose clock was years behind: by date alone this one would come last.
  const old = await withGitEnv({ GIT_COMMITTER_DATE: '2001-01-01T00:00:00Z' }, () =>
    commit(shared, 'late.txt', 'late\n', 'wrong clock'),
  );
  expect(old).toBeTruthy();
  const { history } = setup({ owner });
  const all = (await history({ limit: 100 })).commits;
  expect(all.map((c) => c.subject)).toContain('side work');
  const paged: typeof all = [];
  for (let page = await history({ limit: 2 }); ; ) {
    expect(page.commits.length).toBeLessThanOrEqual(2);
    paged.push(...page.commits);
    if (!page.hasMore) break;
    page = await history({ limit: 2, before: page.commits.at(-1)?.sha });
    expect(page.state).toBe('ok');
  }
  expect(paged).toEqual(all);
  expect(await history({ before: all.at(-1)?.sha })).toMatchObject({ commits: [], hasMore: false });
  expect(await history({ before: NOWHERE })).toMatchObject({ commits: [], state: 'error' });
});

describe.each([true, false])('in a repository with SHA-256 ids, whole %s', (owner) => {
  it('opens, compares, pages and names commits', async () => {
    const base = testTempDir('sha256-');
    main = join(base, 'main');
    shared = join(base, 'shared');
    await git(base, 'init', '-q', '--object-format=sha256', '-b', 'trunk', main);
    await git(main, 'config', 'user.name', 'Test');
    await git(main, 'config', 'user.email', 'test@example.invalid');
    const first = await commit(main, 'a.txt', 'one\n', 'first');
    await git(main, 'worktree', 'add', '-q', '-b', 'feature', shared);
    const second = await commit(shared, 'a.txt', 'two\n', 'second');
    expect(second).toHaveLength(64);
    const { history, commitDiff, range, ask } = setup({ owner });
    expect((await history()).commits.map((c) => c.sha)).toEqual([second, first]);
    expect((await history({ before: second })).commits.map((c) => c.sha)).toEqual([first]);
    expect((await commitDiff(second)).files).toMatchObject([
      { path: 'a.txt', head: 'one\n', work: 'two\n' },
    ]);
    expect((await commitDiff(first)).files).toMatchObject([{ path: 'a.txt', work: 'one\n' }]);
    expect((await range(commitOf(first), commitOf(second))).files).toMatchObject([
      { path: 'a.txt', head: 'one\n', work: 'two\n' },
    ]);
    const blame = await ask({ type: 'git:blame', sessionId: 's', path: join(shared, 'a.txt') });
    expect(JSON.stringify(blame)).toContain(second);
  });
});
