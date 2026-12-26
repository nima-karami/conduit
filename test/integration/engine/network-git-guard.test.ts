import * as fs from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import '../../helpers/clean-git-env';
import {
  createRepoLocator,
  deniedBlobIds,
  locate,
} from '../../../apps/engine/network/remote-operations/git-guard';
import { runGit } from '../../../packages/git/git-exec';
import { silentPipe, withoutWaiting } from '../../helpers/silent-pipe';

let root: string;
let proj: string;

/** Commits through the same runner the app uses, with an identity so no global config is needed. */
async function git(cwd: string, ...args: string[]): Promise<string> {
  const r = await runGit(
    ['-c', 'user.name=test', '-c', 'user.email=test@example.invalid', ...args],
    {
      cwd,
    },
  );
  if (!r.ok) throw new Error(`git ${args.join(' ')} failed: ${r.stderr}`);
  return r.stdout.trim();
}

async function initRepo(dir: string, message = 'init'): Promise<void> {
  await git(dir, 'init', '-q');
  await git(dir, 'add', '.');
  await git(dir, 'commit', '-q', '-m', message);
}

beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(tmpdir(), 'git-guard-')));
  proj = path.join(root, 'proj');
  fs.mkdirSync(proj);
  fs.writeFileSync(path.join(proj, 'a.txt'), 'hello\n');
  fs.writeFileSync(path.join(proj, '.env'), 'TOKEN=1\n');
  fs.mkdirSync(path.join(proj, '.ssh'));
  fs.writeFileSync(path.join(proj, '.ssh', 'id'), 'key\n');
  fs.writeFileSync(path.join(root, 'outside.txt'), 'secret\n');
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

const locator = createRepoLocator();
const check = (refuse: (reason: string) => void = () => {}) =>
  locate(locator, refuse, proj, [proj]);
it('checks the repository top again after a configuration change', async () => {
  await initRepo(proj);
  expect((await check()).kind).toBe('repo');
  await git(proj, 'config', 'core.worktree', root);
  expect((await check()).kind).toBe('refused');
});
it('identifies denied index blobs independently of their display name', async () => {
  await initRepo(proj);
  const denied = await git(proj, 'rev-parse', 'HEAD:.env');
  const visible = await git(proj, 'rev-parse', 'HEAD:a.txt');
  expect(await deniedBlobIds(proj, new Set([visible, denied]))).toEqual(new Set([denied]));
});
it('a .git file pointing outside the roots is refused by the locator', async () => {
  const secret = path.join(root, 'secret');
  fs.mkdirSync(secret);
  fs.writeFileSync(path.join(secret, 's.txt'), 'TOPSECRET\n');
  await initRepo(secret, 'secret commit');
  fs.writeFileSync(path.join(proj, '.git'), `gitdir: ${path.join(secret, '.git')}\n`);
  expect((await check()).kind).toBe('refused');
});
it('a real git worktree whose common dir is outside is still served', async () => {
  const main = path.join(root, 'main');
  fs.mkdirSync(main);
  fs.writeFileSync(path.join(main, 'm.txt'), 'main\n');
  await initRepo(main, 'main commit');
  // The session folder becomes a linked worktree of a repo that lives outside the session.
  fs.rmSync(proj, { recursive: true, force: true });
  await git(main, 'worktree', 'add', '-q', proj, '-b', 'wt');
  expect((await check()).kind).toBe('repo');
});
it.skipIf(process.platform === 'win32')(
  'never waits for a pipe where git points back',
  async () => {
    const main = path.join(root, 'main');
    fs.mkdirSync(main);
    fs.writeFileSync(path.join(main, 'm.txt'), 'main\n');
    await initRepo(main, 'main commit');
    fs.rmSync(proj, { recursive: true, force: true });
    await git(main, 'worktree', 'add', '-q', proj, '-b', 'wt');
    const back = path.join(main, '.git', 'worktrees', 'proj', 'gitdir');
    fs.rmSync(back);
    silentPipe(back);
    const answer = await withoutWaiting(() => check().catch(() => ({ kind: 'failed' })));
    expect(answer.kind).not.toBe('repo');
  },
);
describe('a git dir inside the session that reaches outside through its contents', () => {
  let secret: string;

  beforeEach(async () => {
    secret = path.join(root, 'secret');
    fs.mkdirSync(secret);
    fs.writeFileSync(path.join(secret, 's.txt'), 'TOPSECRET\n');
    await initRepo(secret, 'secret commit');

    await initRepo(proj);
  });

  async function expectRefused() {
    const reasons: string[] = [];
    expect((await check((reason) => reasons.push(reason))).kind).toBe('refused');
    expect(reasons).toEqual(['git_dir_outside']);
  }
  it('objects symlinked to an outside repo is refused', async () => {
    const objects = path.join(proj, '.git', 'objects');
    fs.rmSync(objects, { recursive: true, force: true });
    fs.symlinkSync(path.join(secret, '.git', 'objects'), objects);
    await expectRefused();
  });

  it('a loose object symlinked to an outside one is refused', async () => {
    const from = path.join(secret, '.git', 'objects');
    for (const dir of fs.readdirSync(from).filter((d) => /^[0-9a-f]{2}$/.test(d))) {
      fs.mkdirSync(path.join(proj, '.git', 'objects', dir), { recursive: true });
      for (const file of fs.readdirSync(path.join(from, dir))) {
        const link = path.join(proj, '.git', 'objects', dir, file);
        if (!fs.existsSync(link)) fs.symlinkSync(path.join(from, dir, file), link);
      }
    }
    await expectRefused();
  });

  it('an alternates file naming an outside object store is refused', async () => {
    fs.writeFileSync(
      path.join(proj, '.git', 'objects', 'info', 'alternates'),
      `${path.join(secret, '.git', 'objects')}\n`,
    );
    await expectRefused();
  });

  it('a dangling symlink in the git dir is refused', async () => {
    fs.symlinkSync(path.join(root, 'not-yet'), path.join(proj, '.git', 'later'));
    await expectRefused();
  });

  it('a symlink that stays inside the session is still served', async () => {
    fs.symlinkSync(path.join(proj, 'a.txt'), path.join(proj, '.git', 'inside-link'));
    expect((await check()).kind).toBe('repo');
  });
  it('an alternates file written after a clean read, with its folder mtime set back, is refused', async () => {
    expect((await check()).kind).toBe('repo');
    const info = path.join(proj, '.git', 'objects', 'info');
    const before = fs.statSync(info);
    fs.writeFileSync(path.join(info, 'alternates'), `${path.join(secret, '.git', 'objects')}\n`);
    // A writer can put the folder's mtime back; nothing may trust it to skip the check.
    fs.utimesSync(info, before.atime, before.mtime);
    await expectRefused();
  });
  it('a link planted in an existing objects folder after a clean read is refused', async () => {
    expect((await check()).kind).toBe('repo');
    const objects = path.join(proj, '.git', 'objects');
    const existing = fs.readdirSync(objects).find((d) => /^[0-9a-f]{2}$/.test(d));
    if (existing === undefined) throw new Error('no loose object folder');
    const folder = path.join(objects, existing);
    const before = fs.statSync(folder);
    fs.symlinkSync(path.join(root, 'outside.txt'), path.join(folder, 'zz-planted'));
    fs.utimesSync(folder, before.atime, before.mtime);
    await expectRefused();
  });
});
