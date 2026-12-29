import { execFile, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import * as gitExec from '@conduit/git/git-exec';
import { runGitBin } from '@conduit/git/git-exec';
import { watchDirWhilePresent } from '@conduit/node-support/watch-dir';
import { MAX_DOCUMENT_BYTES } from '@conduit/node-support/workbench/conduit-fs';
import { folderKey } from '@conduit/workspace/folder-key';
import * as places from '@conduit/workspace/place';
import type { HostToWebview } from '@conduit/workspace/protocol';
import type { Session } from '@conduit/workspace/types';
import { expect, it, vi } from 'vitest';
import { silentPipe, withoutWaiting } from '../../../../test/helpers/silent-pipe';
import { testTempDir } from '../../../../test/helpers/temp-roots';
import type { Pause } from '../inspection';
import { createChanges } from './changes';
import { guardFixture } from './guard-fixture.fake';
import { createWindowProject } from './window-project';

vi.mock('node:child_process', { spy: true });
vi.mock('@conduit/node-support/watch-dir', { spy: true });

function setup(
  owner = false,
  allow: (file: string, action: string) => boolean = (file) => !!file,
  reviewOwner?: () => boolean,
  pause?: Pause,
) {
  const root = testTempDir('project-'),
    other = testTempDir('private-');
  const s: Session = {
    id: 's',
    name: 'session',
    home: root,
    roots: [],
    agentId: 'agent',
    status: 'running',
    createdAt: 0,
    lastActiveAt: 0,
  };
  const messages: HostToWebview[] = [];
  const linkLog = { debug: vi.fn(), warn: vi.fn() };
  const mergeRepoGit = vi.fn();
  const pinRepo = vi.fn();
  const project = createWindowProject({
    changes: createChanges(),
    who: owner ? 'local' : { person: 'owner', device: 'second', via: 'client' },
    sessions: () => [s],
    roots: (id) => (id && id !== s.id ? [] : [s.home]),
    allow: (action, file) => allow(file, action),
    emit: (m) => messages.push(m),
    userData: root,
    suspect: vi.fn(),
    warn: vi.fn(),
    linkLog,
    setRepos: (_, repos) => {
      s.repos = repos;
      return true;
    },
    pinRepo,
    unpinRepo: vi.fn(),
    setAutoRepo: vi.fn(),
    mergeRepoGit,
    reviewOwner,
    pause,
  });
  return { root, other, s, messages, project, mergeRepoGit, pinRepo, linkLog };
}

function holdFirstScan() {
  const started = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  return {
    started: started.promise,
    release: finish.resolve,
    pause: async () => {
      started.resolve();
      await finish.promise;
    },
  };
}
it('streams seeds first, then only new sources, and excludes links and imports outside the session', async () => {
  const { root, other, messages, project } = setup();
  const seed = join(root, 'z.ts');
  writeFileSync(seed, 'import "./b"');
  writeFileSync(join(root, 'a.ts'), 'export const a=1');
  writeFileSync(join(root, 'b.ts'), 'export const b=1');
  writeFileSync(join(other, 'private.ts'), 'private content');
  symlinkSync(other, join(root, 'link'), 'junction');
  try {
    await project.post({ type: 'indexProject', root, seeds: [seed] });
    expect(messages[0]).toMatchObject({ type: 'projectFiles', seq: 0, total: 3, done: true });
    const first = messages[0];
    if (first.type === 'projectFiles')
      expect(first.files.map((f) => f.path)).toEqual([
        seed,
        join(root, 'b.ts'),
        join(root, 'a.ts'),
      ]);
    writeFileSync(join(root, 'c.ts'), 'export const c=1');
    await project.post({ type: 'indexProject', root, incremental: true });
    expect(messages[1]).toMatchObject({
      files: [{ path: join(root, 'c.ts') }],
      type: 'projectFiles',
      seq: 1,
      supplemental: true,
      total: 1,
      done: true,
    });
    await project.post({
      type: 'resolveModule',
      sessionId: 's',
      fromFile: seed,
      specifier: './link/private',
      requestId: 1,
    });
    expect(messages.at(-1)).toMatchObject({ type: 'resolveModuleResult', ok: false });
    await project.post({
      type: 'contentSearch',
      root: other,
      sessionId: 's',
      requestId: 2,
      query: { text: 'private' },
    });
    expect(messages.at(-1)).toMatchObject({
      type: 'contentSearchResults',
      results: [],
      error: expect.any(String),
    });
    expect(JSON.stringify(messages)).not.toContain('private content');
  } finally {
    project.close();
  }
});
it('discovers repos for the requested project, filters hidden sessions and answers history and refs', async () => {
  const { root, s, project, messages } = setup();
  const git = async (...args: string[]) =>
    expect((await runGitBin('git', args, { cwd: root })).ok).toBe(true);
  await git('init', '-q', '-b', 'trunk');
  await git(
    '-c',
    'user.name=Test',
    '-c',
    'user.email=test@example.invalid',
    'commit',
    '-q',
    '--allow-empty',
    '-m',
    'initial',
  );
  try {
    project.show(['s', 'hidden']);
    await project.post({ type: 'requestProject', path: root, sessionId: 's' });
    await vi.waitFor(() => expect(s.repos?.[0]?.root).toBe(root), { timeout: 4000 });
    await project.post({ type: 'git:history', sessionId: 's', repoRoot: root });
    await project.post({ type: 'git:refs', sessionId: 's', repoRoot: root });
    await project.post({ type: 'git:refs', sessionId: 'hidden', repoRoot: root });
    expect(messages).toContainEqual(
      expect.objectContaining({ type: 'git:refsResult', current: 'trunk' }),
    );
    expect(messages).toContainEqual(
      expect.objectContaining({ type: 'git:historyResult', commits: [expect.anything()] }),
    );
    expect(messages.some((m) => 'sessionId' in m && m.sessionId === 'hidden')).toBe(false);
  } finally {
    project.close();
  }
});

async function fixture(cwd: string) {
  const git = async (...args: string[]) => {
    const result = await runGitBin(
      'git',
      ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', ...args],
      { cwd },
    );
    expect(result.ok).toBe(true);
    return result.stdout.trim();
  };
  await git('init', '-q', '-b', 'trunk');
  await git('commit', '--allow-empty', '-qm', 'initial');
  const base = await git('rev-parse', 'HEAD');
  for (const name of ['private', 'duplicate', 'visible'])
    writeFileSync(join(cwd, name), name === 'visible' ? 'public' : 'hidden-marker');
  await git('add', '.');
  await git('commit', '-qm', 'second');
  return { git, base, sha: await git('rev-parse', 'HEAD') };
}

it('keeps an external LFS store out of a remote image diff', async () => {
  const remote = setup();
  const local = setup(true);
  const { root, other } = remote;
  try {
    const { git } = await fixture(root);
    const image = Buffer.from('fixture-image-bytes');
    const oid = createHash('sha256').update(image).digest('hex');
    const folder = join(other, 'objects', oid.slice(0, 2), oid.slice(2, 4));
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, oid), image);
    writeFileSync(
      join(root, 'pic.png'),
      `version https://git-lfs.github.com/spec/v1\noid sha256:${oid}\nsize ${image.length}\n`,
    );
    await git('add', 'pic.png');
    await git('commit', '-qm', 'image');
    await git('config', 'lfs.storage', other);
    const sha = await git('rev-parse', 'HEAD');
    local.s.home = root;
    for (const client of [local, remote]) {
      await client.project.post({ type: 'git:commitDiff', sessionId: 's', requestId: 1, sha });
      expect(client.messages.at(-1)).toMatchObject({
        type: 'git:commitDiffResult',
        files: [{ path: 'pic.png' }],
      });
    }
    expect(JSON.stringify(local.messages)).toContain(image.toString('base64'));
    expect(JSON.stringify(remote.messages)).not.toContain(image.toString('base64'));
  } finally {
    remote.project.close();
    local.project.close();
  }
});

it.each(['outside the repo', 'through a linked folder'])(
  'filters a remote index path %s from status and line counts',
  async (where) => {
    const { root, other, s, project, messages } = setup();
    try {
      const repo = join(root, 'repo');
      mkdirSync(repo);
      s.home = repo;
      const { git } = await fixture(repo);
      const link = where === 'through a linked folder';
      const outside = link ? other : root;
      writeFileSync(join(outside, 'away.txt'), 'one\ntwo\nthree\nfour\nfive\nsix\nseven\n');
      const path = link ? 'link/away.txt' : '../away.txt';
      const blob = await git('rev-parse', 'HEAD:visible');
      // Git refuses to add a parent segment. Replace a same-length placeholder in the index.
      const staged = link ? path : 'aa/away.txt';
      await git('update-index', '--add', '--cacheinfo', `100644,${blob},${staged}`);
      if (link) symlinkSync(other, join(repo, 'link'), 'junction');
      else {
        const file = join(repo, '.git', 'index');
        const index = readFileSync(file);
        const offset = index.indexOf(`${staged}\0`);
        expect(offset).toBeGreaterThan(0);
        index.write(path, offset);
        const algorithm = blob.length === 40 ? 'sha1' : 'sha256';
        const data = index.subarray(0, -blob.length / 2);
        writeFileSync(file, Buffer.concat([data, createHash(algorithm).update(data).digest()]));
      }
      writeFileSync(join(repo, 'visible'), 'visible edit\n');
      project.show(['s']);
      await project.post({ type: 'changes:subscribe', sessionIds: ['s'] });
      await project.post({ type: 'requestProject', path: repo, sessionId: 's' });
      const changes = () =>
        messages.flatMap((m) =>
          m.type === 'repoDelta'
            ? Object.values(m.repos).flatMap((r) => ('changes' in r && r.lines ? r.changes : []))
            : [],
        );
      await vi.waitFor(
        () =>
          expect(changes()).toContainEqual(expect.objectContaining({ path: 'visible', added: 1 })),
        { timeout: 5000 },
      );
      expect(changes().some((c) => c.added === 7)).toBe(false);
      for (const message of messages) {
        if (message.type !== 'repoDelta') continue;
        for (const snapshot of Object.values(message.repos)) {
          if ('changes' in snapshot)
            expect(snapshot.changes.map((c) => c.path)).not.toContain(path);
        }
      }
    } finally {
      project.close();
    }
  },
);

