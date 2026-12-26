import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/** Install after building the fixture. Only the requests under test should touch Git from here. */
export function guardFixture(root: string) {
  const marker = join(root, '.git', 'unexpected-program');
  const config = (key: string, value: string) =>
    execFileSync('git', ['config', key, value], { cwd: root });
  const record = 'echo unexpected >> .git/unexpected-program';
  config('core.pager', record);
  config('core.fsmonitor', record);
  config('filter.sentinel.clean', record);
  config('filter.sentinel.smudge', record);
  config('hook.sentinel.command', record);
  config('hook.sentinel.event', 'post-index-change');
  mkdirSync(join(root, '.git', 'hooks'), { recursive: true });
  writeFileSync(join(root, '.git', 'hooks', 'post-index-change'), `#!/bin/sh\n${record}\n`, {
    mode: 0o755,
  });
  writeFileSync(join(root, '.gitattributes'), '*.txt filter=sentinel\n');
  return marker;
}
