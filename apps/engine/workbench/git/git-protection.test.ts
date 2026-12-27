import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runGitBin } from '@conduit/git/git-exec';
import { gitWriteDenied, isEnginePathDenied } from '@conduit/workspace/network/fs-deny';
import type { HostToWebview } from '@conduit/workspace/protocol';
import { createUnfinishedMoves } from '@conduit/workspace/workbench/unfinished-moves';
import { afterEach, expect, it, vi } from 'vitest';
import { testTempDir } from '../../../../test/helpers/temp-roots';
import { neutralEnv, readNeutralEnv } from '../../network/remote-operations/git-neutral';
import { createWindowFiles } from '../files/window-files';
import { remoteReach, secretsOf } from '../reach';
import { repository } from './repository';

vi.mock('node:child_process', { spy: true });

afterEach(() => vi.unstubAllEnvs());
async function setup() {
  const home = testTempDir('shared-home-');
  const top = join(home, 'project');
  const other = testTempDir('other-root-');
  vi.stubEnv('HOME', home);
  vi.stubEnv('XDG_CONFIG_HOME', join(home, 'config'));
  vi.stubEnv('GIT_CONFIG_GLOBAL', undefined);
  vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1');
  mkdirSync(top);
  expect((await runGitBin('git', ['init', '-q'], { cwd: top })).ok).toBe(true);
  const gitDir = join(top, '.git');
  return { home, top, other, repo: { top, gitDir, commonDir: gitDir } };
}

it('allows a shared home with global config and nested includes', async () => {
  const { home, repo } = await setup();
  mkdirSync(join(home, 'config', 'git'), { recursive: true });
  writeFileSync(join(home, 'config', 'git', 'config'), '[example]\n value = 1\n');
  writeFileSync(join(home, '.gitconfig'), '[include]\n path = settings\n');
  writeFileSync(join(home, 'settings'), '[include]\n path = deeper\n');
  writeFileSync(join(home, 'deeper'), '[example]\n value = 2\n');
  expect(await readNeutralEnv(repo, [home])).toMatchObject({ ok: true });
  vi.stubEnv('GIT_CONFIG_GLOBAL', join(home, 'settings'));
  expect(await readNeutralEnv(repo, [home])).toMatchObject({ ok: true });
});

it('accepts linked worktrees with a bare common directory beside them', async () => {
  const { home, top } = await setup();
  const tree = join(home, 'linked');
  async function git(cwd: string, ...args: string[]) {
    const r = await runGitBin(
      'git',
      ['-c', 'user.name=test', '-c', 'user.email=test@example.invalid', ...args],
      { cwd },
    );
    expect(r.ok, r.stderr).toBe(true);
  }
  const seed = join(home, 'metadata');
  await git(top, 'commit', '--allow-empty', '-qm', 'seed');
  await git(home, 'clone', '--bare', '-q', top, seed);
  await git(seed, '--git-dir', seed, 'worktree', 'add', '--detach', tree);
  const denies = await gitWriteDenied();
  expect(denies(seed)).toBe(true);
  expect(denies(join(seed, 'config'))).toBe(true);
  expect(denies(join(seed, 'worktrees', 'linked', 'config.worktree'))).toBe(true);
  expect(denies(join(tree, 'ordinary'))).toBe(false);
  expect(
    await repository({ owner: false, roots: () => [home], allow: () => true, emit: vi.fn() }, tree),
  ).toMatchObject({ kind: 'repo' });
});

it('checks an origin in another shared root even when the current session cannot see that root', async () => {
  const { other, top } = await setup();
  const file = join(other, 'system-settings');
  writeFileSync(file, '[example]\n value = 1\n');
  vi.stubEnv('GIT_CONFIG_NOSYSTEM', undefined);
  vi.stubEnv('GIT_CONFIG_SYSTEM', file);
  const emit = vi.fn();
  const result = await repository(
    { owner: false, roots: (id) => (id ? [top] : [top, other]), allow: () => true, emit },
    top,
    'one',
  );
  expect(result.kind).toBe('config');
  expect(emit).toHaveBeenCalledWith({
    type: 'error',
    message: expect.stringContaining('system-settings'),
  });
});

it('refuses a shared intermediate link between an outside include and its outside target', async () => {
  const { other, repo } = await setup();
  writeFileSync(join(other, 'target'), '[example]\n value = 1\n');
  symlinkSync(join(other, 'target'), join(repo.top, 'middle'));
  symlinkSync(join(repo.top, 'middle'), join(other, 'start'));
  writeFileSync(
    join(repo.gitDir, 'config'),
    `\n[include]\n path = "${join(other, 'start').replaceAll('\\', '/')}"\n`,
    { flag: 'a' },
  );
  expect(await readNeutralEnv(repo)).toMatchObject({ ok: false, reason: 'shared_config' });
});