it('omits a tree entry named .. from a remote commit diff', async () => {
  const { root, project, messages } = setup();
  try {
    const { git } = await fixture(root);
    const blob = await git('rev-parse', 'HEAD:visible');
    const tree = (input: string) =>
      execFileSync('git', ['mktree'], { cwd: root, input, encoding: 'utf8' }).trim();
    const child = tree(`100644 blob ${blob}\taway.txt\n`);
    const parent = tree(`040000 tree ${child}\t..\n100644 blob ${blob}\tallowed.txt\n`);
    const sha = await git('commit-tree', parent, '-m', 'tree');
    await project.post({ type: 'git:commitDiff', sessionId: 's', requestId: 1, sha });
    expect(messages.at(-1)).toMatchObject({
      type: 'git:commitDiffResult',
      files: [{ path: 'allowed.txt', work: 'public' }],
    });
  } finally {
    project.close();
  }
});

it('filters both sides and duplicate blobs in remote history, and searches metadata only', async () => {
  const { root, project, messages } = setup(false, (file) => !file.endsWith('private'));
  try {
    const { base, sha } = await fixture(root);
    await project.post({ type: 'git:commitDiff', sessionId: 's', requestId: 1, sha });
    await project.post({
      type: 'git:rangeDiff',
      sessionId: 's',
      requestId: 2,
      base: { kind: 'commit', sha: base },
      head: { kind: 'commit', sha },
    });
    await project.post({ type: 'git:history', sessionId: 's', query: 'hidden-marker' });
    for (const type of ['git:commitDiffResult', 'git:rangeDiffResult'])
      expect(messages.find((m) => m.type === type)).toMatchObject({
        files: [{ path: 'visible', work: 'public' }],
      });
    expect(messages.at(-1)).toMatchObject({ type: 'git:historyResult', commits: [] });
  } finally {
    project.close();
  }
});
it('refuses a remote session linked to foreign git data', async () => {
  const { root, other, project, messages } = setup();
  try {
    await fixture(other);
    writeFileSync(join(root, '.git'), `gitdir: ${join(other, '.git')}\n`);
    await project.post({ type: 'git:history', sessionId: 's' });
    expect(messages.at(-1)).toMatchObject({
      type: 'git:historyResult',
      state: 'error',
      commits: [],
    });
  } finally {
    project.close();
  }
});
it.each(['subfolder', 'alias', 'worktree'])(
  'keeps local Git available through %s',
  async (kind) => {
    const { root, other, s, project, messages, mergeRepoGit } = setup(true);
    try {
      const { git } = await fixture(root);
      s.home = kind === 'subfolder' ? join(root, 'sub') : join(other, 'other');
      if (kind === 'subfolder') mkdirSync(s.home);
      else if (kind === 'alias') symlinkSync(root, s.home, 'junction');
      else await git('worktree', 'add', '--detach', s.home);
      project.show(['s']);
      await project.post({ type: 'requestProject', path: s.home, sessionId: 's' });
      await project.post({ type: 'git:history', sessionId: 's' });
      expect(messages.find((m) => m.type === 'git:historyResult')).toMatchObject({
        commits: [expect.anything(), expect.anything()],
      });
      await project.post({ type: 'pathExists', path: other });
      expect(messages.at(-1)).toMatchObject({ type: 'pathExistsResult', path: other });
      await vi.waitFor(() => expect(s.repos?.[0]?.root).toBe(kind === 'subfolder' ? root : s.home));
      if (kind === 'worktree') {
        await vi.waitFor(() => expect(mergeRepoGit).toHaveBeenCalled(), { timeout: 4000 });
        mergeRepoGit.mockClear();
        await git('-C', s.home, 'commit', '--allow-empty', '-qm', 'next');
        await vi.waitFor(() => expect(mergeRepoGit).toHaveBeenCalled(), { timeout: 4000 });
      }
      if (kind === 'subfolder')
        expect((await project.calls.gitAction({ root, op: 'stageAll' })).ok).toBe(false);
      if (kind === 'alias')
        expect(await project.calls.gitAction({ op: 'stageAll', root: s.home })).toMatchObject({
          ok: true,
        });
    } finally {
      project.close();
    }
  },
);

it('notices a commit made after the first read and before the Git folder is watched', async () => {
  const { root, other, s, project, mergeRepoGit } = setup(true);
  const { git } = await fixture(root);
  s.home = join(other, 'other');
  await git('worktree', 'add', '-b', 'side', s.home);
  vi.mocked(watchDirWhilePresent).mockImplementation((_dir, opts) => {
    void git('-C', s.home, 'switch', '-qc', 'late').then(() => opts.onReady?.());
    return { close() {} };
  });
  try {
    project.show(['s']);
    await project.post({ type: 'requestProject', path: s.home, sessionId: 's' });
    await vi.waitFor(() => expect(JSON.stringify(mergeRepoGit.mock.lastCall)).toContain('"late"'), {
      timeout: 4000,
    });
  } finally {
    vi.mocked(watchDirWhilePresent).mockRestore();
    project.close();
  }
});

function watching(
  all: ReturnType<typeof createChanges>,
  s: Session,
  roots: string[],
  emit: (m: HostToWebview) => void,
  allow = (_action: string, _file?: string) => true,
) {
  return all.open(
    {
      owner: true,
      sessions: () => [s],
      roots: () => roots,
      allow,
      emit,
      mergeRepoGit: vi.fn(),
    },
    vi.fn(),
  );
}

it('does not read a repository again when only the watch on its Git folder changes hands', async () => {
  const { root, other, s } = setup(true);
  const { git } = await fixture(root);
  const tree = join(other, 'tree');
  await git('worktree', 'add', '--detach', tree);
  s.home = other;
  s.repos = [{ root: tree, name: 'tree', folder: other, tag: 'nested' }];
  const emit = vi.fn();
  const changes = watching(createChanges(), s, [root, other], emit);
  const reads = () => emit.mock.calls.filter(([m]) => m.type === 'repoDelta' && !m.full).length;
  const quiet = () => new Promise((done) => setTimeout(done, 1500));
  try {
    changes.setLive([root, other]);
    changes.show([s.id]);
    await vi.waitFor(() => expect(reads()).toBeGreaterThan(0), { timeout: 4000 });
    await quiet();
    const before = reads();
    vi.mocked(watchDirWhilePresent).mockClear();
    changes.setLive([other]);
    expect(watchDirWhilePresent).toHaveBeenCalledOnce();
    await quiet();
    expect(reads()).toBe(before);

    // Still watched: what happens from here on is seen.
    await git('-C', tree, 'commit', '--allow-empty', '-qm', 'next');
    await vi.waitFor(() => expect(reads()).toBeGreaterThan(before), { timeout: 4000 });
  } finally {
    changes.close();
  }
});

it('reads a repository again when its Git folder may be seen again', async () => {
  const { root, other, s } = setup(true);
  const { git } = await fixture(root);
  const tree = join(other, 'tree');
  await git('worktree', 'add', '--detach', tree);
  s.home = other;
  s.repos = [{ root: tree, name: 'tree', folder: other, tag: 'nested' }];
  const emit = vi.fn();
  let open = true;
  const allow = (_: string, file?: string) => open || !file || folderKey(file) === folderKey(tree);
  const changes = watching(createChanges(), s, [root, other], emit, allow);
  const reads = () => emit.mock.calls.filter(([m]) => m.type === 'repoDelta' && !m.full).length;
  const quiet = () => new Promise((done) => setTimeout(done, 1500));
  try {
    // The watch on the Git folder takes over from one that covered it, so nothing was missed yet.
    changes.setLive([root, other]);
    changes.show([s.id]);
    await vi.waitFor(() => expect(reads()).toBeGreaterThan(0), { timeout: 4000 });
    changes.setLive([other]);
    await quiet();
    open = false;
    changes.sync();
    const before = reads();
    await git('-C', tree, 'commit', '--allow-empty', '-qm', 'unseen');
    await quiet();
    expect(reads()).toBe(before);
    open = true;
    changes.sync();
    await vi.waitFor(() => expect(reads()).toBeGreaterThan(before), { timeout: 4000 });
  } finally {
    changes.close();
  }
}, 15_000);

it('reads a folder again for the first watch that is ready, and not for those that come later', async () => {
  const { root, s } = setup(true);
  await fixture(root);
  s.repos = [{ root, name: '.', folder: root, tag: 'home' }];
  const emit = vi.fn();
  const all = createChanges();
  const [first, second] = [watching(all, s, [root], emit), watching(all, s, [root], vi.fn())];
  const key = folderKey(root);
  const reads = () => emit.mock.calls.filter(([m]) => m.type === 'repoDelta' && !m.full).length;
  const newReads = async (run: () => void) => {
    const before = reads();
    run();
    await new Promise((done) => setTimeout(done, 1500));
    return reads() - before;
  };
  try {
    for (const client of [first, second]) client.setLive([key]);
    expect(await newReads(() => first.show([s.id]))).toBeGreaterThan(0);
    // Neither has seen everything yet, so the other one is no excuse.
    expect(await newReads(() => second.ready(key, [root]))).toBe(1);
    expect(await newReads(() => first.ready(key, [root]))).toBe(0);
    // A watch that has ended saw nothing since.
    second.setLive([]);
    expect(await newReads(() => first.ready(key, [root]))).toBe(1);
  } finally {
    first.close();
    second.close();
  }
}, 15_000);

