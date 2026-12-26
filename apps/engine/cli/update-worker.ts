import { spawnSync } from 'node:child_process';
import { renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { powershellEnv } from '../windows-powershell';
import { holdUpdate } from './update-state';
export function installerCommand(root: string, win: boolean) {
  return win
    ? [
        'powershell.exe',
        '-NoProfile',
        '-NonInteractive',
        '-ExecutionPolicy',
        'Bypass',
        '-File',
        join(root, 'install.ps1'),
      ]
    : ['/bin/sh', join(root, 'install.sh')];
}
// This process outlives the engine. Persist only the result, never installer output.
export function runInstaller(root: string, dir: string, args: string[]) {
  const release = holdUpdate(dir, args[0], Number(process.env.CONDUIT_LITE_SINCE) || Date.now());
  try {
    const [file, ...flags] = installerCommand(root, process.platform === 'win32');
    const result = spawnSync(file, [...flags, ...args], {
      stdio: 'ignore',
      windowsHide: true,
      cwd: root,
      env: powershellEnv(),
    });
    const status = result.status ?? 1;
    const path = join(dir, 'update-result.json');
    const tmp = `${path}.${process.pid}`;
    writeFileSync(tmp, JSON.stringify({ version: args[0], status }), { mode: 0o600, flag: 'wx' });
    renameSync(tmp, path);
    return status;
  } finally {
    release();
  }
}
if (require.main === module)
  process.exitCode = runInstaller(__dirname, join(__dirname, '..'), process.argv.slice(2));