it('turns off configured hooks for both reads and writes', async () => {
  const { repo } = await setup();
  const result = neutralEnv(repo, ['hook.check.style.command', 'hook.check.style.event']);
  if (!result.ok) throw Error('expected environment');
  for (const env of [result.env, result.writeEnv]) {
    const keys = Array.from({ length: Number(env.GIT_CONFIG_COUNT) }, (_, i) => [
      env[`GIT_CONFIG_KEY_${i}`],
      env[`GIT_CONFIG_VALUE_${i}`],
    ]);
    expect(keys).toContainEqual(['hook.check.style.enabled', 'false']);
  }
});

it.each(['owner', 'filtered'] as const)(
  'keeps Git settings readable but prevents changes from a remote %s',
  async (files) => {
    const { home, top } = await setup();
    const dir = join(home, 'settings');
    mkdirSync(dir);
    const file = join(dir, 'values');
    const contents = '[example]\n value = old\n';
    writeFileSync(file, contents);
    writeFileSync(
      join(home, '.gitconfig'),
      '[include]\n path = settings/values\n path = "reserved (1)"\n',
    );
    const reserved = join(home, 'reserved');
    writeFileSync(reserved, 'taken');
    const link = join(top, 'alias');
    symlinkSync(file, link);
    const incoming = join(top, 'incoming');
    writeFileSync(incoming, 'new');
    const roots = () => [home];
    const sent: HostToWebview[] = [];
    const remote = createWindowFiles({
      roots,
      emit: (m) => sent.push(m),
      trash: vi.fn(),
      moves: createUnfinishedMoves(join(top, 'unfinished-moves')),
      deleting: join(top, 'deleting'),
      ignored: { names: async () => new Set(), below: async () => new Set() },
      watch: () => ({ set: vi.fn(), close: vi.fn() }),
    });
    const reach = remoteReach({ roots, files, isSecret: secretsOf(join(home, 'profile')) });
    const calls = remote.calls(reach);
    try {
      await remote.post({ type: 'readFile', path: file }, reach);
      expect(sent.at(-1)).toMatchObject({ doc: { content: contents } });
      expect(
        await calls.writeFile(file, 'new', {
          expected: createHash('sha256').update(contents).digest('hex'),
        }),
      ).toMatchObject({
        ok: false,
      });
      expect(
        await calls.writeFile(link, 'new', {
          expected: createHash('sha256').update(contents).digest('hex'),
        }),
      ).toMatchObject({
        ok: false,
      });
      expect(
        await calls.writeFile(join(home, '.GITCONFIG'), 'new', { expected: null }),
      ).toMatchObject({ ok: false });
      expect(await calls.fsMutate({ op: 'rename', from: incoming, to: file })).toMatchObject({
        ok: false,
        error: expect.stringMatching(/access/),
      });
      expect(
        await calls.upload({
          id: 'up',
          name: 'values',
          folder: dir,
          base64: 'eA==',
          last: true,
          onConflict: 'overwrite',
        }),
      ).toMatchObject({ ok: false });
      expect(await calls.fsMove(incoming, file, { onConflict: 'replace' })).toMatchObject({
        ok: false,
      });
      expect(await calls.fsMove(dir, join(home, 'moved'))).toMatchObject({ ok: false });
      expect(await calls.fsCopy(incoming, reserved, { onConflict: 'rename' })).toMatchObject({
        ok: false,
      });
      expect(
        await calls.upload({
          id: 'copy',
          name: 'reserved',
          folder: home,
          base64: 'eA==',
          last: true,
          onConflict: 'rename',
        }),
      ).toMatchObject({ ok: false });
      expect(readFileSync(file, 'utf8')).toBe(contents);
      expect(await calls.writeFile(join(top, 'ordinary'), 'ok', { expected: null })).toMatchObject({
        ok: true,
      });
    } finally {
      await remote.close();
    }
  },
);

async function remoteHome(files: 'owner' | 'filtered' = 'filtered') {
  const { home, top } = await setup();
  const roots = () => [home];
  const emit = vi.fn();
  const remote = createWindowFiles({
    roots,
    emit,
    moves: createUnfinishedMoves(join(top, 'unfinished-moves')),
    deleting: join(top, 'deleting'),
    trash: vi.fn(),
    ignored: { names: async () => new Set(), below: async () => new Set() },
    watch: () => ({ set: vi.fn(), close: vi.fn() }),
  });
  const reach = remoteReach({ roots, files, isSecret: secretsOf(join(home, 'profile')) });
  return { home, top, remote, emit, calls: remote.calls(reach), reach };
}

