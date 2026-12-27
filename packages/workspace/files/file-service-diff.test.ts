import fs, { mkdirSync, rmSync, symlinkSync, truncateSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { testTempDir } from '../../../test/helpers/temp-roots';
import { runGit } from '../../git/git-exec';
import { createGitShow } from '../source-control/git-show';
import { readDiff, readDiffReply } from './file-service';

const MB = 1024 * 1024;

describe('readDiff oversize cap', () => {
  it('refuses a >25MB work-side image without reading it', async () => {
    const dir = testTempDir('rd-');
    const p = join(dir, 'huge.png');
    writeFileSync(p, '');
    truncateSync(p, 26 * MB);
    const read = vi.spyOn(fs.promises, 'readFile');
    try {
      const dto = await readDiff(
        p,
        async () => '',
        async () => null,
      );
      expect(dto.image?.overCap).toBe(true);
      expect(dto.binary).toBe(true);
      expect(read).not.toHaveBeenCalledWith(p);
    } finally {
      read.mockRestore();
    }
  });

  it('marks a >2MB working file oversize instead of shipping its content', async () => {
    const dir = testTempDir('rd-');
    const p = join(dir, 'big.txt');
    writeFileSync(p, 'x'.repeat(2 * MB + 10));
    const dto = await readDiff(
      p,
      async () => '',
      async () => null,
    );
    expect(dto.oversize?.bytes).toBeGreaterThan(2 * MB);
    expect(dto.work).toBe('');
    expect(dto.head).toBe('');
  });

  it('marks oversize when the HEAD side exceeds the cap (a file that shrank)', async () => {
    const dir = testTempDir('rd-');
    const p = join(dir, 'small.txt');
    writeFileSync(p, 'now tiny\n');
    const hugeHead = 'y'.repeat(2 * MB + 10);
    const dto = await readDiff(
      p,
      async () => hugeHead,
      async () => null,
    );
    expect(dto.oversize?.bytes).toBeGreaterThan(2 * MB);
  });

  it('leaves a normal small file un-flagged', async () => {
    const dir = testTempDir('rd-');
    const p = join(dir, 'ok.txt');
    writeFileSync(p, 'line1\nline2\n');
    const dto = await readDiff(
      p,
      async () => 'line1\n',
      async () => null,
    );
    expect(dto.oversize).toBeUndefined();
    expect(dto.work).toContain('line2');
  });
});

describe('readDiffReply', () => {
  it('maps a thrown read to an error DTO', async () => {
    const dto = await readDiffReply(
      '/r/a.ts',
      () => {
        throw new Error('boom');
      },
      undefined,
      {},
    );
    expect(dto).toEqual({ path: '/r/a.ts', head: '', work: '', binary: false, error: 'boom' });
  });

  it('passes a normal read through', async () => {
    const dir = testTempDir('rd-');
    const p = join(dir, 'ok.txt');
    writeFileSync(p, 'line1\nline2\n');
    const gitShow = async () => 'line1\n';
    const scope = { base: 'index' as const, side: 'worktree' as const };
    expect(await readDiffReply(p, gitShow, undefined, scope)).toEqual(
      await readDiff(p, gitShow, undefined, scope),
    );
  });

  it.each(['index', 'worktree'] as const)(
    'reports a failed image blob read as an error (side=%s)',
    async (side) => {
      const dto = await readDiffReply(
        '/fixture/image.png',
        async () => '',
        async (_path, ref) => {
          if (ref === (side === 'index' ? 'index' : 'head'))
            throw new Error('image blob timed out');
          return null;
        },
        { side },
      );
      expect(dto.error).toBe('image blob timed out');
    },
  );
});

describe('file diffs with real Git', () => {
  const git = async (cwd: string, ...args: string[]) => {
    const result = await runGit(args, { cwd });
    expect(result.ok, `${args.join(' ')}: ${result.stderr}`).toBe(true);
  };

  const commitBase = async (root: string) => {
    await git(root, 'add', '.');
    await git(
      root,
      '-c',
      'user.name=Diff Test',
      '-c',
      'user.email=test@example.invalid',
      'commit',
      '-qm',
      'base',
    );
  };

  it.each([false, true])('reads a file in a deleted folder (staged=%s)', async (staged) => {
    const root = testTempDir('rd-deleted-');
    const folder = join(root, 'sub', 'nested');
    const file = join(folder, 'file.ts');
    mkdirSync(folder, { recursive: true });
    writeFileSync(file, 'before\n');
    await git(root, 'init', '--quiet');
    await commitBase(root);
    rmSync(join(root, 'sub'), { recursive: true });
    if (staged) await git(root, 'add', '-u');

    const { gitShow, gitShowBuffer } = createGitShow();
    const scope = staged
      ? { base: 'head' as const, side: 'index' as const }
      : { base: 'index' as const, side: 'worktree' as const };
    expect(await readDiffReply(file, gitShow, gitShowBuffer, scope)).toEqual({
      path: file,
      head: 'before\n',
      work: '',
      binary: false,
    });
  });

  it('discovers a repo recreated at a deleted path after a diff used the enclosing repo', async () => {
    const outer = testTempDir('rd-recreated-');
    const inner = join(outer, 'wt', 'inner');
    const file = join(inner, 'file.ts');
    await git(outer, 'init', '--quiet');
    mkdirSync(inner, { recursive: true });
    await git(inner, 'init', '--quiet');
    writeFileSync(file, 'first repo\n');
    await commitBase(inner);
    rmSync(inner, { recursive: true });

    const { repoTopLevel, gitShow, gitShowBuffer } = createGitShow();
    expect((await readDiffReply(file, gitShow, gitShowBuffer, {})).error).toBeUndefined();
    const missingRoot = await repoTopLevel(inner);

    mkdirSync(inner, { recursive: true });
    await git(inner, 'init', '--quiet');
    writeFileSync(file, 'new base\n');
    await commitBase(inner);
    writeFileSync(file, 'new edit\n');

    expect(await readDiffReply(file, gitShow, gitShowBuffer, {})).toMatchObject({
      head: 'new base\n',
      work: 'new edit\n',
    });
    expect(missingRoot).toBe('');
    expect(await fs.promises.realpath(await repoTopLevel(inner))).toBe(
      await fs.promises.realpath(inner),
    );
  });

  // Git names a repo by its real path, whatever folder the project was opened through.
  it.skipIf(process.platform === 'win32')('reads a project opened through a link', async () => {
    const base = testTempDir('rd-linked-');
    const root = join(base, 'real');
    mkdirSync(join(root, 'sub'), { recursive: true });
    await git(root, 'init', '--quiet');
    for (const name of ['changed.ts', 'sub/deleted.ts'])
      writeFileSync(join(root, name), 'before\n');
    await commitBase(root);
    writeFileSync(join(root, 'changed.ts'), 'after\n');
    rmSync(join(root, 'sub'), { recursive: true });
    const link = join(base, 'link');
    symlinkSync(root, link);

    const { gitShow, gitShowBuffer, diffBytes } = createGitShow();
    const read = (name: string) => readDiffReply(join(link, name), gitShow, gitShowBuffer, {});
    expect(await read('changed.ts')).toMatchObject({ head: 'before\n', work: 'after\n' });
    expect(await read('sub/deleted.ts')).toMatchObject({ head: 'before\n', work: '' });
    expect(await diffBytes(join(link, 'changed.ts'), {})).toBe(7);
  });

  it('reads a file outside Git as a whole-file addition', async () => {
    const file = join(testTempDir('rd-non-repo-'), 'file.ts');
    writeFileSync(file, 'outside Git\n');
    const { gitShow, gitShowBuffer } = createGitShow();
    expect(await readDiffReply(file, gitShow, gitShowBuffer, {})).toEqual({
      path: file,
      head: '',
      work: 'outside Git\n',
      binary: false,
    });
  });
});
