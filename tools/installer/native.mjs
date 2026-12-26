import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { readFileSync, writeFileSync } from 'node:fs';
import { homedir, userInfo } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

// Only disposable hosted runners can exercise a real service manager.
assert.equal(process.env.RUNNER_ENVIRONMENT, 'github-hosted');
assert.equal(process.env.GITHUB_ACTIONS, 'true');
const home = homedir();
assert.equal(home, process.env.CONDUIT_TEST_HOME);
const win = process.platform === 'win32';
const prefix = join(home, 'lite');
const command = join(prefix, 'bin', win ? 'conduit.cmd' : 'conduit');
const wrapper = join(home, win ? 'start.cmd' : 'start');
const mark = join(home, 'started');
const session = join(home, 'session.cjs');
const args = process.argv.slice(2);
const install = async () => {
  const child = spawn(
    win ? 'powershell.exe' : 'sh',
    [
      ...(win ? ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File'] : []),
      resolve(win ? 'tools/installer/install.ps1' : 'tools/installer/install.sh'),
      ...args,
    ],
    {
      stdio: 'inherit',
      env: { ...process.env, CONDUIT_LITE_DRY_RUN: '1', CONDUIT_LITE_PREFIX: prefix },
    },
  );
  assert.equal((await once(child, 'exit'))[0], 0);
};
const run = (exe, ...args) => execFileSync(exe, args, { stdio: 'inherit', timeout: 30000 });
const cli = (arg) => (win ? run('cmd.exe', '/d', '/c', command, arg) : run(command, arg));
const probe = (action) => run(process.execPath, session, action, wrapper);
await install();
cli('status');
probe('start');
await install();
cli('login');
// Keep service launches inside the same temporary profile even when the OS
// starts with the runner's account environment.
writeFileSync(
  wrapper,
  win
    ? `@echo off
set "USERPROFILE=${home}"
set "APPDATA=${process.env.APPDATA}"
set "LOCALAPPDATA=${process.env.LOCALAPPDATA}"
call "${command}" status >"${mark}"
`
    : `#!/bin/sh
export HOME="${home}"
unset XDG_CONFIG_HOME XDG_STATE_HOME
exec "${command}" status >"${mark}"
`,
  { mode: 0o700 },
);
try {
  probe('enable');
  if (win)
    run(
      'schtasks.exe',
      '/Run',
      '/TN',
      `Conduit Lite ${process.env.USERDOMAIN}-${userInfo().username}`,
    );
  else if (process.platform === 'darwin')
    run('launchctl', 'kickstart', '-k', `gui/${userInfo().uid}/com.nimakarami.conduit-lite`);
  else run('systemctl', '--user', 'restart', 'conduit-lite.service');
  let status = '';
  for (let i = 0; i < 60 && !status; i++) {
    await sleep(500);
    try {
      status = readFileSync(mark, 'utf8');
    } catch (e) {
      if (e.code !== 'ENOENT') throw e;
    }
  }
  assert.match(status, /Connected to /);
  cli('logout');
  probe('check');
  cli('status');
} finally {
  probe('disable');
  // The reinstall proof's terminal would otherwise, rightly, keep the core running.
  probe('end');
  const data = win
    ? join(process.env.APPDATA, 'conduit')
    : join(
        home,
        process.platform === 'darwin' ? 'Library/Application Support' : '.config',
        'conduit',
      );
  const runtime = join(data, 'runtime', args[0]);
  run(
    join(runtime, win ? 'node.exe' : 'node'),
    join(runtime, 'server/main.js'),
    '--user-data',
    data,
    '--stop-all',
  );
  probe('stopped');
}
