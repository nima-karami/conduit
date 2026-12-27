import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { onTestFinished } from 'vitest';

/**
 * Makes `link` in the project: `link/file` opens, and its real path below `away` is too long for the system to name.
 */
export function deepFile(project: string, away: string, text = 'theirs'): void {
  // Node can't name what will lie this deep, so it can't remove it either. This runs before its own cleanup.
  onTestFinished(() => {
    execFileSync('rm', ['-rf', away]);
  });
  // A path has at most 4096 characters on Linux and 1024 on a Mac.
  const part = Array(process.platform === 'linux' ? 24 : 7)
    .fill('d'.repeat(80))
    .join('/');
  const before = process.cwd();
  try {
    let at = away;
    for (let depth = 0; depth < 3; depth++) {
      process.chdir(at);
      fs.mkdirSync(part, { recursive: true });
      fs.symlinkSync(part, 'next');
      at = 'next';
    }
  } finally {
    process.chdir(before);
  }
  fs.symlinkSync(path.join(away, 'next/next/next'), path.join(project, 'link'));
  fs.writeFileSync(path.join(project, 'link/file'), text);
}
