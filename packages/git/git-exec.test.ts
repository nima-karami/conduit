import { tmpdir } from 'node:os';
import { expect, it } from 'vitest';
import { runGit } from './git-exec';

it('answers, and does not reject, when git cannot be started at all', async () => {
  // Node throws for this argument, as it does for a command line that is too long.
  const result = await runGit(['status', 'a\0b'], { cwd: tmpdir(), stdin: 'hello' });
  expect(result).toMatchObject({ ok: false, code: null, notFound: false, timedOut: false });
});
