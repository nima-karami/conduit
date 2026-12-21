import { describe, expect, it, vi } from 'vitest';
import { readDiffReply } from '../../src/file-service';
import { type GitResult, runGit } from '../../src/git-exec';
import { createGitShow } from '../../src/git-show';

vi.mock('../../src/git-exec', { spy: true });

const outcome = (patch: Partial<GitResult>): GitResult => ({
  ok: false,
  stdout: '',
  stdoutBuffer: Buffer.alloc(0),
  stderr: '',
  code: null,
  notFound: false,
  timedOut: false,
  aborted: false,
  truncated: false,
  ...patch,
});

const scope = { base: 'head' as const, side: 'index' as const };

describe('Git diff reads', () => {
  it('reports a timed-out root lookup and looks up the root again on Retry', async () => {
    const git = vi.mocked(runGit);
    git.mockReset();
    git
      .mockResolvedValueOnce(outcome({ timedOut: true }))
      .mockResolvedValueOnce(outcome({ ok: true, stdout: '/fixture\n' }))
      .mockResolvedValueOnce(outcome({ ok: true, stdoutBuffer: Buffer.from('staged\n') }))
      .mockResolvedValueOnce(outcome({ ok: true, stdoutBuffer: Buffer.from('before\n') }));

    const { gitShow, gitShowBuffer } = createGitShow();
    const read = () => readDiffReply('/fixture/file.ts', gitShow, gitShowBuffer, scope);
    expect(await read()).toMatchObject({ error: 'Could not locate the Git repository (timeout)' });
    expect(await read()).toMatchObject({ head: 'before\n', work: 'staged\n' });
    expect(git.mock.calls.map(([args]) => args)).toEqual([
      ['rev-parse', '--show-toplevel'],
      ['rev-parse', '--show-toplevel'],
      ['show', ':file.ts'],
      ['show', 'HEAD:file.ts'],
    ]);
  });

  it('reports a failed index blob read when the HEAD side could still be read', async () => {
    const git = vi.mocked(runGit);
    git.mockReset();
    git
      .mockResolvedValueOnce(outcome({ ok: true, stdout: '/fixture\n' }))
      .mockResolvedValueOnce(outcome({ timedOut: true }))
      .mockResolvedValueOnce(outcome({ ok: true, stdoutBuffer: Buffer.from('before\n') }));

    const { gitShow, gitShowBuffer } = createGitShow();
    const dto = await readDiffReply('/fixture/file.ts', gitShow, gitShowBuffer, scope);
    expect(dto).toMatchObject({ error: 'Could not read the index Git blob (timeout)' });
    expect(git).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['missing', '', false],
    ['unmerged', '100644 object 1\tfile.ts\n', true],
  ])('preserves a genuinely %s index blob', async (_label, entries, unmerged) => {
    const git = vi.mocked(runGit);
    git.mockReset();
    git
      .mockResolvedValueOnce(outcome({ ok: true, stdout: '/fixture\n' }))
      .mockResolvedValueOnce(outcome({ code: 128 }))
      .mockResolvedValueOnce(outcome({ ok: true, stdout: entries }))
      .mockResolvedValueOnce(outcome({ ok: true, stdoutBuffer: Buffer.from('before\n') }));

    const { gitShow, gitShowBuffer } = createGitShow();
    const dto = await readDiffReply('/fixture/file.ts', gitShow, gitShowBuffer, scope);
    expect(dto.error).toBeUndefined();
    expect(dto.unmerged ?? false).toBe(unmerged);
    expect(dto.work).toBe('');
    expect(dto.head).toBe(unmerged ? '' : 'before\n');
  });

  it.each([
    {
      label: 'show exits with a non-missing status',
      reads: [outcome({ code: 1 })],
      error: 'Could not read the index Git blob (failed)',
    },
    {
      label: 'the index conflict check fails',
      reads: [outcome({ code: 128 }), outcome({ timedOut: true })],
      error: 'Could not check the Git index for conflicts (timeout)',
    },
  ])('reports Git failure when $label', async ({ reads, error }) => {
    const git = vi.mocked(runGit);
    git.mockReset();
    git.mockResolvedValueOnce(outcome({ ok: true, stdout: '/fixture\n' }));
    for (const read of reads) git.mockResolvedValueOnce(read);
    git.mockResolvedValue(outcome({ ok: true, stdoutBuffer: Buffer.from('before\n') }));
    const { gitShow, gitShowBuffer } = createGitShow();
    expect(await readDiffReply('/fixture/file.ts', gitShow, gitShowBuffer, scope)).toMatchObject({
      error,
    });
  });

  it('caches a successful determination that a directory is outside any repository', async () => {
    const git = vi.mocked(runGit);
    git.mockReset();
    git.mockResolvedValue(outcome({ code: 128 }));
    const { gitShow, gitShowBuffer } = createGitShow();
    for (let i = 0; i < 2; i++) {
      expect(await readDiffReply('/fixture/file.ts', gitShow, gitShowBuffer, scope)).toEqual({
        path: '/fixture/file.ts',
        head: '',
        work: '',
        binary: false,
      });
    }
    expect(git).toHaveBeenCalledTimes(1);
  });
});
