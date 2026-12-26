import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';
import { createTrash, systemTrashIo } from './trash';

/** The system's real trash; run where CI has that system. */
describe.runIf(process.env.CI && process.platform !== 'linux')('this system', () => {
  it('takes a file and a folder out of their place and keeps them', {
    timeout: 60_000,
  }, async () => {
    const trash = createTrash(systemTrashIo());
    const name = `conduit trash ${process.pid} $(x) 'é'`;
    const file = path.join(homedir(), name, 'a.txt');
    mkdirSync(path.dirname(file));
    writeFileSync(file, 'kept');
    await trash(file);
    expect(existsSync(file)).toBe(false);
    await trash(path.dirname(file));
    expect(existsSync(path.dirname(file))).toBe(false);
    if (process.platform !== 'win32') return;
    const script =
      '(New-Object -ComObject Shell.Application).Namespace(10).Items() | % { $_.Name }';
    const { stdout } = await promisify(execFile)('powershell.exe', [
      '-NoProfile',
      '-Command',
      script,
    ]);
    expect(stdout).toContain(`conduit trash ${process.pid}`);
  });
});