it.each(['HEAD', 'objects', 'refs'])(
  'refuses %s as the last piece even through a link',
  async (last) => {
    const { home, calls, remote } = await remoteHome();
    try {
      const dir = join(home, 'pics');
      mkdirSync(dir);
      const alias = join(home, 'alias');
      symlinkSync(dir, alias, 'dir');
      for (const name of ['HEAD', 'objects', 'refs'])
        if (name !== last) {
          if (name === 'HEAD') writeFileSync(join(dir, name), '');
          else mkdirSync(join(dir, name));
        }
      const to = join(alias, last);
      const from = join(home, 'incoming');
      if (last === 'HEAD') writeFileSync(from, '');
      else mkdirSync(from);
      const denied = { ok: false, error: expect.stringMatching(/access/) };
      expect(await calls.fsCopy(from, to)).toMatchObject(denied);
      expect(await calls.fsMove(from, to)).toMatchObject(denied);
      expect(await calls.fsMutate({ op: 'rename', from, to })).toMatchObject(denied);
      expect(
        await calls.fsMutate({
          op: last === 'HEAD' ? 'createFile' : 'createDir',
          path: join(dir, last),
        }),
      ).toMatchObject(denied);
      if (last === 'HEAD') {
        expect(await calls.writeFile(to, '', { expected: null })).toMatchObject(denied);
        expect(
          await calls.upload({
            id: 'one',
            name: last,
            folder: alias,
            base64: 'eA==',
            last: true,
            onConflict: 'refuse',
          }),
        ).toMatchObject(denied);
      } else expect((await gitWriteDenied())(join(to, 'child'))).toBe(true);
    } finally {
      await remote.close();
    }
  },
);

it('only requires an explicit bare directory when Git discovers one', async () => {
  const { home } = await setup();
  expect((await runGitBin('git', ['init', '--bare', '-q'], { cwd: home })).ok).toBe(true);
  expect((await runGitBin('git', ['rev-parse', '--git-dir'], { cwd: home })).ok).toBe(false);
  expect(
    (await runGitBin('git', ['--git-dir', home, 'rev-parse', '--git-dir'], { cwd: home })).ok,
  ).toBe(true);
});

it('warns once and keeps known protections when a settings file is broken', async () => {
  const { home, top, remote, emit, calls } = await remoteHome('owner');
  try {
    writeFileSync(join(home, '.gitconfig'), '[');
    for (const name of ['one', 'two'])
      expect(await calls.writeFile(join(home, name), 'text', { expected: null })).toMatchObject({
        ok: true,
      });
    expect(
      emit.mock.calls.filter(([m]) => m.type === 'error' && /Git/.test(m.message)),
    ).toHaveLength(1);
    for (const file of [
      join(home, '.gitconfig'),
      join(home, 'config', 'git', 'config', 'child'),
      join(top, '.git', 'name'),
    ])
      expect(await calls.writeFile(file, 'text', { expected: null })).toMatchObject({
        ok: false,
        error: expect.stringMatching(/access/),
      });
  } finally {
    await remote.close();
  }
});

it('lets a remote owner rename and delete a project as a whole', async () => {
  const { home, top, remote, calls } = await remoteHome('owner');
  try {
    const to = join(home, 'moved');
    expect(await calls.fsMutate({ op: 'rename', from: top, to })).toMatchObject({ ok: true });
    expect(await calls.fsMutate({ op: 'removePermanent', path: join(to, '.git') })).toMatchObject({
      ok: false,
    });
    expect(await calls.fsMutate({ op: 'removePermanent', path: to })).toMatchObject({ ok: true });
  } finally {
    await remote.close();
  }
});

it('checks settings in a staged tree and a protected link name before following it', async () => {
  const { home, reach, remote } = await remoteHome('owner');
  try {
    const dir = join(home, 'folder');
    const link = join(home, 'alias');
    mkdirSync(dir);
    writeFileSync(join(dir, 'file'), '');
    symlinkSync(join(dir, 'file'), link);
    writeFileSync(join(home, '.gitconfig'), '[include]\n path = alias\n');
    expect((await gitWriteDenied())(link)).toBe(true);
    writeFileSync(join(home, '.gitconfig'), '');
    const staged = join(home, 'staged');
    mkdirSync(staged);
    symlinkSync(join(dir, 'file'), join(staged, '.git'));
    expect(await reach.takes(dir, 50, staged)).toBe('no');
    const bare = join(dir, 'nested');
    mkdirSync(bare);
    mkdirSync(join(bare, 'objects'));
    mkdirSync(join(bare, 'refs'));
    writeFileSync(join(bare, 'HEAD'), '');
    expect(await reach.takes(dir, 50)).toBe('no');
  } finally {
    await remote.close();
  }
});

