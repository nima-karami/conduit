import { execFileSync } from 'node:child_process';
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { AccessCheck, Principal } from '@conduit/protocol/network/access';
import type { SessionView } from '@conduit/workspace/contracts/server-protocol';
import type { HostToWebview } from '@conduit/workspace/protocol';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { testTempDir } from '../../../test/helpers/temp-roots';
import { createHost } from './host';
import { hostDeps } from './host-deps.fake';
import { made } from './outbox';

const ben: Principal = { person: 'ben', device: 'phone', via: 'client' };
const own: Principal = { person: 'nima', device: 'phone', via: 'client' };
let base: string;
let repo: string;
let secret: string;
let host: ReturnType<typeof createHost>;
const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd });
beforeEach(() => {
  base = realpathSync.native(testTempDir('conduit-git-part-'));
  [repo, secret] = [path.join(base, 'shared'), path.join(base, 'unshared')];
  mkdirSync(path.join(base, 'profile'));
  for (const dir of [repo, secret]) {
    mkdirSync(dir);
    git(dir, 'init', '-q', '-b', 'main');
    writeFileSync(path.join(dir, 'a.ts'), 'old\n');
    git(dir, 'add', '.');
    git(dir, 'commit', '-qm', 'first');
    writeFileSync(path.join(dir, 'a.ts'), 'new\n');
  }
});
afterEach(() => host.close());

const view = (id: string, home: string): SessionView => ({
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
  lastLine: '',
  runtime: { generation: 1, spawn: 'live', reportedStatus: null, lastSize: null },
});

