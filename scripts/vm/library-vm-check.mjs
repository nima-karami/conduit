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

async function checkBootstrapAndNetwork(config, ssh) {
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
    const view = () => linkView(controller.c2, result.machineId);
    const isUp = async () => {
      const link = await view();
      return link?.state === 'up' && link.transport === 'ssh';
    };
    if (!(await until(isUp, 60_000))) {
      throw new Error('The bootstrapped server did not link over SSH');
    }
    console.log(`PASS remote bootstrap ${JSON.stringify(result.summary)} (SSH link up)`);

    await checkNetworkDrop(ssh, view);
    await waitForRecovery(ssh, isUp, until);
    return true;
  } catch (error) {
    fail(error);
    return false;
  } finally {
    await controller.stop();
  }
}

function isSshTransportFailure(error) {
  return (
    error.code === 255 &&
    /(?:timed out|connection refused|connection reset|connection closed|no route to host|network is unreachable)/i.test(
      error.stderr ?? '',
    )
  );
}

async function checkNetworkDrop(ssh, view) {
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

  // Probe after the guest's timer is due, allowing for the timer's accuracy window.
  const scheduledDrop = performance.now() + 2_000;
  await delay(2_100);
  let sshDown = false;
  let linkDown = false;
  while (performance.now() - scheduledDrop < 25_000) {
    const remaining = Math.ceil(25_000 - (performance.now() - scheduledDrop));
    if (!sshDown && remaining >= 5_000) {
      try {
        await ssh('true');
      } catch (error) {
        if (!isSshTransportFailure(error)) throw error;
        if (performance.now() - scheduledDrop < 25_000) {
          sshDown = true;
          console.log('PASS SSH probe saw a transport failure after the guest cut');
        }
      }
    }
    const link = await view();
    if (!linkDown && link && link.state !== 'up' && performance.now() - scheduledDrop < 25_000) {
      linkDown = true;
      console.log(
        `PASS Conduit link changed to ${link.state} after ${((performance.now() - scheduledDrop) / 1000).toFixed(1)}s`,
      );
    }
    if (sshDown && linkDown) return;
    await delay(250);
  }
  throw new Error(
    `Network drop not observed within 25 seconds (SSH: ${sshDown}, Conduit link: ${linkDown})`,
  );
}

async function waitForRecovery(ssh, isUp, until) {
  const recovered = await until(
    async () => {
      try {
        await ssh('true');
        return isUp();
      } catch (error) {
        if (!isSshTransportFailure(error)) throw error;
        return false;
      }
    },
    60_000,
    1_000,
  );
  if (!recovered) throw new Error('SSH and Conduit link did not both recover');
  console.log('PASS SSH recovered and Conduit link returned to up');
}

function checkLibraryForwarding() {
  console.log('NOT YET WIRED: Library forwarding');
  return false;
}

function checkLibraryRefusal() {
  console.log('NOT YET WIRED: Library refusal');
  return false;
}

function fail(error) {
  console.error('FAIL', error);
  process.exitCode = 1;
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
      { timeout, env: { ...process.env, LC_ALL: 'C' } },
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
    if (!(await checkBootstrapAndNetwork(config, ssh))) return;
  } finally {
    if (previousTmp === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = previousTmp;
    await rm(scratch, { recursive: true, force: true });
  }
  const libraryChecks = [checkLibraryForwarding(), checkLibraryRefusal()];
  const pending = libraryChecks.filter((passed) => !passed).length;
  console.log(`SUMMARY: SSH and Conduit checks passed; ${pending} Library checks not yet wired`);
  if (pending) process.exitCode = 3;
}

main().catch(fail);