it('resolves hoisted local type definitions outside the open subfolder', async () => {
  const { project, s, root, messages } = setup(true);
  try {
    s.home = join(root, 'app');
    mkdirSync(s.home);
    const fromFile = join(s.home, 'index.ts');
    writeFileSync(fromFile, 'import "sample"');
    const pkg = join(root, 'node_modules', 'sample');
    mkdirSync(pkg, { recursive: true });
    writeFileSync(join(pkg, 'package.json'), JSON.stringify({ types: 'index.d.ts' }));
    const entry = join(pkg, 'index.d.ts');
    writeFileSync(entry, 'export declare const value:number');
    await project.post({
      type: 'resolveModule',
      sessionId: 's',
      fromFile,
      specifier: 'sample',
      requestId: 8,
    });
    expect(messages.at(-1)).toMatchObject({ type: 'resolveModuleResult', ok: true, entry });
  } finally {
    project.close();
  }
});
it('omits both sides of a rename from a restricted path', async () => {
  const { project, root, messages } = setup(false, (file) => !file.endsWith('private'));
  try {
    const { git, sha: base } = await fixture(root);
    await git('mv', 'private', 'renamed');
    await git('commit', '-qm', 'rename');
    const sha = await git('rev-parse', 'HEAD');
    await project.post({ type: 'git:commitDiff', sessionId: 's', requestId: 1, sha });
    await project.post({
      type: 'git:rangeDiff',
      sessionId: 's',
      requestId: 2,
      base: { kind: 'commit', sha: base },
      head: { kind: 'commit', sha },
    });
    for (const type of ['git:commitDiffResult', 'git:rangeDiffResult'])
      expect(messages.find((m) => m.type === type)).toMatchObject({ files: [] });
  } finally {
    project.close();
  }
});

it('checks path-token candidates without resolving every entry in a warm file index', async () => {
  let checked = 0;
  const { project, root, messages } = setup(false, (file) => {
    if (file.endsWith('.ts')) checked++;
    return !file.endsWith('denied.ts');
  });
  try {
    for (let i = 0; i < 200; i++) writeFileSync(join(root, `file-${i}.ts`), '');
    writeFileSync(join(root, 'denied.ts'), '');
    await project.post({ type: 'searchFiles', sessionId: 's', root, query: '' });
    const result = messages.at(-1);
    expect(result?.type === 'searchResults' && result.results.length).toBe(200);
    checked = 0;
    await project.post({
      type: 'resolvePathToken',
      sessionId: 's',
      requestId: 1,
      tokens: [{ alts: ['file-12.ts'] }],
    });
    expect(messages.at(-1)).toMatchObject({
      type: 'resolvePathTokenResult',
      results: [{ candidates: [{ absPath: join(root, 'file-12.ts') }] }],
    });
    expect(checked).toBeLessThan(20);
    await project.post({
      type: 'resolvePathToken',
      sessionId: 's',
      requestId: 2,
      tokens: [{ alts: ['denied.ts'] }],
    });
    expect(JSON.stringify(messages.at(-1))).not.toContain('denied.ts');
  } finally {
    project.close();
  }
});

it('records why a printed link address was refused', async () => {
  const { project, linkLog } = setup(true);
  try {
    await project.post({
      type: 'resolvePathToken',
      sessionId: 's',
      requestId: 1,
      tokens: [{ alts: ['file:////localhost/c$/x'], target: 'uri' }],
    });
    expect(linkLog.debug).toHaveBeenCalledWith('links', 'uri-refused', { reason: 'undecodable' });
  } finally {
    project.close();
  }
});

it('answers unknown-session review requests and non-repository refs', async () => {
  const { project, messages } = setup(true);
  try {
    await project.post({
      type: 'git:commitDiff',
      sessionId: 'missing',
      sha: 'abcdef0',
      requestId: 1,
    });
    await project.post({ type: 'validateCommits', sessionId: 'missing', tokens: ['abcdef0'] });
    await project.post({ type: 'git:refs', sessionId: 's' });
    expect(messages).toMatchObject([
      { type: 'git:commitDiffResult', error: 'session not found' },
      { type: 'validateCommitsResult', results: [] },
      { type: 'git:refsResult', error: 'failed' },
    ]);
  } finally {
    project.close();
  }
});
it('watches attached folders and catches up on returning to a session', async () => {
  const { project, s, other, messages } = setup(true);
  try {
    s.roots = [other];
    project.show(['s']);
    writeFileSync(join(other, 'change'), 'content');
    await vi.waitFor(
      () =>
        expect(messages.some((m) => m.type === 'fsChanged' && m.folders.includes(other))).toBe(
          true,
        ),
      { timeout: 2500 },
    );
    project.show([]);
    messages.length = 0;
    project.show(['s']);
    expect(messages.some((m) => m.type === 'fsChanged' && m.folders.includes(other))).toBe(true);
  } finally {
    project.close();
  }
});
it('shows no notes for an artifact that can’t be read, and names the file', async () => {
  const { project, root, messages } = setup(true);
  try {
    mkdirSync(join(root, '.conduit', 'review-notes.json'), { recursive: true });
    await project.post({ type: 'review:loadNotes', root });
    expect(messages).toMatchObject([
      { type: 'review:notes', notes: [] },
      { type: 'error', message: expect.stringContaining('review-notes.json') },
    ]);
  } finally {
    project.close();
  }
});
it.skipIf(process.platform === 'win32')(
  'never waits for a pipe in place of the notes',
  async () => {
    const { project, root, messages } = setup(true);
    try {
      mkdirSync(join(root, '.conduit'));
      silentPipe(join(root, '.conduit', 'review-notes.json'));
      await withoutWaiting(() => project.post({ type: 'review:loadNotes', root }));
      expect(messages).toMatchObject([
        { type: 'review:notes', notes: [] },
        { type: 'error', message: expect.stringContaining('review-notes.json') },
      ]);
    } finally {
      project.close();
    }
  },
);
it('changes no notes in a file that is too large to read', async () => {
  const { project, root, messages } = setup(true);
  const note = {
    id: 'n',
    path: 'a.ts',
    side: 'new' as const,
    line: 1,
    anchor: 'a',
    snippet: '',
    body: 'text',
    createdAt: '2026-01-01T00:00:00Z',
  };
  try {
    const file = join(root, '.conduit', 'review-notes.json');
    mkdirSync(join(root, '.conduit'));
    const large = 'x'.repeat(MAX_DOCUMENT_BYTES + 1);
    writeFileSync(file, large);
    await project.post({ type: 'review:setNotes', root, patch: { op: 'add', note } });
    expect(messages).toEqual([{ type: 'error', message: expect.stringMatching(/too large/) }]);
    expect(readFileSync(file, 'utf8') === large).toBe(true);
  } finally {
    project.close();
  }
});
it('rechecks write permission on the hunk path just before applying', async () => {
  let checked = 0;
  const { root, project } = setup(true, (file) => !file.endsWith('visible') || ++checked === 1);
  try {
    const { git } = await fixture(root);
    writeFileSync(join(root, 'visible'), 'new text\n');
    expect(
      (
        await project.calls.gitAction({
          op: 'stageHunk',
          root,
          path: 'visible',
          range: { new: [1, 1], old: [1, 1] },
        })
      ).ok,
    ).toBe(false);
    expect(checked).toBeGreaterThan(1);
    expect(await git('diff', '--cached', '--name-only')).toBe('');
  } finally {
    project.close();
  }
});
it('allows local staging of a symlink but refuses writes through its parent', async () => {
  const { root, other, project } = setup(true);
  try {
    const { git } = await fixture(root);
    symlinkSync(other, join(root, 'alias'), 'junction');
    expect((await project.calls.gitAction({ op: 'stageFile', root, path: 'alias' })).ok).toBe(true);
    expect(await git('diff', '--cached', '--name-only')).toBe('alias');
    expect((await project.calls.gitAction({ op: 'stageFile', root, path: 'alias/child' })).ok).toBe(
      false,
    );
  } finally {
    project.close();
  }
});
it('limits concurrent history work to this connection', async () => {
  const a = setup(true),
    b = setup(true);
  try {
    await fixture(a.root);
    await fixture(b.root);
    const request = { type: 'git:history', sessionId: 's', query: 'initial' };
    await Promise.all([
      ...Array.from({ length: 12 }, (_, requestId) => a.project.post({ ...request, requestId })),
      b.project.post(request),
    ]);
    expect(a.messages.filter((m) => m.type === 'git:historyResult')).toHaveLength(12);
    expect(a.messages.some((m) => m.type === 'git:historyResult' && m.state === 'error')).toBe(
      true,
    );
    expect(b.messages.at(-1)).toMatchObject({
      type: 'git:historyResult',
      commits: [expect.anything()],
    });
  } finally {
    a.project.close();
    b.project.close();
  }
});

