import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as git from '@conduit/git/git-exec';
import { createUnfinishedMoves } from '@conduit/workspace/workbench/unfinished-moves';
import { expect, it, vi } from 'vitest';
import { testTempDir } from '../../../../test/helpers/temp-roots';
import { fakeConfigDeps } from '../config/config-deps.fake';
import { createConfigService } from '../config/config-service';
import { createLinksReplaced } from '../config/links-replaced';
import { createHost } from '../host';
import { made } from '../outbox';
import { createPreviewTokens } from '../preview/confine';
import { guardFixture } from './guard-fixture.fake';

vi.mock('node:child_process', { spy: true });
it('refuses unguarded commands, including deferred work and static overrides, only in remote requests', async () => {
  const cwd = testTempDir('git-scope-');
  const command = () => git.runGit(['--version'], { cwd });
  const [remote, local] = await Promise.all([
    git.withRemoteGitRequest(async () => {
      await new Promise((resolve) => setImmediate(resolve));
      return [
        await command(),
        await git.withGitEnv({}, command),
        await git.withGitEnv(async () => ({}), command),
      ];
    }),
    command(),
  ]);
  expect(local.ok).toBe(true);
  expect(remote.map((r) => r.ok)).toEqual([false, false, false]);
});

it.each(['filtered', 'owner'] as const)(
  'guards readDir and refuses unguarded calls for %s',
  async (files) => {
    const base = testTempDir('directory-'),
      root = join(base, 'repo'),
      folder = join(root, 'sub');
    mkdirSync(folder, { recursive: true });
    await git.runGit(['init', '-q'], { cwd: root });
    writeFileSync(join(folder, '.gitignore'), 'ignored.txt\n');
    writeFileSync(join(folder, 'ignored.txt'), '');
    const marker = guardFixture(root);
    const no = async () => ({ ok: false as const, error: 'denied' as const });
    const calls: boolean[] = [];
    const host = createHost({
      access: {
        decide: () => ({ ok: true, files }),
        apply: async () => ({ ok: true, value: undefined }),
        onChanged: () => () => {},
      },
      machine: () => 'machine',
      person: async () => null,
      sessions: { all: () => ['s'], roots: () => [root], space: () => null },
      shown: {
        read: () => ({ sessions: [], agents: [], projects: [] }),
        onChanged: () => () => {},
      },
      userData: join(base, 'profile'),
      folders: () => ({
        list: no,
        recent: no,
        details: no,
        search: no,
        create: no,
        async cancelSearch() {},
      }),
      trash: async () => {
        calls.push((await git.runGit(['--version'], { cwd: root })).ok);
      },
      suspect: () => {},
      editSession: async () => ({ ok: true }),
      projectOfSpace: async () => null,
      answerAsk: async () => true,
      askTargets: () => [],
      moves: createUnfinishedMoves(join(base, 'unfinished-moves')),
      library: null,
      tokens: createPreviewTokens(Buffer.alloc(32, 1)),
      mcpState: null,
      permissions: { run: vi.fn(), subscribe: () => () => {} },
      config: createConfigService(fakeConfigDeps().deps),
      links: createLinksReplaced(join(base, 'links.json')),
      log: { info: vi.fn() },
    });
    const messages: unknown[] = [];
    const client = host.open({ person: 'p', device: 'other', via: 'client' }, async (m) => {
      messages.push(made(m));
    });
    try {
      vi.mocked(execFile).mockClear();
      await client.post({ type: 'readDir', path: folder }, files);
      await client.sent();
      expect(messages).toContainEqual(
        expect.objectContaining({
          type: 'dirEntries',
          entries: expect.arrayContaining([
            expect.objectContaining({ name: 'ignored.txt', ignored: true }),
          ]),
        }),
      );
      const check = vi
        .mocked(execFile)
        .mock.calls.find(([, args]) => Array.isArray(args) && args.includes('check-ignore'));
      expect(check?.[1]).toEqual(
        expect.arrayContaining(['core.fsmonitor=false', 'core.hooksPath=/dev/null']),
      );
      expect(existsSync(marker)).toBe(false);
      await client.call('fsMutate', [{ op: 'remove', path: join(folder, 'ignored.txt') }], files);
      expect(calls).toEqual([false]);
    } finally {
      client.close();
    }
  },
);

it('clears inherited authorization and requires hooks to be disabled independently of fsmonitor', async () => {
  const cwd = testTempDir('scope-');
  const run = () => git.runGit(['--version'], { cwd });
  const env = {
    GIT_DIR: cwd,
    GIT_COMMON_DIR: cwd,
    GIT_WORK_TREE: cwd,
    GIT_CONFIG_COUNT: '2',
    GIT_CONFIG_KEY_0: 'core.fsmonitor',
    GIT_CONFIG_VALUE_0: 'false',
    GIT_CONFIG_KEY_1: 'core.hooksPath',
    GIT_CONFIG_VALUE_1: '/dev/null',
  };
  await git.withGitEnv(
    async () => env,
    async () => {
      expect((await run()).ok).toBe(true);
      expect((await git.withRemoteGitRequest(run)).ok).toBe(false);
    },
  );
  expect(
    (
      await git.withRemoteGitRequest(() =>
        git.withGitEnv(async () => ({ ...env, GIT_CONFIG_COUNT: '1' }), run),
      )
    ).ok,
  ).toBe(false);
});
