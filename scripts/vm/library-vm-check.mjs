#!/usr/bin/env node

import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs, promisify } from 'node:util';
import { assignProfileCas } from '../../test/e2e/permissions-policy-helpers.mjs';

const run = promisify(execFile);
const alias = 'conduit-vm';
const repo = new URL('../../', import.meta.url);
const quote = (text) => `'${text.replaceAll("'", "'\\''")}'`;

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

    await checkLibrary(controller, result, ssh, view, isUp, until);
    return true;
  } catch (error) {
    fail(error);
    return false;
  } finally {
    await controller.stop();
  }
}

async function checkLibrary(controller, result, ssh, view, isUp, until) {
  const skill = `---\nname: Branch guide\ndescription: Review changes\n---\nFixture ${randomUUID()}.`;
  const source = join(controller.work, 'source');
  const outside = join(controller.work, 'outside');
  await Promise.all([mkdir(source), mkdir(outside)]);
  await Promise.all([
    writeFile(join(source, 'SKILL.md'), skill),
    writeFile(join(source, 'notes.md'), 'Fixture release notes.'),
    writeFile(join(source, '.env'), 'fixture-only'),
    writeFile(join(outside, 'private.md'), 'outside the collection'),
  ]);
  const collectionId = 'c-00000001';
  const sourceId = 's-00000001';
  const assignment = await assignProfileCas(
    controller.c2,
    { kind: 'peer', machineId: result.machineId },
    'lead',
  );
  assert.equal(assignment.reply?.result?.ok, true, JSON.stringify(assignment));
  const initial = await controller.c2.call('library.get');
  const saved = await controller.c2.call('library.save', {
    next: {
      rev: initial.config.rev,
      collections: [
        {
          id: collectionId,
          name: 'Team',
          sources: [{ id: sourceId, name: 'docs', kind: 'folder', path: source, exclude: [] }],
        },
      ],
      roleCollections: { lead: [collectionId] },
    },
  });
  assert(saved.ok, JSON.stringify(saved));
  assert(
    await until(async () => {
      const state = await controller.c2.call('library.get');
      return state.sources[sourceId]?.state === 'ok';
    }, 15_000),
    'Controller Library fixture did not index',
  );

  const { machineId: controllerId } = await controller.c2.call('link.list');
  const { stdout } = await ssh('mktemp -d "$HOME/.library-vm-check-XXXXXX"');
  const remote = stdout.trim();
  const outageUnit = `conduit-library-vm-check-${randomUUID()}`;
  const guestCommand = (action) =>
    [
      result.ssh.node,
      `${remote}/guest.mjs`,
      action,
      result.ssh.userData,
      result.ssh.mainJs,
      result.summary.version,
      controllerId,
    ]
      .map(quote)
      .join(' ');
  const guest = async (action, timeout = 45_000) =>
    JSON.parse((await ssh(guestCommand(action), timeout)).stdout);

  try {
    const inputs = [
      ['guest.mjs', new URL('./library-vm-guest.mjs', import.meta.url)],
      ['c2-peer.mjs', new URL('test/e2e/c2-peer.mjs', repo)],
      ['fake-mcp-agent.mjs', new URL('test/e2e/fixtures/fake-mcp-agent.mjs', repo)],
    ];
    const upload = await Promise.all(
      inputs.map(async ([name, path]) => {
        const bytes = await readFile(path);
        return `printf %s ${quote(bytes.toString('base64'))} | base64 -d > ${quote(`${remote}/${name}`)}`;
      }),
    );
    await ssh(upload.join(' && '));
    const { sessionId } = await guest('setup');
    assert(
      await until(async () => {
        const link = await view();
        return link?.snapshot?.sessions.some((row) => row.sessionId === sessionId);
      }, 15_000),
      'Controller did not see the guest session',
    );
    const online = await guest('read', 90_000);
    for (const path of ['SKILL.md', 'notes.md']) {
      assert(
        online.browse.entries?.some((entry) => entry.path === `Team/docs/${path}`),
        JSON.stringify(online.browse),
      );
    }
    assert.equal(online.skill.text, skill, JSON.stringify(online.skill));
    console.log('PASS guest MCP browsed the controller Library and read its SKILL.md');
    for (const refusal of [online.env, online.traversal]) {
      assert.equal(refusal.error?.code, 'not_found', JSON.stringify(refusal));
    }
    console.log('PASS guest MCP refused .env and traversal with not_found');

    await checkNetworkDrop(ssh, view, guestCommand('outage'), outageUnit);
    await waitForRecovery(ssh, isUp, until);
    const outage = JSON.parse((await ssh(`cat ${quote(`${remote}/outage.json`)}`)).stdout);
    assert.equal(outage.result?.error?.code, 'unreachable', JSON.stringify(outage));
    console.log(
      'PASS guest MCP returned unreachable while the guest NIC and controller link were down',
    );
  } catch (error) {
    try {
      await cleanupGuest(
        controller,
        result.machineId,
        ssh,
        until,
        remote,
        guestCommand,
        outageUnit,
      );
    } catch (cleanupError) {
      throw new AggregateError([error, cleanupError], 'Library check and fixture cleanup failed');
    }
    throw error;
  }
  await cleanupGuest(controller, result.machineId, ssh, until, remote, guestCommand, outageUnit);
}