it('checks the file as well as git.write and rechecks before a checkout', async () => {
  let writes = true;
  const { project, root, messages } = setup(
    false,
    (file, action) => action !== 'git.write' || (writes && !file.endsWith('visible')),
  );
  const info = await import('@conduit/workspace/git-info');
  try {
    const { git } = await fixture(root);
    await git('branch', 'other');
    writeFileSync(join(root, 'visible'), 'changed');
    expect((await project.calls.gitAction({ op: 'stageFile', path: 'visible', root })).ok).toBe(
      false,
    );
    await git('restore', '--', 'visible');
    const change = () =>
      project.post({
        type: 'git:switch',
        sessionId: 's',
        target: { kind: 'branch', ref: 'other' },
      });
    writes = false;
    await change();
    expect(await git('branch', '--show-current')).toBe('trunk');
    writes = true;
    const check = vi.spyOn(info, 'isDirty').mockImplementationOnce(async () => {
      writes = false;
      return false;
    });
    await change();
    expect(check).toHaveBeenCalledOnce();
    expect(await git('branch', '--show-current')).toBe('trunk');
    writes = true;
    await change();
    expect(messages.at(-1)).toMatchObject({ type: 'git:switchResult', ok: true });
    expect(await git('branch', '--show-current')).toBe('other');
  } finally {
    vi.restoreAllMocks();
    project.close();
  }
});
it('does not send history after the session loses read access', async () => {
  let allowed = true;
  const { project, root, messages } = setup(false, () => allowed);
  const history = await import('@conduit/workspace/git-history');
  try {
    await fixture(root);
    const original = history.getHistory;
    const read = vi.spyOn(history, 'getHistory').mockImplementationOnce(async (...args) => {
      const result = await original(...args);
      allowed = false;
      return result;
    });
    await project.post({ type: 'git:history', sessionId: 's' });
    expect(read).toHaveBeenCalledOnce();
    expect(messages).toEqual([]);
  } finally {
    vi.restoreAllMocks();
    project.close();
  }
});
it('checks the discovered repo and the resolved path, including links outside the session', async () => {
  const { root, s, other, project, messages } = setup();
  try {
    await fixture(root);
    s.home = join(root, 'child');
    mkdirSync(s.home);
    writeFileSync(join(other, 'secret'), 'private');
    symlinkSync(other, join(s.home, 'link'), 'junction');
    await project.post({ type: 'git:history', sessionId: 's' });
    expect(messages.at(-1)).toMatchObject({
      type: 'git:historyResult',
      state: 'error',
      commits: [],
    });
    messages.length = 0;
    for (const path of [other, join(s.home, 'link', 'secret')])
      await project.post({ type: 'pathExists', path });
    expect(messages).toEqual([]);
  } finally {
    project.close();
  }
});
it('keeps notes inside the repository and records review marks for allowed roots', async () => {
  const { root, other, project, messages } = setup(true);
  try {
    symlinkSync(other, join(root, '.conduit'), 'junction');
    await project.post({ type: 'review:loadNotes', root });
    expect(messages).toEqual([]);
    const mark = { source: 'working', path: 'file.ts', contentHash: 'a', at: '2026-12-01' };
    await project.post({ type: 'review:setMark', root, mark, on: true });
    expect(project.marks()).toMatchObject([{ root, marks: [mark] }]);
  } finally {
    project.close();
  }
});
it.each(['local', 'remote'] as const)(
  'saves notes and marks above the %s owner’s session folder',
  async (location) => {
    const { root, project, messages, s } = setup(
      location === 'local',
      (file, action) => action !== 'files.write' || file.startsWith(s.home),
      location === 'remote' ? () => true : undefined,
    );
    const mark = { source: 'working', path: 'visible', contentHash: 'a', at: '2026-12-01' };
    const note = {
      id: 'parent-note',
      path: 'visible',
      side: 'new' as const,
      line: 1,
      anchor: 'a',
      snippet: '',
      body: 'Check this line',
      createdAt: '2026-12-01T00:00:00Z',
    };
    try {
      await fixture(root);
      s.home = join(root, 'child');
      mkdirSync(s.home);
      s.repos = [{ root, folder: s.home, name: 'repo', tag: 'home' }];

      await project.post({ type: 'review:loadNotes', root });
      expect(messages.at(-1)).toMatchObject({ type: 'review:notes', notes: [] });
      await project.post({ type: 'review:setNotes', root, patch: { op: 'add', note } });
      expect(messages.at(-1)).toMatchObject({ type: 'review:notes', notes: [note] });
      expect(readFileSync(join(root, '.conduit', 'review-notes.json'), 'utf8')).toContain(
        note.body,
      );

      await project.post({ type: 'review:setMark', root, mark, on: true });
      expect(project.marks()).toMatchObject([{ root, marks: [mark] }]);
    } finally {
      project.close();
    }
  },
);
it('answers both refused review writes and leaves the artifacts unchanged', async () => {
  const { root, project, messages, s } = setup();
  try {
    s.home = join(root, 'child');
    mkdirSync(s.home);
    s.repos = [{ root, folder: s.home, name: 'repo', tag: 'home' }];

    await project.post({ type: 'review:setNotes', root, patch: { op: 'delete', id: 'note' } });
    await project.post({
      type: 'review:setMark',
      root,
      mark: { source: 'working', path: 'visible', contentHash: 'a', at: '2026-12-01' },
      on: true,
    });
    expect(messages).toEqual([
      { type: 'error', message: 'Could not save notes.' },
      { type: 'error', message: 'Could not save review marks.' },
    ]);
    expect(existsSync(join(root, '.conduit', 'review-notes.json'))).toBe(false);
    expect(existsSync(join(root, 'review-marks.json'))).toBe(false);
  } finally {
    project.close();
  }
});

it('checks the enclosing repository when an owner write arrives ahead of the window scan', async () => {
  const hold = holdFirstScan();
  const { root, project, messages, s, pinRepo } = setup(
    true,
    (file, action) => action !== 'files.write' || file.startsWith(s.home),
    undefined,
    hold.pause,
  );
  const note = {
    id: 'pending-note',
    path: 'child/visible',
    side: 'new' as const,
    line: 1,
    anchor: 'a',
    snippet: '',
    body: 'Written during the restart',
    createdAt: '2026-12-01T00:00:00Z',
  };
  try {
    await fixture(root);
    s.home = join(root, 'child');
    mkdirSync(s.home);
    expect(s.repos).toBeUndefined();
    const notes = project.post({
      type: 'review:setNotes',
      root,
      requestId: 120,
      patch: { op: 'add', note },
    });
    const mark = project.post({
      type: 'review:setMark',
      root,
      requestId: 121,
      mark: { source: 'working', path: note.path, contentHash: 'a', at: note.createdAt },
      on: true,
    });
    const pin = project.post({ type: 'repo:pin', sessionId: s.id, repoRoot: root });
    await hold.started;
    expect(messages).toEqual([]);
    expect(pinRepo).not.toHaveBeenCalled();
    hold.release();
    await Promise.all([notes, mark, pin]);
    expect(messages).toContainEqual({
      type: 'review:writeResult',
      requestId: 120,
      status: 'saved',
    });
    expect(messages).toContainEqual({
      type: 'review:writeResult',
      requestId: 121,
      status: 'saved',
    });
    expect(pinRepo).toHaveBeenCalledExactlyOnceWith(s.id, root);
    expect(readFileSync(join(root, '.conduit', 'review-notes.json'), 'utf8')).toContain(note.body);
  } finally {
    hold.release();
    project.close();
  }
});

it('checks guest write permissions when the scan settles', async () => {
  const hold = holdFirstScan();
  let canWrite = true;
  const { root, project, messages } = setup(
    false,
    (_, action) => action !== 'files.write' || canWrite,
    undefined,
    hold.pause,
  );
  try {
    await fixture(root);
    const write = project.post({
      type: 'review:setMark',
      root,
      requestId: 122,
      mark: { source: 'working', path: 'visible', contentHash: 'a', at: '2026-12-01' },
      on: true,
    });
    await hold.started;
    expect(messages).toEqual([]);
    canWrite = false;
    hold.release();
    await write;
    expect(messages).toContainEqual({
      type: 'review:writeResult',
      requestId: 122,
      status: 'refused',
      message: 'Could not save review marks.',
    });
    expect(existsSync(join(root, 'review-marks.json'))).toBe(false);
  } finally {
    hold.release();
    project.close();
  }
});

it('settles a review write once if the first repo scan fails', async () => {
  const pause = vi.fn<Pause>().mockRejectedValueOnce(new Error('The scan failed'));
  const { root, project, messages } = setup(true, undefined, undefined, pause);
  const write = {
    type: 'review:setMark',
    root,
    requestId: 123,
    mark: { source: 'working', path: 'visible', contentHash: 'a', at: '2026-12-01' },
    on: true,
  };
  try {
    await fixture(root);
    await project.post(write);
    await project.post(write);
    const results = messages.filter((message) => message.type === 'review:writeResult');
    expect(results).toHaveLength(2);
    expect(results[0]).toMatchObject({ requestId: 123, status: 'failed' });
    expect(results[1]).toEqual(results[0]);
    expect(existsSync(join(root, 'review-marks.json'))).toBe(false);
  } finally {
    project.close();
  }
});

it('still handles pins and branch switches when the first scan exceeds the wait', async () => {
  const hold = holdFirstScan();
  const allow = vi.fn((_file: string, _action: string) => true);
  const { root, project, messages, s, pinRepo } = setup(true, allow, undefined, hold.pause);
  try {
    await fixture(root);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const pin = project.post({ type: 'repo:pin', sessionId: s.id, repoRoot: root });
    const branch = project.post({
      type: 'git:switch',
      sessionId: s.id,
      repoRoot: root,
      target: { kind: 'branch', ref: 'trunk' },
    });
    await vi.advanceTimersByTimeAsync(150);
    await hold.started;
    expect(messages).toEqual([]);
    expect(allow).not.toHaveBeenCalledWith(root, 'session.edit');
    await vi.advanceTimersByTimeAsync(4_000);
    await Promise.all([pin, branch]);
    expect(allow).toHaveBeenCalledWith(root, 'session.edit');
    expect(pinRepo).not.toHaveBeenCalled();
    expect(messages).toContainEqual({
      type: 'git:switchResult',
      sessionId: s.id,
      repoRoot: root,
      ok: false,
      reason: 'failed',
      message: 'unknown repo',
    });
    expect(s.repos).toBeUndefined();
  } finally {
    project.close();
    hold.release();
    vi.useRealTimers();
  }
});

