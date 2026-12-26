import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runGitBin } from '@conduit/git/git-exec';
import type { GitOp } from '@conduit/workspace/workbench/git-actions';
import { expect, it, vi } from 'vitest';
import { testTempDir } from '../../../../test/helpers/temp-roots';
import { createChanges } from './changes';
import { createWindowGit } from './window-git';

const ops: GitOp[] = [
  'stageFile',
  'unstageFile',
  'discardTracked',
  'discardUntracked',
  'stageAll',
  'unstageAll',
  'stashPush',
  'stashPop',
  'stageHunk',
  'unstageHunk',
  'discardHunk',
];
it.each(ops)('refuses %s without git.write', async (op) => {
  const root = testTempDir('git-action-');
  const allow = vi.fn((action: string) => action !== 'git.write');
  const deps = {
    owner: false,
    userData: root,
    pinRepo: vi.fn(),
    unpinRepo: vi.fn(),
    setAutoRepo: vi.fn(),
    mergeRepoGit: vi.fn(),
    sessions: () => [],
    roots: () => [root],
    allow,
    emit: vi.fn(),
  };
  const git = createWindowGit(deps, createChanges().open(deps, vi.fn()));
  const request = {
    op,
    root,
    ...(op.includes('Hunk')
      ? {
          path: 'note',
          range: { new: [1, 1] as [number, number], old: [1, 1] as [number, number] },
        }
      : op.includes('File') || op.startsWith('discard')
        ? { path: 'note' }
        : {}),
  };
  try {
    expect(await git.calls.gitAction(request)).toEqual({
      ok: false,
      error: 'Unknown or untrusted repository root.',
    });
    expect(allow.mock.calls.some(([a]) => a === 'git.write')).toBe(true);
  } finally {
    await git.close();
  }
});
it('allows a visible repo, refuses an outside repo, parent repository and linked directory', async () => {
  const base = testTempDir('git-visible-'),
    root = join(base, 'root'),
    outside = join(base, 'other'),
    sub = join(root, 'sub');
  for (const cwd of [root, outside]) {
    mkdirSync(cwd);
    expect((await runGitBin('git', ['init', '-q'], { cwd })).ok).toBe(true);
  }
  mkdirSync(sub);
  symlinkSync(outside, join(root, 'linked'), 'junction');
  writeFileSync(join(root, 'file'), 'hi');
  const deps = {
    owner: false,
    userData: root,
    pinRepo: vi.fn(),
    unpinRepo: vi.fn(),
    setAutoRepo: vi.fn(),
    mergeRepoGit: vi.fn(),
    sessions: () => [],
    roots: () => [root],
    allow: () => true,
    emit: vi.fn(),
  };
  const git = createWindowGit(deps, createChanges().open(deps, vi.fn()));
  try {
    for (const cwd of [sub, outside, join(root, 'linked')])
      expect((await git.calls.gitAction({ op: 'stageAll', root: cwd })).ok).toBe(false);
    expect((await git.calls.gitAction({ op: 'stageFile', root, path: 'file' })).ok).toBe(true);
  } finally {
    await git.close();
  }
});

it('accepts only hex object IDs in history, commit, range and terminal messages', async () => {
  const { gitMessages } = await import('./messages');
  for (const sha of ['abcdef0', '--help', 'HEAD', 'abcdef0~1', 'abcdef0\n']) {
    for (const message of [
      { type: 'git:history', before: sha },
      { type: 'git:commitDiff', sha, requestId: 1 },
      {
        type: 'git:rangeDiff',
        base: { kind: 'commit', sha },
        head: { kind: 'working' },
        requestId: 2,
      },
      { type: 'validateCommits', tokens: [sha] },
    ])
      expect(gitMessages.safeParse({ ...message, sessionId: 's' }).success).toBe(sha === 'abcdef0');
  }
});
