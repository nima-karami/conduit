import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runGit } from '@conduit/git/git-exec';
import { watchDir } from '@conduit/node-support/watch-dir';
import { expect, it } from 'vitest';
import { createInspection } from './inspection';

it('counts only the requested fixture and never returns Git arguments', async () => {
  const root = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'conduit-probe-')));
  const test = createInspection();
  const read = () => test.handle({ op: 'counts', root });
  try {
    test.handle({ op: 'observe', root });
    const watch = watchDir(
      root,
      {},
      () => {},
      () => {},
    );
    try {
      await runGit(['status', '--untracked-files=all', '--', 'private-name'], { cwd: root });
      await runGit(['status'], { cwd: os.tmpdir() });
      expect(read()).toMatchObject({ live: 1, opens: 1, git: 1, status: 1 });
      expect(JSON.stringify(read())).not.toContain('private-name');
      test.handle({ op: 'resetCounts' });
      expect(read()).toMatchObject({ live: 1, git: 0 });
    } finally {
      watch.close();
    }
    await expect.poll(read).toMatchObject({ live: 0 });
  } finally {
    test.close();
    rmSync(root, { recursive: true, force: true });
  }
});