it.each([
  { firstScan: 'slow', fails: false },
  { firstScan: 'failed', fails: true },
])('loads review notes after a $firstScan first scan', async ({ fails }) => {
  const hold = holdFirstScan();
  const pause = vi.fn(hold.pause);
  if (fails) pause.mockRejectedValueOnce(new Error('The scan failed'));
  const { root, project, messages, s } = setup(true, undefined, undefined, pause);
  try {
    await fixture(root);
    const note = {
      id: 'existing',
      path: 'visible',
      side: 'new',
      line: 1,
      anchor: 'a',
      snippet: '',
      body: 'Previous review',
      createdAt: '2026-12-01T00:00:00Z',
    };
    mkdirSync(join(root, '.conduit'));
    writeFileSync(
      join(root, '.conduit', 'review-notes.json'),
      JSON.stringify({ version: 1, notes: [note] }),
    );
    s.home = join(root, 'child');
    mkdirSync(s.home);
    const delivered = {
      type: 'review:notes',
      root,
      notes: [note],
      writeResults: true,
    };
    if (fails) {
      await project.post({ type: 'review:loadNotes', root });
      expect(messages).toEqual([{ type: 'error', message: 'Could not scan repositories.' }]);
      project.show([s.id]);
      hold.release();
    } else {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const load = project.post({ type: 'review:loadNotes', root });
      await vi.advanceTimersByTimeAsync(4_500);
      await hold.started;
      expect(messages).toEqual([]);
      vi.useRealTimers();
      hold.release();
      await load;
    }
    await vi.waitFor(() => expect(messages).toContainEqual(delivered));
  } finally {
    project.close();
    hold.release();
    vi.useRealTimers();
  }
});
it('excludes denied index sources and checks access again before sending a chunk', async () => {
  let blocked = false;
  const { project, root, messages } = setup(
    false,
    (file) => !file.endsWith('denied.ts') && !(blocked && file.endsWith('later.ts')),
  );
  const fs = await import('@conduit/workspace/file-service');
  try {
    writeFileSync(join(root, 'allowed.ts'), 'ok');
    writeFileSync(join(root, 'denied.ts'), 'denied');
    await project.post({ type: 'indexProject', root });
    expect(messages.find((m) => m.type === 'projectFiles')).toMatchObject({
      total: 1,
      files: [{ content: 'ok' }],
    });
    const file = join(root, 'later.ts');
    writeFileSync(file, 'sensitive');
    const original = fs.readFile;
    vi.spyOn(fs, 'readFile').mockImplementation(async (...args) => {
      const result = await original(...args);
      if (args[0] === file) blocked = true;
      return result;
    });
    await project.post({ type: 'indexProject', root, incremental: true });
    expect(blocked).toBe(true);
    expect(JSON.stringify(messages)).not.toContain('sensitive');
  } finally {
    vi.restoreAllMocks();
    project.close();
  }
});
it('forgets the repositories of a client that has left', async () => {
  const module = await import('@conduit/workspace/workbench/repo-tracker');
  const create = module.createRepoTracker;
  const trackers: ReturnType<typeof create>[] = [];
  vi.spyOn(module, 'createRepoTracker').mockImplementation((deps) => {
    const tracker = create(deps);
    trackers.push(tracker);
    return tracker;
  });
  const { root, s, project } = setup();
  const known = () => trackers.flatMap((tracker) => tracker.reposUnder(folderKey(root)));
  try {
    await fixture(root);
    project.show(['s']);
    await project.post({ type: 'requestProject', path: root, sessionId: 's' });
    await vi.waitFor(() => expect(s.repos).toHaveLength(1), { timeout: 4000 });
    expect(known()).toHaveLength(1);
    project.close();
    expect(known()).toEqual([]);
  } finally {
    project.close();
    vi.restoreAllMocks();
  }
});
it('answers a local diff outside Git and for deleted nested paths', async () => {
  const { project, root, other, messages } = setup(true);
  try {
    const plain = join(other, 'plain');
    writeFileSync(plain, 'text');
    await project.post({ type: 'readDiff', path: plain });
    expect(messages.at(-1)).toMatchObject({ type: 'fileDiff', doc: { work: 'text' } });
    const { git } = await fixture(root);
    const dir = join(root, 'nested');
    mkdirSync(dir);
    const file = join(dir, 'original');
    writeFileSync(file, 'previous');
    await git('add', 'nested');
    await git('commit', '-qm', 'nested');
    rmSync(dir, { recursive: true });
    await project.post({ type: 'readDiff', path: file });
    expect(messages.at(-1)).toMatchObject({ type: 'fileDiff', doc: { head: 'previous' } });
    await project.post({
      type: 'git:blame',
      sessionId: 's',
      path: join(root, 'visible'),
      asked: 5,
    });
    expect(messages.at(-1)).toMatchObject({
      type: 'git:blameResult',
      lines: [expect.anything()],
      asked: 5,
    });
  } finally {
    project.close();
  }
});

it.skipIf(process.platform === 'win32')(
  'blames a file opened through a link to its repository',
  async () => {
    const { project, root, other, messages, s } = setup(true);
    try {
      await fixture(root);
      s.home = join(other, 'link');
      symlinkSync(root, s.home);
      await project.post({ type: 'git:blame', sessionId: 's', path: join(s.home, 'visible') });
      expect(messages.at(-1)).toMatchObject({
        type: 'git:blameResult',
        lines: [expect.anything()],
      });
    } finally {
      project.close();
    }
  },
);

it.each([true, false])(
  'answers a diff over the asked size without its text (local: %s)',
  async (local) => {
    const { project, root, messages } = setup(local);
    try {
      const { git } = await fixture(root);
      const read = async (path: string, more = {}) => {
        await project.post({ type: 'readDiff', path: join(root, path), maxBytes: 100, ...more });
        return messages.at(-1);
      };
      writeFileSync(join(root, 'was-large'), 'x'.repeat(101));
      writeFileSync(join(root, 'is-large'), 'small');
      await git('add', '.');
      await git('commit', '-qm', 'sizes');
      writeFileSync(join(root, 'was-large'), 'small');
      writeFileSync(join(root, 'is-large'), 'y'.repeat(102));
      writeFileSync(join(root, 'fits'), 'z'.repeat(100));
      const large = { type: 'fileDiff', maxBytes: 100, doc: { head: '', work: '' } };
      expect(await read('was-large')).toMatchObject({
        ...large,
        doc: { oversize: { bytes: 101 } },
      });
      expect(await read('is-large')).toMatchObject({ ...large, doc: { oversize: { bytes: 102 } } });
      expect(await read('fits')).toMatchObject({ maxBytes: 100, doc: { work: 'z'.repeat(100) } });
      await git('add', 'is-large');
      writeFileSync(join(root, 'is-large'), 'small again');
      expect(await read('is-large', { base: 'index', side: 'worktree' })).toMatchObject({
        doc: { oversize: { bytes: 102 } },
      });
      await project.post({ type: 'readDiff', path: join(root, 'is-large') });
      expect(messages.at(-1)).toMatchObject({ doc: { work: 'small again' } });
      expect(messages.at(-1)).not.toHaveProperty('maxBytes');
    } finally {
      project.close();
    }
  },
);

it('refuses filtered remote writes and leaves the index and worktree intact', async () => {
  const { root, project, messages } = setup();
  try {
    const { git } = await fixture(root);
    await git('branch', 'other');
    writeFileSync(join(root, '.gitattributes'), 'visible filter=example\n');
    await git('config', 'filter.example.required', 'true');
    await project.post({
      type: 'git:switch',
      sessionId: 's',
      target: { kind: 'branch', ref: 'other' },
    });
    expect(messages.at(-1)).toMatchObject({ ok: false, message: expect.stringMatching(/filter/i) });
    writeFileSync(join(root, 'visible'), 'local');
    for (const op of ['stageFile', 'discardTracked'] as const)
      expect(await project.calls.gitAction({ root, op, path: 'visible' })).toMatchObject({
        ok: false,
        error: expect.stringMatching(/filter/i),
      });
    expect(await git('show', ':visible')).toBe('public');
    expect(readFileSync(join(root, 'visible'), 'utf8')).toBe('local');
  } finally {
    project.close();
  }
});
it('limits bulk writes to visible changes and refuses stash edits to denied paths', async () => {
  const { root, project, messages } = setup();
  try {
    const { git } = await fixture(root);
    writeFileSync(join(root, '.env'), 'local');
    await git('add', '.env');
    await git('stash', 'push');
    expect((await project.calls.gitAction({ op: 'stashPop', root })).ok).toBe(false);
    await git('stash', 'pop');
    writeFileSync(join(root, '.env'), 'changed');
    writeFileSync(join(root, 'visible'), 'changed');
    expect((await project.calls.gitAction({ op: 'stashPush', root })).ok).toBe(false);
    expect((await project.calls.gitAction({ op: 'stageAll', root })).ok).toBe(true);
    expect(await git('show', ':.env')).toBe('local');
    expect(await git('show', ':visible')).toBe('changed');
    expect(messages.at(-1)).toMatchObject({ message: expect.stringContaining('1') });
    expect((await project.calls.gitAction({ op: 'unstageAll', root })).ok).toBe(true);
    expect(await git('diff', '--cached', '--name-only')).toBe('.env');
  } finally {
    project.close();
  }
});
it('checks index names only for matching diff blobs and hides equivalent HEAD content', async () => {
  let unrelated = 0;
  const { root, project, messages } = setup(false, (file) => {
    if (file.endsWith('duplicate')) unrelated++;
    return !file.endsWith('private');
  });
  try {
    const { git } = await fixture(root);
    writeFileSync(join(root, 'visible'), 'updated');
    await git('commit', '-qam', 'one file');
    await project.post({
      type: 'git:commitDiff',
      sha: await git('rev-parse', 'HEAD'),
      requestId: 1,
      sessionId: 's',
    });
    expect(messages.at(-1)).toMatchObject({ files: [{ path: 'visible' }] });
    expect(unrelated).toBe(0);
    await project.post({ type: 'git:headBlob', path: join(root, 'duplicate'), requestId: 2 });
    expect(JSON.stringify(messages)).not.toContain('hidden-marker');
  } finally {
    project.close();
  }
});

it('guards the file index, blame, commit diff, refs and head reads', async () => {
  const { root, project } = setup();
  try {
    const { sha } = await fixture(root);
    const marker = guardFixture(root);
    for (const message of [
      { type: 'indexProject', root, seeds: [join(root, 'visible')] },
      { type: 'git:blame', sessionId: 's', path: join(root, 'visible') },
      { type: 'git:commitDiff', sessionId: 's', sha, requestId: 4 },
      { type: 'git:refs', sessionId: 's' },
      { type: 'git:headBlob', requestId: 3, path: join(root, 'visible') },
    ]) {
      const pending = project.post(message);
      expect(pending, message.type).not.toBeNull();
      await pending;
      expect(existsSync(marker), message.type).toBe(false);
    }
  } finally {
    project.close();
  }
});

