import * as processes from 'node:child_process';
import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import * as watch from '@conduit/node-support/watch-dir';
import type { AccessCheck, Principal } from '@conduit/protocol/network/access';
import { readReviewNotesArtifact } from '@conduit/workspace/conduit-store';
import type { AppSessionOverlay, SessionView } from '@conduit/workspace/contracts/server-protocol';
import { interrogateGit } from '@conduit/workspace/git-info';
import { readRepoChanges } from '@conduit/workspace/project-info';
import type { HostToWebview } from '@conduit/workspace/protocol';
import { searchContentFs } from '@conduit/workspace/workbench/content-search-fs';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { testTempDir } from '../../../test/helpers/temp-roots';
import { createHost } from './host';
import { hostDeps } from './host-deps.fake';
import { made } from './outbox';

vi.mock('node:child_process', { spy: true });
vi.mock('@conduit/workspace/git-info', { spy: true });
vi.mock('@conduit/workspace/project-info', { spy: true });
vi.mock('@conduit/node-support/watch-dir', { spy: true });
vi.mock('@conduit/workspace/workbench/content-search-fs', { spy: true });

const person = (name: string, device = 'phone'): Principal => ({
  person: name,
  device,
  via: 'client',
});
const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd }).toString();
const soon = { timeout: 8000 };
const quiet = () => new Promise((resolve) => setTimeout(resolve, 900));
let base: string;
let repo: string;
let secret: string;
let host: ReturnType<typeof createHost>;

function repository(dir: string, file: string) {
  mkdirSync(dir, { recursive: true });
  git(dir, 'init', '-q', '-b', 'main');
  writeFileSync(path.join(dir, file), 'old\n');
  git(dir, 'add', '.');
  git(dir, 'commit', '-qm', 'first');
  writeFileSync(path.join(dir, file), 'new\n');
}
beforeEach(() => {
  base = realpathSync.native(testTempDir('conduit-shared-changes-'));
  [repo, secret] = [path.join(base, 'shared'), path.join(base, 'private')];
  mkdirSync(path.join(base, 'profile'));
  repository(repo, 'a.ts');
  repository(secret, 'secret-name.ts');
});
afterEach(() => {
  host.close();
  vi.mocked(searchContentFs).mockReset();
  vi.mocked(interrogateGit).mockReset();
  vi.mocked(watch.watchDir).mockReset();
  vi.mocked(watch.watchDirWhilePresent).mockReset();
});

