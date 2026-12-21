import { expect, it, vi } from 'vitest';
import { runGitBin } from '../../src/git-exec';
import { getHistory } from '../../src/git-history';

vi.mock('../../src/git-exec', { spy: true });

it('reports the signal that stopped a timed-out Git child', async () => {
  const result = await runGitBin(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
    cwd: process.cwd(),
    timeoutMs: 100,
  });
  expect(result).toMatchObject({ ok: false, timedOut: true, code: null, signal: 'SIGTERM' });
});

it('logs the subprocess details when Git history fails', async () => {
  vi.mocked(runGitBin).mockResolvedValueOnce({
    ok: false,
    stdout: '',
    stdoutBuffer: Buffer.alloc(0),
    stderr: 'git history diagnostic',
    code: null,
    notFound: false,
    timedOut: true,
    signal: 'SIGTERM',
    aborted: false,
    truncated: false,
  });
  const log = vi.fn();

  expect(await getHistory(process.cwd(), { log })).toEqual({
    commits: [],
    hasMore: false,
    state: 'error',
  });
  expect(log).toHaveBeenCalledWith(
    '[git-history] git log failed {"timedOut":true,"code":null,"signal":"SIGTERM","stderr":"git history diagnostic"}',
  );
});
