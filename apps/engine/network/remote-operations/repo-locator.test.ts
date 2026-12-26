import { type GitResult, runGit } from '@conduit/git/git-exec';
import { expect, it, vi } from 'vitest';
import { createRepoLocator } from './git-guard';

vi.mock('@conduit/git/git-exec', async (original) => ({
  ...(await original<typeof import('@conduit/git/git-exec')>()),
  runGit: vi.fn(),
}));

it('asks git once more where a repository is when the first answer never comes', async () => {
  const slow = { ok: false, timedOut: true, stdout: '' } as GitResult;
  vi.mocked(runGit)
    .mockResolvedValueOnce(slow)
    .mockResolvedValueOnce({ ok: true, timedOut: false, stdout: '/w\n' } as GitResult)
    .mockResolvedValue(slow);
  const locator = createRepoLocator();
  expect(await locator.repoTopLevel('/w')).toBe('/w');
  expect(await locator.absoluteGitDir('/w')).toBe('');
  expect(runGit).toHaveBeenCalledTimes(4);
});
