import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runGit } from '@conduit/git/git-exec';
import { expect, it, vi } from 'vitest';
import { testTempDir } from '../../../test/helpers/temp-roots';
import { gitWriteDenied } from './fs-deny';

vi.mock('@conduit/git/git-exec', async (original) => {
  const real = await original<typeof import('@conduit/git/git-exec')>();
  return { ...real, runGit: vi.fn(real.runGit) };
});

it('changes that arrive together share a reading, and never one that began before them', async () => {
  const { runGit: real } =
    await vi.importActual<typeof import('@conduit/git/git-exec')>('@conduit/git/git-exec');
  const home = testTempDir('git-settings-');
  const global = join(home, 'settings');
  const target = join(home, 'target');
  writeFileSync(global, '[example]\n value = 1\n');
  vi.stubEnv('HOME', home);
  vi.stubEnv('USERPROFILE', home);
  vi.stubEnv('XDG_CONFIG_HOME', join(home, 'config'));
  vi.stubEnv('GIT_CONFIG_GLOBAL', global);
  let finish = () => {};
  const held = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const wasRead = new Promise<void>((resolve) => {
    vi.mocked(runGit).mockImplementationOnce(async (...args) => {
      const result = await real(...args);
      resolve();
      await held;
      return result;
    });
  });

  const early = gitWriteDenied();
  await wasRead;
  writeFileSync(global, `[include]\n path = "${target.replaceAll('\\', '/')}"\n`);
  const late = Array.from({ length: 64 }, () => gitWriteDenied());
  finish();

  expect((await early)(target)).toBe(false);
  expect((await Promise.all(late)).map((denies) => denies(target))).toEqual(late.map(() => true));
  expect(runGit).toHaveBeenCalledTimes(2);
  vi.unstubAllEnvs();
});