it('keeps remote reads and writes pinned, skips submodules and filters tracker status', async () => {
  const { root, project, messages } = setup();
  try {
    const { git, sha } = await fixture(root);
    await git('branch', 'other');
    await git('config', 'merge.example.driver', 'true');
    await git('config', 'filter.example.required', 'true');
    writeFileSync(join(root, '.env'), 'hidden');
    writeFileSync(join(root, 'visible'), 'local');
    const marker = guardFixture(root);
    vi.mocked(execFile).mockClear();
    await project.post({ type: 'git:history', sessionId: 's' });
    await project.post({
      type: 'git:rangeDiff',
      sessionId: 's',
      base: { kind: 'commit', sha },
      head: { kind: 'working' },
      requestId: 1,
    });
    await project.post({
      type: 'git:switch',
      sessionId: 's',
      target: { kind: 'branch', ref: 'other' },
    });
    await project.post({ type: 'searchFiles', sessionId: 's', root, query: 'visible' });
    expect((await project.calls.gitAction({ op: 'stageFile', path: 'visible', root })).ok).toBe(
      true,
    );
    project.show(['s']);
    await project.post({ type: 'requestProject', path: root, sessionId: 's' });
    await vi.waitFor(
      () =>
        expect(
          messages.some(
            (m) => m.type === 'repoDelta' && JSON.stringify(m.repos).includes('visible'),
          ),
        ).toBe(true),
      { timeout: 5000 },
    );
    expect(JSON.stringify(messages.filter((m) => m.type === 'repoDelta'))).not.toContain('.env');
    expect(existsSync(marker)).toBe(false);
    const calls = vi
      .mocked(execFile)
      .mock.calls.map(([, args, opts]) => ({ args, env: opts?.env }));
    expect(calls.some((c) => c.args?.includes('ls-files') && c.args.includes('-t'))).toBe(true);
    expect(
      calls.some((c) => c.args?.includes('status') && c.args.includes('--untracked-files=all')),
    ).toBe(true);
    expect(
      calls.some((c) => c.args?.includes('status') && c.args.includes('--untracked-files=no')),
    ).toBe(true);
    for (const cmd of ['log', 'diff', 'status', 'ls-files', 'add']) {
      const matches = calls.filter((c) => c.args?.includes(cmd));
      expect(matches.length, cmd).toBeGreaterThan(0);
      for (const { args, env } of matches) {
        expect(env?.GIT_WORK_TREE, cmd).toBe(root);
        expect(env?.GIT_CONFIG_COUNT).toBe('0');
        expect(args?.slice(0, 4)).toEqual([
          '-c',
          'core.fsmonitor=false',
          '-c',
          'core.hooksPath=/dev/null',
        ]);
        expect(args).toContain('merge.example.driver=');
        if (cmd === 'add')
          expect(args).toEqual(
            expect.arrayContaining([
              'filter.example.required=true',
              'filter.example.process=',
              'filter.example.clean=',
              'filter.example.smudge=',
              'submodule.recurse=false',
            ]),
          );
        else expect(args).toContain('filter.example.required=false');
        if (cmd === 'diff' || cmd === 'status') expect(args).toContain('--ignore-submodules=all');
      }
    }
  } finally {
    project.close();
  }
}, 15000);
it('keeps denied review snippets out of reads and preserves them across edits', async () => {
  const { root, project, messages } = setup();
  try {
    const note = {
      id: 'n',
      side: 'new',
      line: 1,
      path: '.env',
      body: 'b',
      anchor: 'a',
      snippet: 'hidden-marker',
      createdAt: new Date().toISOString(),
    };
    mkdirSync(join(root, '.conduit'));
    const file = join(root, '.conduit', 'review-notes.json');
    writeFileSync(file, JSON.stringify({ version: 1, notes: [note] }));
    await project.post({ type: 'review:loadNotes', root });
    await project.post({ type: 'review:setNotes', root, patch: { op: 'delete', id: 'n' } });
    expect(JSON.stringify(messages)).not.toContain('hidden-marker');
    expect(readFileSync(file, 'utf8')).toContain('hidden-marker');
  } finally {
    project.close();
  }
});
it('applies the deny list to the owner’s remote device even with unrestricted file permissions', async () => {
  const { root, project, messages } = setup(false, () => true);
  try {
    const { git } = await fixture(root);
    const file = join(root, '.env');
    writeFileSync(file, 'local');
    await git('add', '.env');
    await git('commit', '-qm', 'local settings');
    symlinkSync(file, join(root, 'alias'));
    for (const path of [file, join(root, 'alias')]) {
      await project.post({ type: 'readDiff', path });
      await project.post({ type: 'git:headBlob', path, requestId: 1 });
      await project.post({ type: 'git:blame', path, sessionId: 's' });
    }
    expect(messages).toEqual(
      [file, join(root, 'alias')].map((path) => ({
        type: 'fileDiff',
        doc: { path, head: '', work: '', binary: false, error: expect.any(String) },
      })),
    );
    expect((await project.calls.gitAction({ op: 'stageFile', root, path: file })).ok).toBe(false);
  } finally {
    project.close();
  }
});
it('refuses a directory pathspec and keeps Git failure details local', async () => {
  const { root, project } = setup();
  try {
    await fixture(root);
    mkdirSync(join(root, 'sub'));
    writeFileSync(join(root, 'sub', '.env'), 'local');
    for (const name of ['sub', 'missing'])
      expect(await project.calls.gitAction({ op: 'stageFile', root, path: name })).toEqual({
        ok: false,
        error: 'Cannot apply this Git change remotely.',
      });
  } finally {
    project.close();
  }
});

it('refreshes both loose and tracked listings on consecutive top-ups before watcher delivery', async () => {
  const { root, project, messages, s } = setup();
  try {
    const repo = join(root, 'repo');
    mkdirSync(repo);
    await fixture(repo);
    s.repos = [{ root: repo, folder: root, name: 'repo', tag: 'nested' }];
    const seed = join(root, 'seed.ts');
    writeFileSync(seed, 'export {}');
    await project.post({ type: 'indexProject', root, seeds: [seed] });
    for (let seq = 1; seq <= 3; seq++) {
      const paths = [join(root, `loose-${seq}.ts`), join(repo, `nested-${seq}.ts`)];
      for (const file of paths) writeFileSync(file, 'export {}');
      await project.post({ type: 'indexProject', root, incremental: true });
      const chunk = messages[seq];
      expect(chunk).toMatchObject({
        type: 'projectFiles',
        seq,
        total: 2,
        supplemental: true,
        done: true,
      });
      if (chunk.type === 'projectFiles')
        expect(chunk.files.map((f) => f.path).sort()).toEqual(paths.sort());
    }
  } finally {
    project.close();
  }
});

it('answers a remote diff outside Git without reading the worktree', async () => {
  const { root, project, messages } = setup();
  try {
    const path = join(root, 'plain');
    writeFileSync(path, 'local');
    await project.post({ type: 'readDiff', path, base: 'head' });
    expect(messages).toEqual([
      {
        type: 'fileDiff',
        base: 'head',
        doc: { path, head: '', work: '', binary: false, error: expect.any(String) },
      },
    ]);
  } finally {
    project.close();
  }
});

it('yields during 40,000 remote writes and resolves their shared directory a bounded number of times', async () => {
  let turns = 0,
    checked = 0;
  const { root, project } = setup(false, (file) => {
    if (file.includes('item-')) {
      checked++;
      if (checked === 1) setImmediate(() => turns++);
      if (checked === 5000 && !turns) throw Error('blocked');
    }
    return true;
  });
  const run = gitExec.runGit;
  const spy = vi.spyOn(gitExec, 'runGit');
  const resolve = vi.spyOn(places, 'placeOf');
  try {
    await fixture(root);
    const names = Array.from({ length: 40000 }, (_, i) => `item-${i}`);
    let staged = '';
    const result = await run(['rev-parse', 'HEAD'], { cwd: root });
    spy.mockImplementation(async (args, opts) => {
      if (args[0] === 'status')
        return { ...result, stdout: names.map((n) => `?? ${n}\0`).join('') };
      if (args[0] === 'check-attr')
        return { ...result, stdout: names.map((n) => `${n}\0filter\0unspecified\0`).join('') };
      if (args[0] === 'update-index') staged = String(opts.stdin);
      return args[0] === 'update-index' ? result : run(args, opts);
    });
    expect(await project.calls.gitAction({ root, op: 'stageAll' })).toEqual({ ok: true });
    expect(turns).toBe(1);
    expect(resolve.mock.calls.length).toBeLessThan(100);
    expect(staged).toBe(`${names.join('\0')}\0`);
  } finally {
    spy.mockRestore();
    resolve.mockRestore();
    project.close();
  }
}, 20000);