function setup() {
  let may: 'write' | 'view' | 'none' = 'write';
  const listeners = new Set<() => void>();
  const access: AccessCheck = {
    decide(who, action, on) {
      if (who.person === 'nima') return { ok: true, files: 'owner' };
      const mine = on.kind === 'session' && on.session === 'shared' && may !== 'none';
      const reads = action === 'view' || action === 'files.read';
      return mine && (may === 'write' || reads)
        ? { ok: true, files: 'filtered' }
        : { ok: false, error: 'no_access' };
    },
    apply: async () => ({ ok: true, value: undefined }),
    onChanged(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
  const sessions = [view('shared', repo), view('unshared', secret)];
  const read = vi.fn(() => ({ sessions, agents: [], projects: [] }));
  host = createHost({
    ...hostDeps(base),
    access,
    machine: () => 'm',
    sessions: {
      all: () => sessions.map(({ id }) => id),
      roots: (id) => sessions.flatMap((s) => (s.id === id ? [s.home] : [])),
      space: () => null,
    },
    shown: { read, onChanged: () => () => {} },
  });
  function open(who: Principal | 'local') {
    const got: HostToWebview[] = [];
    const client = host.open(who, async (m) => {
      const message = made(m);
      if (message) got.push(message);
    });
    const of = <T extends HostToWebview['type']>(type: T) =>
      got.filter((m): m is Extract<HostToWebview, { type: T }> => m.type === type);
    return { ...client, got, of };
  }
  function grant(next: typeof may) {
    may = next;
    for (const listener of [...listeners]) listener();
  }
  return { open, grant, read };
}
const soon = { timeout: 8000 };
const mark = (file: string) => ({ source: 's', path: file, contentHash: 'h', at: '2026-01-01' });

it('shows another person the repository, its changes and a diff of their session, and of no other', async () => {
  const { open } = setup();
  const phone = open(ben);
  await phone.post({ type: 'visible', ids: ['shared'] });
  await vi.waitFor(() => {
    expect(phone.of('state').at(-1)?.sessions).toMatchObject([
      { id: 'shared', activeRepoRoot: repo, repos: [{ root: repo }] },
    ]);
    const changes = phone.of('repoDelta').flatMap((m) => Object.values(m.repos));
    expect(JSON.stringify(changes)).toContain('a.ts');
  }, soon);
  await phone.post({ type: 'readDiff', path: path.join(repo, 'a.ts') });
  await phone.sent();
  expect(phone.of('fileDiff')).toMatchObject([{ doc: { path: path.join(repo, 'a.ts') } }]);
  await phone.post({ type: 'readDiff', path: path.join(secret, 'a.ts') });
  await phone.post({
    type: 'contentSearch',
    root: secret,
    sessionId: 'unshared',
    requestId: 1,
    query: { text: 'new' },
  });
  await phone.sent();
  expect(phone.of('fileDiff')[1]).toMatchObject({ doc: { head: '', work: '' } });
  for (const m of phone.of('contentSearchResults')) expect(m.results).toEqual([]);
  expect(JSON.stringify(phone.of('state'))).not.toContain('unshared');
});

it('changes a repository only for who may, and forgets it when access ends', async () => {
  const { open, grant } = setup();
  const phone = open(ben);
  const stage = { op: 'stageFile', root: repo, path: 'a.ts' };
  grant('view');
  expect(await phone.call('gitAction', [stage])).toMatchObject({ ok: false });
  grant('write');
  expect(await phone.call('gitAction', [stage])).toMatchObject({ ok: true });
  expect(git(repo, 'diff', '--cached', '--name-only').toString()).toBe('a.ts\n');
  await phone.post({ type: 'visible', ids: ['shared'] });
  await vi.waitFor(() => expect(phone.of('repoDelta')).not.toHaveLength(0), soon);
  grant('none');
  await phone.sent();
  expect(phone.of('state').at(-1)?.sessions).toEqual([]);
  const seen = phone.of('repoDelta').length;
  writeFileSync(path.join(repo, 'b.ts'), 'more');
  await new Promise((resolve) => setTimeout(resolve, 700));
  expect(phone.of('repoDelta')).toHaveLength(seen);
});

it('tells everyone who may see a repository about a review mark, and nobody else', async () => {
  const { open } = setup();
  const [phone, mine, desktop] = [open(ben), open(own), open('local')];
  for (const client of [phone, mine, desktop]) await client.post({ type: 'visible', ids: [] });
  await mine.post({ type: 'review:setMark', root: repo, mark: mark('a.ts'), on: true });
  await mine.post({ type: 'review:setMark', root: secret, mark: mark('a.ts'), on: true });
  // Each says only what changed, and the app puts them together.
  const roots = (client: typeof phone) => [
    ...new Set(client.of('review:marks').flatMap((m) => m.repos.map((r) => r.root))),
  ];
  await vi.waitFor(() => {
    expect(roots(phone)).toEqual([repo]);
    expect(roots(mine)).toEqual([repo, secret]);
    expect(roots(desktop)).toEqual([repo, secret]);
  }, soon);
  await desktop.post({ type: 'review:setMark', root: repo, mark: mark('.env'), on: true });
  await desktop.post({ type: 'review:setMark', root: repo, mark: mark('b.ts'), on: true });
  const told = (client: typeof phone) => JSON.stringify(client.of('review:marks'));
  await vi.waitFor(() => {
    for (const client of [phone, mine, desktop]) expect(told(client)).toContain('b.ts');
  }, soon);
  expect(told(desktop)).toContain('.env');
  for (const client of [phone, mine]) expect(told(client)).not.toContain('.env');
  const later = open(ben);
  await later.post({ type: 'visible', ids: [] });
  await later.sent();
  expect(roots(later)).toEqual([repo]);
});

it('keeps the repository one device pinned to itself', async () => {
  const { open } = setup();
  const [phone, mine] = [open(ben), open(own)];
  for (const client of [phone, mine]) await client.post({ type: 'visible', ids: ['shared'] });
  const last = (client: typeof phone) => client.of('state').at(-1)?.sessions[0];
  await vi.waitFor(() => {
    for (const client of [phone, mine]) expect(last(client)?.repos).toHaveLength(1);
  }, soon);
  await phone.post({ type: 'repo:pin', sessionId: 'shared', repoRoot: repo });
  await vi.waitFor(() => expect(last(phone)?.repoPinned).toBe(true), soon);
  expect(last(mine)?.repoPinned).toBe(false);
});

it('looks through no repository for a client that asked for nothing of it', async () => {
  const { open, read } = setup();
  const desktop = open('local');
  await desktop.post({ type: 'readFile', path: path.join(repo, 'a.ts') });
  expect(read).not.toHaveBeenCalled();
});