it('does not admit all three pieces when requests arrive together', async () => {
  const { home, calls, remote } = await remoteHome();
  try {
    const replies = await Promise.all(
      ['HEAD', 'objects', 'refs'].map((name) =>
        calls.fsMutate({
          op: name === 'HEAD' ? 'createFile' : 'createDir',
          path: join(home, name),
        }),
      ),
    );
    expect(replies.some((r) => !r.ok)).toBe(true);
  } finally {
    await remote.close();
  }
});

it('protects absent global includes and link names without changing file visibility', async () => {
  const { home, top, other } = await setup();
  const settings = join(home, 'settings');
  mkdirSync(settings);
  const included = join(settings, 'common');
  const alias = join(other, 'alias');
  symlinkSync(included, alias);
  writeFileSync(included, '[includeIf "gitdir:never/"]\n path = later\n');
  const global = join(home, 'alternate');
  writeFileSync(global, `[include]\n path = "${alias.replaceAll('\\', '/')}"\n`);
  vi.stubEnv('GIT_CONFIG_GLOBAL', global);
  const deny = await gitWriteDenied();
  for (const file of [
    join(home, '.gitconfig'),
    join(home, 'config', 'git', 'config'),
    global,
    settings,
    included,
    alias,
    join(other, 'later'),
    join(other, 'LATER'),
  ]) {
    expect(deny(file), file).toBe(true);
    expect(isEnginePathDenied(file)).toBe(false);
  }
  expect(deny(join(top, '.gitconfig'))).toBe(false);
  expect(deny(join(settings, 'ordinary'))).toBe(false);
});

it('reports an unreadable Git configuration as a failed check during discovery and a later command', async () => {
  const { top } = await setup();
  const exec = await import('@conduit/git/git-exec');
  const { withRemoteGit } = await import('./repository');
  const emit = vi.fn();
  const scope = { owner: false, roots: () => [top], allow: () => true, emit };
  const found = await repository(scope, top);
  if (found.kind !== 'repo') throw Error('Missing repo');
  const run = exec.runGit;
  const spy = vi.spyOn(exec, 'runGit').mockImplementation(async (args, opts) => {
    const result = await run(args, opts);
    return args[0] === 'config' ? { ...result, ok: false, timedOut: true } : result;
  });
  try {
    expect((await repository(scope, top)).kind).toBe('config');
    const result = await withRemoteGit(
      scope,
      found.env,
      () => true,
      () => runGitBin('git', ['status'], { cwd: top }),
    );
    expect(result.ok).toBe(false);
    expect(emit.mock.calls).toHaveLength(2);
    for (const [m] of emit.mock.calls) expect(m.message).toMatch(/could not read.*try again/i);
  } finally {
    spy.mockRestore();
  }
});

it.each(['cancel', 'access', 'already cancelled'])(
  'does not start Git after %s at the configuration check',
  async (reason) => {
    const { top } = await setup();
    const exec = await import('@conduit/git/git-exec');
    const { withRemoteGit } = await import('./repository');
    const scope = { owner: false, roots: () => [top], allow: () => true, emit: vi.fn() };
    const found = await repository(scope, top);
    if (found.kind !== 'repo') throw Error('Missing repo');
    const controller = new AbortController();
    if (reason === 'already cancelled') controller.abort();
    let allowed = true;
    const run = exec.runGit;
    const spy = vi.spyOn(exec, 'runGit').mockImplementation(async (args, opts) => {
      const result = await run(args, opts);
      if (reason === 'access') allowed = false;
      else controller.abort();
      return result;
    });
    const child = await import('node:child_process');
    const spawn = vi.mocked(child.execFile).mockClear();
    try {
      const result = await withRemoteGit(
        scope,
        found.env,
        () => allowed,
        () => runGitBin('git', ['status'], { cwd: top, signal: controller.signal }),
      );
      expect(result.ok).toBe(false);
      expect(spy).toHaveBeenCalledTimes(reason === 'already cancelled' ? 0 : 1);
      expect(
        spawn.mock.calls.some(([, args]) => Array.isArray(args) && args.includes('status')),
      ).toBe(false);
    } finally {
      spy.mockRestore();
    }
  },
);
