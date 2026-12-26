import { expect, it, vi } from 'vitest';
import { runGitBin } from '../../git/git-exec';
import { getCommitDiff } from './git-history';
import { switchBranch } from './git-info';

vi.mock('../../git/git-exec', { spy: true });
it('uses the Git 2.25 checkout and parent lookup syntax', async () => {
  const runner = vi.mocked(runGitBin);
  runner.mockResolvedValue({
    ok: true,
    stdout: '',
    stdoutBuffer: Buffer.alloc(0),
    stderr: '',
    code: 0,
    notFound: false,
    timedOut: false,
    aborted: false,
    truncated: false,
  });
  await switchBranch('/repo', 'topic');
  await getCommitDiff('/repo', 'abcdef0');
  expect(runner.mock.calls.map((c) => c[1])).toEqual(
    expect.arrayContaining([
      ['checkout', 'topic', '--'],
      ['rev-parse', 'abcdef0^@'],
    ]),
  );
  runner.mockClear();
  expect((await switchBranch('/repo', '-b')).ok).toBe(false);
  await getCommitDiff('/repo', '-b');
  expect(runner).not.toHaveBeenCalled();
});