it('checks attributes still in the index after a worktree edit', async () => {
  const { root, project } = setup();
  try {
    const { git } = await fixture(root);
    writeFileSync(join(root, '.gitattributes'), 'visible filter=example\n');
    await git('add', '.gitattributes');
    writeFileSync(join(root, '.gitattributes'), '');
    expect(await project.calls.gitAction({ root, op: 'stageFile', path: 'visible' })).toMatchObject(
      { ok: false, error: expect.stringMatching(/filter/i) },
    );
  } finally {
    project.close();
  }
});
it('refuses checkout of a branch introducing attributes', async () => {
  const { root, project, messages } = setup();
  try {
    const { git } = await fixture(root);
    await git('checkout', '-qb', 'other');
    writeFileSync(join(root, '.gitattributes'), 'visible filter=example\n');
    await git('add', '.gitattributes');
    await git('commit', '-qm', 'attributes');
    await git('checkout', '-q', 'trunk');
    await project.post({
      type: 'git:switch',
      sessionId: 's',
      target: { kind: 'branch', ref: 'other' },
    });
    expect(messages.at(-1)).toMatchObject({ ok: false, message: expect.stringMatching(/filter/i) });
    expect(await git('branch', '--show-current')).toBe('trunk');
  } finally {
    project.close();
  }
});
it('checks untracked files in the third stash parent', async () => {
  const { root, project } = setup();
  try {
    const { git } = await fixture(root);
    writeFileSync(join(root, '.env'), 'local');
    await git('stash', 'push', '-u');
    expect((await project.calls.gitAction({ root, op: 'stashPop' })).ok).toBe(false);
    expect(await git('stash', 'list')).not.toBe('');
  } finally {
    project.close();
  }
});
it('tells the window to check for conflicts when the stash cannot be applied', async () => {
  const { root, project } = setup();
  try {
    const { git } = await fixture(root);
    writeFileSync(join(root, 'visible'), 'one');
    await git('stash', 'push');
    writeFileSync(join(root, 'visible'), 'two');
    await git('commit', '-qam', 'two');
    expect(await project.calls.gitAction({ root, op: 'stashPop' })).toMatchObject({
      ok: false,
      error: expect.stringMatching(/conflict/i),
    });
    expect(await git('diff', '--name-only', '--diff-filter=U')).toBe('visible');
  } finally {
    project.close();
  }
});
it('rechecks the file after the last filter check', async () => {
  let allowed = true;
  const { root, project } = setup(false, (file) => allowed || !file.endsWith('visible'));
  const run = gitExec.runGit;
  const spy = vi.spyOn(gitExec, 'runGit').mockImplementation(async (args, opts) => {
    const result = await run(args, opts);
    if (args.includes('check-attr') && args.includes('--cached')) allowed = false;
    return result;
  });
  try {
    const { git } = await fixture(root);
    writeFileSync(join(root, 'visible'), 'change');
    expect((await project.calls.gitAction({ root, op: 'stageAll' })).ok).toBe(false);
    expect(allowed).toBe(false);
    expect(await git('show', ':visible')).toBe('public');
  } finally {
    spy.mockRestore();
    project.close();
  }
});
it('stages raw hunks with a textconv driver configured', async () => {
  const { root, project } = setup();
  try {
    const { git } = await fixture(root);
    await git('config', 'diff.example.textconv', 'unused');
    writeFileSync(join(root, '.gitattributes'), 'visible diff=example\n');
    writeFileSync(join(root, 'visible'), 'change');
    expect(
      await project.calls.gitAction({
        root,
        op: 'stageHunk',
        path: 'visible',
        range: { new: [1, 1], old: [1, 1] },
      }),
    ).toEqual({ ok: true });
    expect(await git('show', ':visible')).toBe('change');
  } finally {
    project.close();
  }
});

it.skipIf(process.platform === 'win32')(
  'finishes range, hunk and content reads of a pipe without a writer',
  async () => {
    const { root, project, messages } = setup(true);
    try {
      const { sha } = await fixture(root);
      const path = join(root, 'visible');
      rmSync(path);
      execFileSync('mkfifo', [path]);
      let rescued = false;
      const rescue = setInterval(() => {
        rescued = true;
        closeSync(openSync(path, 'r+'));
      }, 3000);
      try {
        await project.post({
          type: 'git:rangeDiff',
          sessionId: 's',
          requestId: 1,
          base: { kind: 'commit', sha },
          head: { kind: 'working' },
        });
        await project.calls.gitAction({
          op: 'stageHunk',
          root,
          path,
          expect: { head: '', work: '' },
          range: { old: [1, 1], new: [1, 1] },
        });
        await project.post({
          type: 'contentSearch',
          root,
          sessionId: 's',
          requestId: 2,
          query: { text: 'public' },
        });
        expect(messages.map((m) => m.type)).toContain('git:rangeDiffResult');
        expect(messages.at(-1)).toMatchObject({ type: 'contentSearchResults', results: [] });
        expect(rescued).toBe(false);
      } finally {
        clearInterval(rescue);
      }
    } finally {
      project.close();
    }
  },
  18000,
);

it.each(['stageFile', 'stageAll'] as const)(
  'fails %s if attributes gain a configured filter after validation',
  async (op) => {
    const { root, project } = setup();
    const run = gitExec.runGit;
    const spy = vi.spyOn(gitExec, 'runGit').mockImplementation(async (args, opts) => {
      const result = await run(args, opts);
      if (args.includes('check-attr') && args.includes('--cached'))
        writeFileSync(join(root, '.gitattributes'), 'visible filter=example\n');
      return result;
    });
    try {
      const { git } = await fixture(root);
      await git('config', 'filter.example.required', 'false');
      writeFileSync(join(root, 'visible'), 'change');
      const result = await project.calls.gitAction(
        op === 'stageFile' ? { root, op, path: 'visible' } : { root, op },
      );
      expect(result.ok).toBe(false);
      expect(await git('show', ':visible')).toBe('public');
    } finally {
      spy.mockRestore();
      project.close();
    }
  },
);

it('refuses remote reads and writes even while a shared include is empty or changing', async () => {
  const { root, project, messages } = setup();
  try {
    const { git } = await fixture(root);
    await git('config', 'include.path', '../.gitconfig');
    const reason = 'Remote Git cannot safely use the configuration file “.gitconfig”.';
    await project.post({ type: 'git:refs', sessionId: 's', repoRoot: root });
    expect(messages).toContainEqual({ type: 'error', message: reason });
    expect(messages).not.toContainEqual(expect.objectContaining({ current: 'trunk' }));
    const config = join(root, '.gitconfig');
    let i = 0;
    const timer = setInterval(() => {
      writeFileSync(config, i % 2 ? '[example]\n value = yes\n' : '');
      writeFileSync(join(root, '.gitattributes'), i++ % 2 ? 'visible text\n' : '');
    }, 5);
    try {
      const start = vi.mocked(execFile).mock.calls.length;
      for (let n = 0; n < 400; n++) {
        expect(await project.calls.gitAction({ root, op: 'stageFile', path: 'visible' })).toEqual({
          ok: false,
          error: reason,
        });
      }
      expect(i).toBeGreaterThan(1);
      expect(
        vi
          .mocked(execFile)
          .mock.calls.slice(start)
          .filter(([, args]) => Array.isArray(args) && args.includes('add')),
      ).toHaveLength(0);
    } finally {
      clearInterval(timer);
    }
  } finally {
    project.close();
  }
}, 120000);

it('refuses a shared config added after attribute checking', async () => {
  const { root, project } = setup();
  const run = gitExec.runGit;
  const spy = vi.spyOn(gitExec, 'runGit').mockImplementation(async (args, opts) => {
    const r = await run(args, opts);
    if (args.includes('check-attr') && args.includes('--cached'))
      writeFileSync(join(root, '.git', 'config'), '\n[include]\n path = ../settings\n', {
        flag: 'a',
      });
    return r;
  });
  try {
    const { git } = await fixture(root);
    writeFileSync(join(root, 'visible'), 'change');
    writeFileSync(join(root, 'settings'), '[example]\n value = yes\n');
    expect(await project.calls.gitAction({ root, op: 'stageFile', path: 'visible' })).toMatchObject(
      { ok: false, error: expect.stringMatching(/configuration/) },
    );
    expect(await git('show', ':visible')).toBe('public');
  } finally {
    spy.mockRestore();
    project.close();
  }
});

it('handles a directory replaced by a file across stage, unstage and switch', async () => {
  const { root, project, messages } = setup();
  try {
    const { git } = await fixture(root);
    mkdirSync(join(root, 'd'));
    writeFileSync(join(root, 'd', 'c'), 'old');
    await git('add', 'd');
    await git('commit', '-qm', 'folder');
    await git('branch', 'folder');
    rmSync(join(root, 'd'), { recursive: true });
    writeFileSync(join(root, 'd'), 'new');
    expect(await project.calls.gitAction({ root, op: 'stageAll' })).toEqual({ ok: true });
    expect(await git('ls-files', 'd')).toBe('d');
    expect(await project.calls.gitAction({ root, op: 'unstageAll' })).toEqual({ ok: true });
    expect(await git('ls-files', 'd')).toBe('d/c');
    expect(await project.calls.gitAction({ root, op: 'stageFile', path: 'd/c' })).toEqual({
      ok: true,
    });
    expect(await git('ls-files', 'd')).toBe('');
    expect(await project.calls.gitAction({ root, op: 'unstageFile', path: 'd/c' })).toEqual({
      ok: true,
    });
    await git('add', '-A');
    await git('commit', '-qm', 'file');
    await project.post({
      type: 'git:switch',
      sessionId: 's',
      target: { kind: 'branch', ref: 'folder' },
    });
    expect(messages.at(-1)).toMatchObject({ ok: true });
    expect(readFileSync(join(root, 'd', 'c'), 'utf8')).toBe('old');
  } finally {
    project.close();
  }
});

it('stages deletions but counts nested repositories and outward links as skipped', async () => {
  const { root, other, project, messages } = setup();
  try {
    const { git } = await fixture(root);
    rmSync(join(root, 'visible'));
    rmSync(join(root, 'duplicate'));
    await git('init', '-q', 'duplicate');
    await git('init', '-q', 'nested');
    symlinkSync(other, join(root, 'outside'), 'junction');
    expect(await project.calls.gitAction({ root, op: 'stageAll' })).toEqual({ ok: true });
    expect(await git('diff', '--cached', '--name-status')).toBe('D\tvisible');
    expect(messages.at(-1)).toMatchObject({ message: expect.stringContaining('3') });
  } finally {
    project.close();
  }
});