async function cleanupGuest(controller, machineId, ssh, until, remote, guestCommand, outageUnit) {
  const errors = [];
  try {
    const disconnected = await controller.c2.call('machines.disconnect', { machine: machineId });
    assert(disconnected.ok, JSON.stringify(disconnected));
  } catch (error) {
    errors.push(new Error('Disconnect the controller from the guest', { cause: error }));
  }
  try {
    await cleanupGuestFiles(ssh, until, remote, guestCommand, outageUnit);
  } catch (error) {
    const detail = error.stderr?.trim() || error.message;
    errors.push(new Error(`Clean up the guest fixture: ${detail}`, { cause: error }));
  }
  if (errors.length) throw new AggregateError(errors, 'Library fixture cleanup failed');
}

async function cleanupGuestFiles(ssh, until, remote, guestCommand, outageUnit) {
  const reachable = await until(
    async () => {
      try {
        await ssh('true');
        return true;
      } catch (error) {
        if (!isSshTransportFailure(error)) throw error;
        return false;
      }
    },
    45_000,
    1_000,
  );
  if (!reachable) throw new Error(`Guest SSH unavailable for fixture cleanup: ${remote}`);
  await ssh(
    `
      status=0
      step() {
        "$@" || { code=$?; if [ "$status" -eq 0 ]; then status=$code; fi; }
      }
      stop_unit() {
        loaded=$(systemctl list-units --all --plain --no-legend "$1") || return "$?"
        if [ -n "$loaded" ]; then sudo -n systemctl stop "$1"; fi
      }
      step stop_unit ${quote(`${outageUnit}.timer`)}
      step stop_unit ${quote(`${outageUnit}.service`)}
      if test -f ${quote(`${remote}/guest.mjs`)}; then step ${guestCommand('cleanup')}; fi
      step rm -r -- ${quote(remote)}
      exit "$status"
    `,
    30_000,
  );
}

function isSshTransportFailure(error) {
  return (
    error.code === 255 &&
    /(?:timed out|connection refused|connection reset|connection closed|no route to host|network is unreachable)/i.test(
      error.stderr ?? '',
    )
  );
}

async function checkNetworkDrop(ssh, view, outageCommand, outageUnit) {
  await ssh('true');
  // The restore job must survive the SSH connection it is about to cut.
  await ssh(`
    set -eu
    test "$(cat /var/lib/cloud/data/instance-id)" = conduit-vm
    iface=$(ip -4 route show default | awk 'NR == 1 {print $5}')
    test -n "$iface"
    sudo -n systemd-run --quiet --timer-property=AccuracySec=100ms --on-active=30s /usr/sbin/ip link set "$iface" up
    sudo -n systemd-run --quiet --timer-property=AccuracySec=100ms --on-active=3s --unit=${quote(outageUnit)} --uid="$(id -u)" --property=RuntimeMaxSec=40s ${outageCommand} "$iface"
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
  const { stdout } = await ssh(
    'test "$(cat /var/lib/cloud/data/instance-id)" = conduit-vm && cloud-init status --wait && node --version',
    180_000,
  );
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
  console.log('SUMMARY: SSH, Conduit link, and Library checks passed');
}

main().catch(fail);