/** `shares`: the sessions each guest has. */
function setup(
  homes: Record<string, string>,
  shares: Record<string, string[]>,
  userData = path.join(base, 'profile'),
) {
  const listeners = new Set<() => void>();
  const access: AccessCheck = {
    decide(who, action, on) {
      if (who.person === 'nima') return { ok: true, files: 'owner' };
      const mine = on.kind === 'session' && shares[who.person]?.includes(on.session);
      return mine && action !== 'machine.settings'
        ? { ok: true, files: 'filtered' }
        : { ok: false, error: 'no_access' };
    },
    apply: async () => ({ ok: true, value: undefined }),
    onChanged(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
  const sessions = Object.entries(homes).map(
    ([id, home]): SessionView => ({
      id,
      name: id,
      agentId: 'claude',
      home,
      roots: [],
      status: 'running',
      createdAt: 1,
      lastActiveAt: 2,
      attentionReason: null,
      completions: 0,
      runtime: { generation: 1, spawn: 'live', reportedStatus: null, lastSize: null },
    }),
  );
  host = createHost({
    ...hostDeps(base),
    userData,
    access,
    machine: () => 'm',
    sessions: {
      all: () => Object.keys(homes),
      roots: (id) => (homes[id] ? [homes[id]] : []),
      space: () => null,
    },
    shown: { read: () => ({ sessions, agents: [], projects: [] }), onChanged: () => () => {} },
  });
  function open(who: Principal | 'local') {
    const got: HostToWebview[] = [];
    let desktopRepos: Record<string, AppSessionOverlay> = {};
    const client = host.open(
      who,
      async (m) => {
        const message = made(m);
        if (message) got.push(message);
      },
      undefined,
      who === 'local'
        ? {
            repos: (next) => {
              desktopRepos = next;
            },
          }
        : undefined,
    );
    const changes = () =>
      got.flatMap((m) =>
        m.type === 'repoDelta'
          ? Object.values(m.repos).flatMap((r) => ('changes' in r ? r.changes : []))
          : [],
      );
    const names = () => new Set(changes().map((c) => c.path));
    const repoGit = (id: string, root: string) =>
      who === 'local'
        ? desktopRepos[id]?.repoGit?.[root]
        : got.findLast((message) => message.type === 'state')?.sessions.find((row) => row.id === id)
            ?.repoGit?.[root];
    return { ...client, got, names, repoGit };
  }
  function share(who: string, ids: string[]) {
    shares[who] = ids;
    for (const listener of [...listeners]) listener();
  }
  return { open, share };
}
const commands = () =>
  vi
    .mocked(processes.execFile)
    .mock.calls.filter(([file]) => /git(\.exe)?$/.test(String(file)))
    .map(([, args]) => (Array.isArray(args) ? args : []));
const runs = () => commands().length;
const reads = () => commands().filter((args) => args.includes('status')).length;
async function during(act: () => void | Promise<void>) {
  const before = runs();
  await act();
  await quiet();
  return runs() - before;
}

it('derives the remote branch marker from that viewer’s tracked changes', async () => {
  const visible = path.join(repo, 'a.ts');
  const protectedFile = path.join(repo, '.env');
  writeFileSync(visible, 'old\n');
  writeFileSync(protectedFile, 'original fixture\n');
  git(repo, 'add', '-f', '--', '.env');
  git(repo, 'commit', '-qm', 'Track a protected file');
  writeFileSync(protectedFile, 'modified protected fixture\n');

  const { open } = setup({ one: repo }, { ben: ['one'] });
  const remote = open(person('ben'));
  const desktop = open('local');
  for (const client of [remote, desktop]) await client.post({ type: 'visible', ids: ['one'] });

  const check = async (client: typeof remote, dirty: boolean, paths: string[]) => {
    await vi.waitFor(() => {
      const info = client.repoGit('one', repo);
      expect(info?.branch).toBe('main');
      expect(info?.dirty === true).toBe(dirty);
      const delta = client.got.findLast(
        (message) => message.type === 'repoDelta' && repo in message.repos,
      );
      const entry = delta?.type === 'repoDelta' ? delta.repos[repo] : undefined;
      expect(
        entry && 'changes' in entry ? entry.changes.map(({ path }) => path) : undefined,
      ).toEqual(paths);
    }, soon);
  };

  await check(remote, false, []);
  await check(desktop, true, ['.env']);

  writeFileSync(visible, 'visible edit\n');
  await remote.post({ type: 'repo:refresh', sessionId: 'one', root: repo });
  await check(remote, true, ['a.ts']);

  writeFileSync(visible, 'old\n');
  await remote.post({ type: 'repo:refresh', sessionId: 'one', root: repo });
  await check(remote, false, []);
  await check(desktop, true, ['.env']);

  writeFileSync(path.join(repo, 'untracked.ts'), 'new file\n');
  await remote.post({ type: 'repo:refresh', sessionId: 'one', root: repo });
  await check(remote, false, ['untracked.ts']);
});

it('runs Git as often for four devices as for one', async () => {
  const { open } = setup({ one: repo }, { ben: ['one'], eva: ['one'] });
  const first = open(person('nima'));
  await first.post({ type: 'visible', ids: ['one'] });
  await vi.waitFor(() => expect(first.names()).toContain('a.ts'), soon);
  await quiet();
  const alone = await during(async () => {
    writeFileSync(path.join(repo, 'b.ts'), 'b');
    await vi.waitFor(() => expect(first.names()).toContain('b.ts'), soon);
  });
  const more = [open(person('nima', 'laptop')), open(person('ben')), open(person('eva'))];
  for (const client of more) await client.post({ type: 'visible', ids: ['one'] });
  await vi.waitFor(() => {
    for (const client of more) expect(client.names()).toContain('b.ts');
  }, soon);
  await quiet();
  const read = reads();
  const together = await during(async () => {
    writeFileSync(path.join(repo, 'c.ts'), 'c');
    await vi.waitFor(() => {
      for (const client of [first, ...more]) expect(client.names()).toContain('c.ts');
    }, soon);
  });
  expect(reads() - read).toBe(1);
  expect(alone).toBeGreaterThan(0);
  // Two lookups of the repository at most: one under way, and one for all who asked meanwhile.
  expect(together).toBeLessThan(alone * 2);
  expect(await during(() => more[2].close())).toBe(0);
}, 30_000);

it('still tells each person only of the files they may see', async () => {
  mkdirSync(path.join(repo, 'profile'));
  const { open } = setup({ one: repo }, { ben: ['one'] }, path.join(repo, 'profile'));
  writeFileSync(path.join(repo, 'profile', 'key.txt'), 'KEY=1');
  const [mine, guest] = [open(person('nima')), open(person('ben'))];
  for (const client of [mine, guest]) await client.post({ type: 'visible', ids: ['one'] });
  await vi.waitFor(() => {
    expect(mine.names()).toContain('profile/key.txt');
    expect(guest.names()).toContain('a.ts');
  }, soon);
  expect(guest.names()).not.toContain('profile/key.txt');
});

it('gives no one what was read from a repository that only someone else may read', async () => {
  const { open } = setup({ one: repo, two: secret }, { ben: ['one'] });
  const [mine, guest] = [open(person('nima')), open(person('ben'))];
  for (const client of [mine, guest]) await client.post({ type: 'visible', ids: ['one'] });
  await vi.waitFor(() => {
    for (const client of [mine, guest]) expect(client.names()).toContain('a.ts');
  }, soon);
  git(secret, 'checkout', '-q', '-b', 'secret-branch');
  rmSync(path.join(repo, '.git'), { recursive: true });
  writeFileSync(path.join(repo, '.git'), `gitdir: ${path.join(secret, '.git')}\n`);
  await mine.post({ type: 'repo:refresh', sessionId: 'one', root: repo });
  await vi.waitFor(() => expect(mine.names()).toContain('secret-name.ts'), soon);
  const late = open(person('ben', 'laptop'));
  await late.post({ type: 'visible', ids: ['one'] });
  // Looking at it again asks for all that is known.
  await guest.post({ type: 'visible', ids: ['one'] });
  await quiet();
  expect(JSON.stringify(mine.got)).toContain('secret-branch');
  for (const client of [guest, late])
    expect(JSON.stringify(client.got)).not.toMatch(/secret-(name|branch)/);
}, 20_000);

it('reads the replacement Git directory for a refresh sent during an older read', async () => {
  const { open } = setup({ one: repo, two: secret }, { ben: ['one'] });
  const [mine, guest] = [open(person('nima')), open(person('ben'))];
  for (const client of [mine, guest]) await client.post({ type: 'visible', ids: ['one'] });
  await vi.waitFor(() => {
    for (const client of [mine, guest]) expect(client.names()).toContain('a.ts');
  }, soon);
  git(secret, 'checkout', '-q', '-b', 'secret-branch');

  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const original = vi.mocked(readRepoChanges).getMockImplementation() ?? readRepoChanges;
  vi.mocked(readRepoChanges).mockImplementationOnce(async (...args) => {
    const result = await original(...args);
    entered.resolve();
    await release.promise;
    return result;
  });
  const refresh = { type: 'repo:refresh', sessionId: 'one', root: repo };
  try {
    await mine.post(refresh);
    await entered.promise;
    rmSync(path.join(repo, '.git'), { recursive: true });
    writeFileSync(path.join(repo, '.git'), `gitdir: ${path.join(secret, '.git')}\n`);
    await mine.post(refresh);
    const previousGuestMessages = guest.got.length;
    for (const client of [mine, guest])
      await client.post({ type: 'requestProject', path: repo, sessionId: 'one', auto: false });
    await vi.waitFor(() => {
      expect(guest.got.slice(previousGuestMessages)).toContainEqual(
        expect.objectContaining({
          type: 'state',
          sessions: [expect.objectContaining({ id: 'one', repos: [] })],
        }),
      );
    }, soon);
  } finally {
    release.resolve();
  }
  await vi.waitFor(() => expect(mine.names()).toContain('secret-name.ts'), soon);
  expect(JSON.stringify(mine.got)).toContain('secret-branch');
  expect(JSON.stringify(guest.got)).not.toMatch(/secret-(name|branch)/);
}, 20_000);

it.each(['changes', 'branch'])(
  'gives no one the %s that somebody else read before, once Git can’t tell',
  async (what) => {
    const { open } = setup({ one: repo, all: base }, { ben: ['one'] });
    const [mine, guest] = [open(person('nima')), open(person('ben'))];
    await mine.post({ type: 'visible', ids: ['one', 'all'] });
    await guest.post({ type: 'visible', ids: ['one'] });
    await vi.waitFor(() => {
      for (const client of [mine, guest]) expect(client.names()).toContain('a.ts');
    }, soon);
    git(secret, 'checkout', '-q', '-b', 'secret-branch');
    rmSync(path.join(repo, '.git'), { recursive: true });
    writeFileSync(path.join(repo, '.git'), `gitdir: ${path.join(secret, '.git')}\n`);
    await mine.post({ type: 'repo:refresh', sessionId: 'one', root: repo });
    await vi.waitFor(() => expect(mine.names()).toContain('secret-name.ts'), soon);
    await quiet();
    rmSync(path.join(repo, '.git'));
    git(repo, 'init', '-q', '-b', 'main');
    mine.got.length = 0;
    if (what === 'changes') writeFileSync(path.join(repo, '.git', 'index'), 'broken');
    else {
      // The branch is told again when the repository turns clean, also when Git gave no answer about it.
      git(repo, 'add', '.');
      git(repo, 'commit', '-qm', 'first');
      vi.mocked(interrogateGit).mockResolvedValue({ info: { kind: 'none' }, failure: 'timeout' });
    }
    await mine.post({ type: 'repo:refresh', sessionId: 'one', root: repo });
    const sign = what === 'changes' ? '"error":"failed"' : '"dirty":false';
    await vi.waitFor(() => expect(JSON.stringify(mine.got)).toContain(sign), soon);
    if (what === 'branch') expect(JSON.stringify(mine.got)).toContain('secret-branch');
    await guest.post({ type: 'visible', ids: ['one'] });
    await quiet();
    if (what === 'branch') {
      writeFileSync(path.join(repo, 'a.ts'), 'newer\n');
      await vi.waitFor(() => expect(guest.names()).toContain('a.ts'), soon);
      await quiet();
    }
    expect(JSON.stringify(guest.got)).not.toMatch(/secret-(name|branch)/);
  },
  20_000,
);

/** Each folder on its own and one after another, as on Linux, where a watch is ready late. */
async function watchedLikeLinux() {
  const actual = await vi.importActual<typeof watch>('@conduit/node-support/watch-dir');
  vi.mocked(watch.watchDir).mockImplementation((dir, opts, ...rest) =>
    actual.watchDir(dir, { ...opts, platform: 'linux' }, ...rest),
  );
}

it.each(['this system', 'Linux'])(
  'tells only the one who joins what is known already (%s)',
  async (system) => {
    if (system === 'Linux') await watchedLikeLinux();
    const { open } = setup({ one: repo }, { ben: ['one'], eva: ['one'] });
    const ben = open(person('ben'));
    await ben.post({ type: 'visible', ids: ['one'] });
    await vi.waitFor(() => expect(ben.names()).toContain('a.ts'), soon);
    await quiet();
    ben.got.length = 0;
    const eva = open(person('eva'));
    await eva.post({ type: 'visible', ids: ['one'] });
    await vi.waitFor(() => expect(eva.names()).toContain('a.ts'), soon);
    await quiet();
    expect(ben.got.filter((m) => m.type === 'repoDelta')).toEqual([]);
  },
  20_000,
);

it('shows the changes on this computer and on another device side by side', async () => {
  const { open } = setup({ one: repo }, { ben: ['one'] });
  const clients = [open('local'), open(person('ben'))];
  for (const client of clients) await client.post({ type: 'visible', ids: ['one'] });
  await vi.waitFor(() => {
    for (const client of clients) expect(client.names()).toContain('a.ts');
  }, soon);
}, 20_000);

it('reads again for someone with other folders who comes later', async () => {
  const { open } = setup({ one: repo, two: secret }, { ben: ['one'] });
  const mine = open(person('nima'));
  await mine.post({ type: 'visible', ids: ['one'] });
  await vi.waitFor(() => expect(mine.names()).toContain('a.ts'), soon);
  await quiet();
  const guest = open(person('ben'));
  await guest.post({ type: 'visible', ids: ['one'] });
  await vi.waitFor(() => expect(guest.names()).toContain('a.ts'), soon);
}, 20_000);

it('notices a commit in a worktree once someone looks who has the repository too', async () => {
  const tree = path.join(base, 'tree');
  git(repo, 'worktree', 'add', '-q', '-b', 'topic', tree);
  const { open } = setup({ one: tree, two: repo }, { ben: ['one'] });
  const deltas = (client: ReturnType<typeof open>) =>
    client.got.filter((m) => m.type === 'repoDelta' && !m.full).length;
  const [guest, mine] = [open(person('ben')), open(person('nima'))];
  for (const client of [guest, mine]) {
    await client.post({ type: 'visible', ids: ['one'] });
    await vi.waitFor(() => expect(deltas(client)).toBeGreaterThan(0), soon);
    await quiet();
  }
  const before = deltas(mine);
  git(tree, 'commit', '--allow-empty', '-qm', 'next');
  await vi.waitFor(() => expect(deltas(mine)).toBeGreaterThan(before), soon);
}, 30_000);

it('tells everyone when a repository is gone', async () => {
  const { open } = setup({ one: repo }, { ben: ['one'] });
  const clients = [open(person('nima')), open(person('ben'))];
  for (const client of clients) await client.post({ type: 'visible', ids: ['one'] });
  await vi.waitFor(() => {
    for (const client of clients) expect(client.names()).toContain('a.ts');
  }, soon);
  await quiet();
  rmSync(path.join(repo, '.git'), { recursive: true });
  writeFileSync(path.join(repo, 'b.ts'), '');
  await vi.waitFor(() => {
    for (const client of clients)
      expect(client.got).toContainEqual(
        expect.objectContaining({ type: 'repoDelta', repos: { [repo]: { removed: true } } }),
      );
  }, soon);
}, 20_000);

it('goes on for the others when one leaves or loses access, and stops with the last', async () => {
  const { open, share } = setup({ one: repo }, { ben: ['one'], eva: ['one'] });
  const [ben, eva, mine] = [open(person('ben')), open(person('eva')), open(person('nima'))];
  for (const client of [ben, eva, mine]) await client.post({ type: 'visible', ids: ['one'] });
  await vi.waitFor(() => {
    for (const client of [ben, eva, mine]) expect(client.names()).toContain('a.ts');
  }, soon);
  share('ben', []);
  await quiet();
  writeFileSync(path.join(repo, 'after-ben.ts'), '');
  await vi.waitFor(() => {
    for (const client of [eva, mine]) expect(client.names()).toContain('after-ben.ts');
  }, soon);
  expect(ben.names()).not.toContain('after-ben.ts');
  share('ben', ['one']);
  await vi.waitFor(() => expect(ben.names()).toContain('after-ben.ts'), soon);
  ben.close();
  mine.close();
  await quiet();
  writeFileSync(path.join(repo, 'after-mine.ts'), '');
  await vi.waitFor(() => expect(eva.names()).toContain('after-mine.ts'), soon);
  eva.close();
  await quiet();
  expect(await during(() => writeFileSync(path.join(repo, 'after-all.ts'), ''))).toBe(0);
}, 30_000);

it.each(['repository', 'worktree'])(
  'keeps the %s above a shared folder to itself',
  async (kind) => {
    let above = repo;
    if (kind === 'worktree') {
      above = path.join(base, 'tree');
      git(repo, 'worktree', 'add', '-q', '-b', 'topic', above);
      writeFileSync(path.join(above, 'a.ts'), 'new\n');
    }
    const inner = path.join(above, 'inner');
    mkdirSync(inner);
    writeFileSync(path.join(inner, 'inner.ts'), '');
    const { open } = setup({ one: inner }, { ben: ['one'] });
    for (const client of [open(person('ben')), open(person('nima'))]) {
      await client.post({ type: 'visible', ids: ['one'] });
      await client.post({ type: 'requestProject', path: inner, sessionId: 'one' });
      await client.post({ type: 'git:history', sessionId: 'one', requestId: 1 });
      await client.post({ type: 'git:refs', sessionId: 'one', repoRoot: above });
      await client.post({ type: 'readDiff', path: path.join(above, 'a.ts') });
      const action = { op: 'stageFile', root: above, path: 'a.ts' };
      expect(await client.call('gitAction', [action])).toMatchObject({ ok: false });
      await quiet();
      await client.sent();
      expect(client.got.filter((m) => m.type === 'git:historyResult')).toMatchObject([
        { commits: [] },
      ]);
      const told = JSON.stringify(client.got);
      expect(told).not.toMatch(/\bfirst\b|\bmain\b|\btopic\b|\bold\b|\bnew\b/);
      expect([...client.names()]).toEqual([]);
    }
    expect(git(above, 'diff', '--cached', '--name-only')).toBe('');
  },
  20_000,
);

it('ends a search that is under way when its person loses access, and shows nothing of it', async () => {
  const { open, share } = setup({ one: repo }, { ben: ['one'], eva: ['one'] });
  const found = {
    files: [{ abs: path.join(repo, 'a.ts'), rel: 'a.ts', matches: [], nameMatch: true }],
    truncated: false,
  };
  const under: { ended: () => boolean; finish: () => void }[] = [];
  vi.mocked(searchContentFs).mockImplementation(
    (_root, _query, ended = () => false) =>
      new Promise((resolve) => under.push({ ended, finish: () => resolve(found) })),
  );
  const [ben, eva] = [open(person('ben')), open(person('eva'))];
  const ask = { type: 'contentSearch', root: repo, sessionId: 'one', query: { text: 'new' } };
  const first = ben.post({ ...ask, requestId: 1 });
  await vi.waitFor(() => expect(under).toHaveLength(1), soon);
  const second = eva.post({ ...ask, requestId: 2 });
  await vi.waitFor(() => expect(under).toHaveLength(2), soon);
  expect(under.map(({ ended }) => ended())).toEqual([false, false]);
  const people = vi.mocked(searchContentFs).mock.calls.map(([, , , , who]) => who);
  expect(people).toEqual(['ben', 'eva']);
  share('ben', []);
  expect(under.map(({ ended }) => ended())).toEqual([true, false]);
  for (const { finish } of under) finish();
  await Promise.all([first, second]);
  await Promise.all([ben.sent(), eva.sent()]);
  const results = (client: typeof ben) =>
    client.got.filter((m) => m.type === 'contentSearchResults');
  expect(results(ben)).toEqual([]);
  expect(results(eva)).toMatchObject([{ requestId: 2, results: [{ rel: 'a.ts' }] }]);
});

const mark = (more: object = {}) => ({
  source: 'working',
  path: 'a.ts',
  contentHash: '0a1b2c3d',
  at: '2026-12-23T07:00:00.000Z',
  ...more,
});
const saved = () => {
  const file = path.join(base, 'profile', 'review-marks.json');
  return existsSync(file) ? readFileSync(file, 'utf8') : '';
};

it('saves a review mark only of a plausible size and for a file its person may see', async () => {
  const { open } = setup({ one: repo }, { ben: ['one'] });
  const guest = open(person('ben'));
  const set = (over: object) =>
    guest.post({ type: 'review:setMark', root: repo, mark: mark(over), on: true });
  for (const field of ['source', 'path', 'contentHash', 'at'])
    await Promise.resolve(set({ [field]: 'x'.repeat(5000) })).catch(() => {});
  for (const file of ['.env', '.git/config', 'sub/.env']) await set({ path: file });
  expect(saved()).toBe('');
  await set({});
  expect(saved()).toContain('a.ts');
});

it('tells who has only a worktree nothing of other branches through review marks', async () => {
  const tree = path.join(base, 'tree');
  git(repo, 'worktree', 'add', '-q', '-b', 'topic', tree);
  git(tree, 'commit', '--allow-empty', '-qm', 'mine');
  const [own, other] = [
    git(tree, 'rev-parse', 'HEAD').trim(),
    git(repo, 'commit-tree', 'HEAD^{tree}', '-m', 'elsewhere').trim(),
  ];
  const { open } = setup({ one: tree }, { ben: ['one'] });
  const [mine, guest] = [open(person('nima')), open(person('ben'))];
  for (const client of [mine, guest]) await client.post({ type: 'visible', ids: ['one'] });
  const sources = [
    'working',
    `commit:${own}`,
    `commit:${other}`,
    'range:b:secret-plan...b:topic',
    'range:b:topic...working',
    `range:c:${own}...t:secret-tag`,
  ];
  for (const source of sources)
    await mine.post({ type: 'review:setMark', root: tree, mark: mark({ source }), on: true });
  const last = (client: typeof mine) => {
    const m = client.got.findLast((m) => m.type === 'review:marks');
    return m?.type === 'review:marks' ? m.repos[0]?.marks.map((one) => one.source).sort() : [];
  };
  await vi.waitFor(() => expect(last(mine)).toEqual([...sources].sort()), soon);
  const late = open(person('ben', 'laptop'));
  await late.post({ type: 'visible', ids: ['one'] });
  const shown = ['working', `commit:${own}`, 'range:b:topic...working'].sort();
  await vi.waitFor(() => {
    for (const client of [guest, late]) expect(last(client)).toEqual(shown);
  }, soon);
  for (const client of [guest, late])
    expect(JSON.stringify(client.got)).not.toMatch(/secret|c:.*t:/);
}, 20_000);

it('opens a project also when the review marks can’t be read, and never saves over them', async () => {
  const { open } = setup({ one: repo }, { ben: ['one'] });
  const file = path.join(base, 'profile', 'review-marks.json');
  const large = 'x'.repeat(9 * 1024 * 1024);
  writeFileSync(file, large);
  const guest = open(person('ben'));
  await guest.post({ type: 'visible', ids: ['one'] });
  await vi.waitFor(() => expect(guest.names()).toContain('a.ts'), soon);
  await guest.post({ type: 'review:setMark', root: repo, mark: mark(), on: true });
  await guest.sent();
  expect(guest.got).toContainEqual({ type: 'error', message: 'Could not save review marks.' });
  expect(saved() === large).toBe(true);
});

it('refuses a correlated mark write when the marks file contains damaged JSON', async () => {
  const { open } = setup({ one: repo }, { ben: ['one'] });
  const client = open(person('ben'));
  const corrupt = '{ "version": 1, "repos": ';
  writeFileSync(path.join(base, 'profile', 'review-marks.json'), corrupt);
  try {
    await client.post({
      type: 'review:setMark',
      requestId: 70,
      root: repo,
      mark: mark(),
      on: true,
    });
    await client.sent();
    expect(client.got).toContainEqual({
      type: 'review:writeResult',
      requestId: 70,
      status: 'failed',
      message: expect.stringContaining('review-marks.json'),
    });
    expect(saved()).toBe(corrupt);
  } finally {
    client.close();
  }
});

it('refuses the mark that would make the file too large to read, and still removes one', async () => {
  const { open } = setup({ one: repo }, { ben: ['one'] });
  const file = path.join(base, 'profile', 'review-marks.json');
  const many = Array.from({ length: 1000 }, (_, i) => mark({ path: `${i}-${'x'.repeat(1000)}` }));
  const repos: Record<string, object[]> = { [repo]: [mark()] };
  const text = () => JSON.stringify({ version: 1, repos }, null, 2);
  for (let i = 0; text().length + 1_300_000 < 8 * 1024 * 1024; i++) repos[`/other/${i}`] = many;
  const rest = 8 * 1024 * 1024 - text().length - 300;
  repos['/other/last'] = [mark({ path: 'y'.repeat(rest) })];
  expect(text().length).toBeLessThan(8 * 1024 * 1024);
  writeFileSync(file, text());
  const before = saved();
  const mine = open(person('nima'));
  const set = (over: object, on: boolean) =>
    mine.post({ type: 'review:setMark', root: repo, mark: mark(over), on });
  await set({ path: 'z'.repeat(900) }, true);
  await mine.sent();
  expect(mine.got).toContainEqual({ type: 'error', message: 'Could not save review marks.' });
  expect(saved() === before).toBe(true);
  await set({}, false);
  expect(saved().length).toBeLessThan(before.length);
  expect(saved()).not.toContain('"a.ts"');
});

it('never saves over review notes that make no sense, and says which file it is', async () => {
  const { open } = setup({ one: repo }, { ben: ['one'] });
  const file = path.join(repo, '.conduit', 'review-notes.json');
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, '{"version":1,"notes":[{"id":"ol');
  const mine = open(person('nima'));
  const named = { type: 'error', message: expect.stringContaining('review-notes.json') };
  await mine.post({ type: 'review:loadNotes', root: repo });
  await mine.sent();
  expect(mine.got).toContainEqual(named);
  mine.got.length = 0;
  await mine.post({ type: 'review:setNotes', root: repo, patch: { op: 'delete', id: 'x' } });
  await mine.sent();
  expect(mine.got).toContainEqual(named);
  expect(readFileSync(file, 'utf8')).toBe('{"version":1,"notes":[{"id":"ol');
});

it('shares pins across local windows, even a later one, without sending overlays to another device', async () => {
  setup({ one: base }, { guest: ['one'] });
  function window(who: Principal | 'local') {
    const snapshots: Record<string, AppSessionOverlay>[] = [];
    const client = host.open(
      who,
      async () => {},
      () => [],
      { repos: (sessions) => snapshots.push(sessions) },
    );
    return { ...client, snapshots, last: () => snapshots.at(-1)?.one };
  }
  const a = window('local'),
    b = window('local'),
    remote = window(person('guest'));
  const show = { type: 'visible', ids: ['one'] };
  try {
    await Promise.all([a, b, remote].map((c) => c.post(show)));
    await vi.waitFor(() => expect(a.last()?.repos?.map((r) => r.root)).toContain(secret), soon);
    await a.post({ type: 'repo:pin', sessionId: 'one', repoRoot: secret });
    await vi.waitFor(() => expect(b.last()?.pinnedRepoRoot).toBe(secret), soon);
    const c = window('local');
    try {
      await c.post(show);
      await vi.waitFor(() => expect(c.last()?.pinnedRepoRoot).toBe(secret), soon);
      await c.post({ type: 'repo:unpin', sessionId: 'one' });
      await vi.waitFor(() => expect(a.last()?.repoPinned).toBe(false), soon);
      expect(remote.snapshots).toEqual([]);
    } finally {
      c.close();
    }
  } finally {
    a.close();
    b.close();
    remote.close();
  }
}, 20000);

it('opens the local review controls even with no marks saved', async () => {
  const { open } = setup({ one: repo }, {});
  const client = open('local');
  try {
    await client.post({ type: 'visible', ids: ['one'] });
    await client.sent();
    expect(client.got).toContainEqual({ type: 'review:marks', repos: [], writeResults: true });
  } finally {
    client.close();
  }
});

it('retains browser and Desktop review edits in both windows and on disk', async () => {
  const { open } = setup({ one: repo }, {});
  const browser = open(person('nima', 'browser'));
  const desktop = open('local');
  for (const client of [browser, desktop]) {
    await client.post({ type: 'visible', ids: ['one'] });
    await client.post({ type: 'review:loadNotes', root: repo });
  }

  const browserMark = mark();
  const desktopMark = mark({ path: 'b.ts' });
  writeFileSync(path.join(repo, 'b.ts'), 'new\n');
  const notes = ['browser', 'desktop'].map((id) => ({
    id,
    path: 'a.ts',
    side: 'new' as const,
    line: 1,
    anchor: '0a1b2c3d',
    snippet: 'new',
    body: `${id} note`,
    createdAt: '2026-12-23T07:00:00.000Z',
  }));
  for (const [i, client] of [browser, desktop].entries()) {
    await client.post({
      type: 'review:setMark',
      root: repo,
      mark: [browserMark, desktopMark][i],
      on: true,
    });
    await client.post({
      type: 'review:setNotes',
      root: repo,
      patch: { op: 'add', note: notes[i] },
    });
  }
  await vi.waitFor(() => {
    for (const client of [browser, desktop]) {
      const marks = client.got.findLast((m) => m.type === 'review:marks');
      expect(marks?.repos.flatMap((r) => r.marks.map((m) => m.path)).sort()).toEqual([
        'a.ts',
        'b.ts',
      ]);
      const reply = client.got.findLast((m) => m.type === 'review:notes');
      expect(reply?.notes.map((n) => n.id).sort()).toEqual(['browser', 'desktop']);
    }
  }, soon);
  expect(saved()).toContain('a.ts');
  expect(saved()).toContain('b.ts');
  const noteFile = path.join(repo, '.conduit', 'review-notes.json');
  expect(readReviewNotesArtifact(readFileSync(noteFile, 'utf8')).notes).toEqual(
    expect.arrayContaining(notes),
  );
});

it.each(['nima', 'ben'])(
  'shows %s the changes of a project whose folder is a link',
  async (who) => {
    const link = path.join(base, 'link');
    symlinkSync(repo, link, 'junction');
    symlinkSync(secret, path.join(repo, 'way-out'), 'junction');
    writeFileSync(path.join(repo, '.env'), 'KEY=1');
    const { open } = setup({ one: link }, { ben: ['one'] });
    const client = open(person(who));
    await client.post({ type: 'visible', ids: ['one'] });
    await vi.waitFor(() => expect(client.names()).toContain('a.ts'), soon);
    await client.post({ type: 'readDiff', path: path.join(link, 'way-out', 'secret-name.ts') });
    await quiet();
    const answers = client.got.filter((m) => m.type === 'fileDiff');
    expect(answers).toMatchObject([{ doc: { head: '', work: '' } }]);
    if (who === 'ben') expect(client.names()).not.toContain('.env');
  },
  20_000,
);

it.each([
  ['refresh', 'ok'],
  ['refresh', 'failed'],
  ['watcher', 'ok'],
  ['watcher', 'failed'],
] as const)(
  'reads again after a %s event during a held %s read',
  async (trigger, outcome) => {
    vi.mocked(watch.watchDir).mockReturnValue({ close() {} });
    vi.mocked(watch.watchDirWhilePresent).mockReturnValue({ close() {} });
    const { open } = setup({ one: repo }, {});
    const mine = open('local');
    await mine.post({ type: 'visible', ids: ['one'] });
    await vi.waitFor(() => expect(mine.names()).toContain('a.ts'), soon);
    let release!: () => void;
    let read!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const entered = new Promise<void>((resolve) => {
      read = resolve;
    });
    const real = vi.mocked(readRepoChanges).getMockImplementation() ?? readRepoChanges;
    vi.mocked(readRepoChanges).mockImplementationOnce(async (...args) => {
      const gitDir = path.join(repo, '.git');
      const heldDir = path.join(base, 'held-git-dir');
      if (outcome === 'failed') renameSync(gitDir, heldDir);
      const previous = await real(...args).finally(() => {
        if (outcome === 'failed') renameSync(heldDir, gitDir);
      });
      read();
      await held;
      expect(previous.ok).toBe(outcome === 'ok');
      return previous;
    });
    const refresh = { type: 'repo:refresh', sessionId: 'one', root: repo };
    try {
      await mine.post(refresh);
      await entered;
      writeFileSync(path.join(repo, 'after-read.ts'), 'new');
      if (trigger === 'refresh') await mine.post(refresh);
      else {
        const call = vi.mocked(watch.watchDir).mock.calls.findLast(([dir]) => dir === repo);
        expect(call).toBeDefined();
        call?.[2]('rename', 'after-read.ts');
      }
    } finally {
      release();
    }
    await vi.waitFor(() => expect(mine.names()).toContain('after-read.ts'), soon);
  },
  20_000,
);
