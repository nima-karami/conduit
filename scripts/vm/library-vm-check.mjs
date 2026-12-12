#!/usr/bin/env node

import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs, promisify } from 'node:util';

const run = promisify(execFile);
const alias = 'conduit-vm';
const repo = new URL('../../', import.meta.url);

async function checkBootstrap(config) {
  const { linkView, startServer } = await import('../../test/e2e/net-helpers.mjs');
  const { until } = await import('../../test/e2e/conduit-mcp-helpers.mjs');
  const node = new URL('build/vendor/node/node', repo);
  const controller = await startServer('library-vm', {
    serverEnv: {
      CONDUIT_SSH_PATH: 'ssh',
      CONDUIT_E2E_SSH_ARGS_PREFIX: JSON.stringify(['-F', config]),
      CONDUIT_E2E_NO_DOWNLOAD: '1',
      CONDUIT_NODE_BINARY: fileURLToPath(node),
    },
  });
  try {
    const result = await controller.c2.call('link.sshBootstrap', { target: alias });
    if (!result?.ok) throw new Error(`SSH bootstrap failed: ${JSON.stringify(result)}`);
    const linked = await until(async () => {
      const view = await linkView(controller.c2, result.machineId);
      return view?.state === 'up' && view.transport === 'ssh';
    }, 60_000);
    if (!linked) throw new Error('The bootstrapped server did not link over SSH');
    console.log(`PASS remote bootstrap ${JSON.stringify(result.summary)} (SSH link up)`);
  } finally {
    await controller.stop();
  }
}

async function checkNetworkDrop(ssh) {
  await ssh('true');
  // The restore job must survive the SSH connection it is about to cut.
  await ssh(`
    set -eu
    test "$(cat /var/lib/cloud/data/instance-id)" = conduit-vm
    iface=$(ip -4 route show default | awk 'NR == 1 {print $5}')
    test -n "$iface"
    sudo -n systemd-run --quiet --timer-property=AccuracySec=100ms --on-active=30s /usr/sbin/ip link set "$iface" up
    sudo -n systemd-run --quiet --timer-property=AccuracySec=100ms --on-active=2s /usr/sbin/ip link set "$iface" down
  `);

  const started = performance.now();
  let failed = false;
  try {
    while (performance.now() - started < 25_000) {
      const remaining = Math.ceil(25_000 - (performance.now() - started));
      try {
        await ssh('true', Math.min(5_000, remaining));
      } catch (error) {
        if (error.code !== 255 && !error.killed) throw error;
        if (performance.now() - started > 25_000) break;
        failed = true;
        console.log(
          `PASS SSH probe failed after ${((performance.now() - started) / 1000).toFixed(1)}s`,
        );
        break;
      }
      await delay(250);
    }
    if (!failed) throw new Error('SSH still answered after 25 seconds');
  } finally {
    await waitForRecovery(ssh, started + 60_000);
  }
}

async function waitForRecovery(ssh, recoveryDeadline) {
  for (;;) {
    try {
      await ssh('true');
      console.log('PASS SSH recovered after the guest timer restored networking');
      break;
    } catch (error) {
      if (performance.now() >= recoveryDeadline || (error.code !== 255 && !error.killed)) {
        throw error;
      }
      await delay(1_000);
    }
  }
}

function checkLibraryForwarding() {
  console.log('NOT YET WIRED: Library forwarding');
}

function checkLibraryRefusal() {
  console.log('NOT YET WIRED: Library refusal');
}

async function main() {
  const { values } = parseArgs({ options: { 'ssh-config': { type: 'string' } } });
  if (!values['ssh-config']) throw new Error('Usage: library-vm-check.mjs --ssh-config <path>');
  const config = resolve(values['ssh-config']);
  const ssh = (command, timeout = 5_000) =>
    run(
      'ssh',
      [
        '-F',
        config,
        '-o',
        'BatchMode=yes',
        '-o',
        'ConnectTimeout=3',
        '-o',
        'ControlPath=none',
        alias,
        command,
      ],
      { timeout },
    );

  await ssh('true');
  console.log('PASS SSH authentication');
  const pin = JSON.parse(await readFile(new URL('build/runtime-pins.json', repo), 'utf8'))[
    'linux-x64'
  ].node;
  const { stdout } = await ssh('cloud-init status --wait && node --version', 180_000);
  if (stdout.trim().split('\n').at(-1) !== `v${pin.version}`) {
    throw new Error(`Guest Node version mismatch: ${stdout.trim()}`);
  }
  console.log(`PASS cloud-init installed Node v${pin.version}`);

  const scratch = await mkdtemp(join(homedir(), '.cache', 'conduit-vm', 'check-'));
  const previousTmp = process.env.TMPDIR;
  process.env.TMPDIR = scratch;
  try {
    await checkBootstrap(config);
  } finally {
    if (previousTmp === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = previousTmp;
    await rm(scratch, { recursive: true, force: true });
  }
  await checkNetworkDrop(ssh);
  checkLibraryForwarding();
  checkLibraryRefusal();
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
