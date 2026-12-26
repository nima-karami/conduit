import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, globSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { hcClient, serverChildEnv } from '@conduit/runtime/hc-cli';
import { HcDisconnectedError, HcRpcError } from '@conduit/workspace/hc-client';
import { instanceNames } from '@conduit/workspace/instance-names';
import { profile } from '../../apps/engine/cli/engine';
import { createPipe } from '../../apps/engine/cli/pipe';
import { startsWithComputer } from '../../apps/engine/cli/service';

/** What kept the core alive after "stop everything", for a hosted run nobody can attach to. */
async function diagnose(terminals: unknown) {
  console.error('terminals', JSON.stringify(terminals));
  const [exe, ...args] =
    process.platform === 'win32'
      ? [
          'powershell.exe',
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          "Get-CimInstance Win32_Process | Where-Object Name -match 'conduit-hc|OpenConsole|^node' | Select-Object ProcessId,ParentProcessId,CommandLine | Format-List",
        ]
      : ['ps', '-Ao', 'pid,ppid,command'];
  const processes = execFileSync(exe, args, { encoding: 'utf8', timeout: 8000 });
  console.error(
    process.platform === 'win32'
      ? processes
      : processes
          .split('\n')
          .filter((line) => line.includes(homedir()))
          .join('\n'),
  );
  for (const log of [
    join(profile(), 'server.log'),
    ...globSync(join(profile(), 'hc/state/*/*/core.log')),
  ])
    if (existsSync(log)) console.error(log, readFileSync(log, 'utf8').slice(-3000));
}

async function main() {
  const home = homedir();
  assert.equal(process.env.CONDUIT_TEST_HOME, home);
  const names = instanceNames(profile(), process.platform, tmpdir());
  const hc = hcClient(names, serverChildEnv(process.env, names), () => {});
  const terminal = 'lite-session-test';
  const state = join(home, 'session.json');
  if (process.argv[2] === 'stopped') {
    hc.close();
    let terminals: unknown;
    for (const deadline = Date.now() + 15000; Date.now() < deadline; await sleep(200)) {
      const probe = hcClient(names, serverChildEnv(process.env, names), () => {});
      try {
        terminals = (await probe.call('terminal.list', {})).terminals;
      } catch (error) {
        if (error instanceof HcDisconnectedError) return;
        terminals = String(error);
      } finally {
        probe.close();
      }
    }
    await diagnose(terminals);
    throw Error('The terminal core still runs after stop everything.');
  }
  try {
    if (process.argv[2] === 'end') {
      // No core, or no such terminal: there is nothing of the proof's left to end.
      await hc.call('terminal.kill', { terminal }).catch((error) => {
        if (error instanceof HcDisconnectedError) return;
        if (error instanceof HcRpcError && error.kind === 'not_found') return;
        throw error;
      });
      return;
    }
    const pipe = createPipe(profile(), names.serverEndpoint);
    if (process.argv[2] === 'hello') {
      const hello = await pipe.hello();
      assert.equal(hello.serverVersion, process.argv[3]);
      assert.equal(hello.form, process.argv[4] ?? 'lite');
      if (process.argv[5]) assert.equal(hello.cloudOrigin, process.argv[5]);
      return;
    }
    if (process.argv[2] === 'join') {
      const result = await pipe.api.join(process.argv[3]);
      console.log(result.code);
      return;
    }
    if (process.argv[2] === 'state') {
      assert.equal((await pipe.api.state()).state, process.argv[3]);
      return;
    }
    if (['enable', 'disable'].includes(process.argv[2])) {
      assert.equal(process.env.RUNNER_ENVIRONMENT, 'github-hosted');
      const service = startsWithComputer(process.argv[3]);
      assert(service);
      const enabled = process.argv[2] === 'enable';
      await service.set(enabled);
      assert.equal(await service.get(), enabled);
      return;
    }
    if (process.argv[2] === 'start') {
      await hc.call('terminal.run', {
        name: terminal,
        argv: [process.execPath, '-e', 'setTimeout(()=>{},240000)'],
        no_parent: true,
      });
      const live = await hc.call('terminal.get', { terminal });
      assert.equal(live.state, 'live');
      writeFileSync(state, JSON.stringify(live.address));
    } else {
      const live = await hc.call('terminal.get', { terminal });
      assert.equal(live.state, 'live');
      assert.deepEqual(live.address, JSON.parse(readFileSync(state, 'utf8')));
    }
  } finally {
    hc.close();
  }
}
void main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