it('unstages 40000 additions in one exact index edit', async () => {
  const { root, project } = setup();
  const commands = vi.spyOn(gitExec, 'runGit');
  try {
    const { git } = await fixture(root);
    const oid = await git('rev-parse', 'HEAD:visible');
    const names = Array.from({ length: 40000 }, (_, i) => `item-${String(i).padStart(5, '0')}`);
    const stdin = names.map((name) => `100644 ${oid}\t${name}\0`).join('');
    expect(
      (await runGitBin('git', ['update-index', '-z', '--index-info'], { cwd: root, stdin })).ok,
    ).toBe(true);
    commands.mockClear();
    expect(await project.calls.gitAction({ root, op: 'unstageAll' })).toEqual({ ok: true });
    const calls = commands.mock.calls;
    // Discovery and config checks have a fixed budget. Only one command may edit the index.
    expect(calls.length).toBeLessThanOrEqual(16);
    const edits = calls.filter(([args]) => args[0] === 'update-index');
    expect(edits).toHaveLength(1);
    expect(edits[0][0]).toEqual(['update-index', '-z', '--index-info']);
    // Each attribute pass takes one NUL-delimited list. Each deletion adds mode, zero OID and tab.
    const listBytes = Buffer.byteLength(names.join('\0')) + 1;
    const editBytes = listBytes + names.length * (oid.length + 3);
    expect(Buffer.byteLength(edits[0][1].stdin ?? '')).toBe(editBytes);
    expect(calls.reduce((sum, [, opts]) => sum + Buffer.byteLength(opts.stdin ?? ''), 0)).toBe(
      2 * listBytes + editBytes,
    );
    expect(await git('diff', '--cached', '--name-only')).toBe('');
  } finally {
    commands.mockRestore();
    project.close();
  }
}, 90000);

it('checks the file that discard would replace with a directory', async () => {
  let blocked = '';
  const { root, project } = setup(false, (file) => file !== blocked);
  try {
    const { git } = await fixture(root);
    const parent = join(root, 'folder');
    mkdirSync(parent);
    writeFileSync(join(parent, 'child'), 'original');
    await git('add', 'folder');
    rmSync(parent, { recursive: true });
    writeFileSync(parent, 'replacement');
    blocked = parent;
    const discard = () =>
      project.calls.gitAction({ root, op: 'discardTracked', path: 'folder/child' });
    expect((await discard()).ok).toBe(false);
    expect(readFileSync(parent, 'utf8')).toBe('replacement');
    blocked = '';
    expect(await discard()).toEqual({ ok: true });
    expect(readFileSync(join(parent, 'child'), 'utf8')).toBe('original');
  } finally {
    project.close();
  }
});

it('checks chained includes against the whole shared folder, including real link targets', async () => {
  const { root, other, project } = setup();
  try {
    const sub = join(root, 'repo');
    mkdirSync(sub);
    const { git } = await fixture(sub);
    const config = join(other, 'config');
    const target = join(root, 'settings');
    writeFileSync(target, '[example]\n value = 1\n');
    writeFileSync(config, '[example]\n value = 2\n');
    await git('config', 'include.path', config);
    const action = () => project.calls.gitAction({ root: sub, op: 'stageFile', path: 'visible' });
    expect(await action()).toEqual({ ok: true });
    symlinkSync(target, join(other, 'link'));
    writeFileSync(config, '[include]\n path = link\n');
    expect(await action()).toMatchObject({
      ok: false,
      error: expect.stringMatching(/configuration/),
    });
  } finally {
    project.close();
  }
});

it('unstages selected paths before the first commit without touching other entries', async () => {
  const { root, project } = setup();
  try {
    expect((await runGitBin('git', ['init', '-q'], { cwd: root })).ok).toBe(true);
    for (const name of ['one', 'two']) writeFileSync(join(root, name), name);
    expect((await runGitBin('git', ['add', '.'], { cwd: root })).ok).toBe(true);
    expect(await project.calls.gitAction({ root, op: 'unstageAll', paths: ['one'] })).toEqual({
      ok: true,
    });
    expect((await runGitBin('git', ['ls-files'], { cwd: root })).stdout).toBe('two\n');
  } finally {
    project.close();
  }
});

it('checks fresh roots before each nested read and refuses a newly shared include', async () => {
  const { root, other, project } = setup();
  try {
    const { git } = await fixture(root);
    const settings = join(other, 'settings');
    writeFileSync(settings, '[example]\n value = 1\n');
    await git('config', 'include.path', settings);
    let roots = [root];
    const emit = vi.fn();
    const { readRepository } = await import('./repository');
    await readRepository(
      { owner: false, roots: () => roots, allow: () => true, emit },
      root,
      async () => {
        expect((await runGitBin('git', ['status', '--short'], { cwd: root })).ok).toBe(true);
        roots = [root, other];
        const start = vi.mocked(execFile).mock.calls.length;
        expect((await runGitBin('git', ['ls-files'], { cwd: root })).ok).toBe(false);
        expect(
          vi
            .mocked(execFile)
            .mock.calls.slice(start)
            .some(([, args]) => Array.isArray(args) && args.includes('ls-files')),
        ).toBe(false);
      },
    );
    expect(emit).toHaveBeenCalledWith({
      type: 'error',
      message: expect.stringMatching(/configuration/),
    });
  } finally {
    project.close();
  }
});

it('checks configuration again between the hunk diff and its apply', async () => {
  const { root, project } = setup();
  const run = gitExec.runGit;
  let changed = false;
  const spy = vi.spyOn(gitExec, 'runGit').mockImplementation(async (args, opts) => {
    const result = await run(args, opts);
    if (args.includes('diff') && !changed) {
      changed = true;
      writeFileSync(join(root, '.git', 'config'), '\n[include]\n path = ../settings\n', {
        flag: 'a',
      });
    }
    return result;
  });
  try {
    const { git } = await fixture(root);
    writeFileSync(join(root, 'visible'), 'edit');
    writeFileSync(join(root, 'settings'), '[example]\n value = 1\n');
    const result = await project.calls.gitAction({
      root,
      op: 'stageHunk',
      path: 'visible',
      range: { new: [1, 1], old: [1, 1] },
    });
    expect(changed).toBe(true);
    expect(result).toMatchObject({ ok: false, error: expect.stringMatching(/configuration/) });
    expect(await git('show', ':visible')).toBe('public');
  } finally {
    spy.mockRestore();
    project.close();
  }
});

it('refuses a switch that would replace a tracked global settings file', async () => {
  const { root, project, messages } = setup();
  try {
    const { git } = await fixture(root);
    const file = join(root, 'settings');
    writeFileSync(file, '[example]\n value = old\n');
    await git('add', 'settings');
    await git('commit', '-qm', 'base');
    await git('checkout', '-qb', 'other');
    writeFileSync(file, '[example]\n value = new\n');
    await git('commit', '-qam', 'new');
    await git('checkout', '-q', 'trunk');
    vi.stubEnv('GIT_CONFIG_GLOBAL', file);
    await project.post({
      type: 'git:switch',
      sessionId: 's',
      target: { kind: 'branch', ref: 'other' },
    });
    expect(messages.at(-1)).toMatchObject({ ok: false });
    expect(await git('branch', '--show-current')).toBe('trunk');
  } finally {
    vi.unstubAllEnvs();
    project.close();
  }
});

it('does not let restore or stash overwrite a tracked global Git configuration', async () => {
  const { root, project } = setup();
  try {
    const { git } = await fixture(root);
    const file = join(root, 'visible');
    const settings = '[example]\n value = 1\n';
    writeFileSync(file, settings);
    vi.stubEnv('GIT_CONFIG_GLOBAL', file);
    expect(
      (await project.calls.gitAction({ root, op: 'discardTracked', path: 'visible' })).ok,
    ).toBe(false);
    expect((await project.calls.gitAction({ root, op: 'stashPush' })).ok).toBe(false);
    expect(readFileSync(file, 'utf8')).toBe(settings);
    expect(await git('stash', 'list')).toBe('');
  } finally {
    vi.unstubAllEnvs();
    project.close();
  }
});
it('reads both sides of twenty changed files in one guarded blob batch', async () => {
  const { root, project, messages } = setup();
  try {
    const { git } = await fixture(root);
    for (const value of ['old', 'new']) {
      for (let n = 0; n < 20; n++) writeFileSync(join(root, `file ${n}.txt`), `${value} ${n}\n`);
      await git('add', '.');
      await git('commit', '-qm', value);
    }
    const sha = await git('rev-parse', 'HEAD');
    vi.mocked(execFile).mockClear();
    await project.post({ type: 'git:commitDiff', sessionId: 's', requestId: 1, sha });
    const result = messages.find((m) => m.type === 'git:commitDiffResult');
    expect(result?.files).toHaveLength(20);
    expect(result?.files).toContainEqual(
      expect.objectContaining({ path: 'file 9.txt', head: 'old 9\n', work: 'new 9\n' }),
    );
    const commands = vi.mocked(execFile).mock.calls.map(([, args]) => args);
    expect(commands.filter((args) => args?.includes('show'))).toHaveLength(0);
    const batches = commands.filter(
      (args) => args?.includes('cat-file') && args.includes('--batch'),
    );
    expect(batches).toHaveLength(1);
    expect(batches[0]).toContain('core.fsmonitor=false');
  } finally {
    project.close();
  }
});

it('runs local project work outside the remote request that prompted it', async () => {
  const { root, project, messages } = setup(true);
  try {
    await fixture(root);
    await gitExec.withRemoteGitRequest(async () => {
      await project.post({ type: 'git:history', sessionId: 's' });
      expect(messages.find((m) => m.type === 'git:historyResult')).toMatchObject({
        commits: [expect.anything(), expect.anything()],
      });
      expect((await gitExec.runGit(['--version'], { cwd: root })).ok).toBe(false);
    });
  } finally {
    project.close();
  }
});
it.each([true, false])('uses the window scope for focus callbacks, local %s', async (local) => {
  const tracker = await import('@conduit/workspace/workbench/repo-tracker');
  const create = tracker.createRepoTracker;
  let check: Promise<boolean> | undefined;
  vi.spyOn(tracker, 'createRepoTracker').mockImplementation((deps) => ({
    ...create(deps),
    windowFocused() {
      check = gitExec.runGit(['--version'], { cwd: root }).then((r) => r.ok);
    },
  }));
  const { root, project } = setup(local);
  try {
    if (local) gitExec.withRemoteGitRequest(() => project.focused());
    else project.focused();
    expect(await check).toBe(local);
  } finally {
    project.close();
    vi.restoreAllMocks();
  }
});
