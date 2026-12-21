import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  assert,
  cleanupProfiles,
  finishScenario,
  launchApp,
  logicalLines,
  phase,
  pollUntil,
  REPO,
} from './harness.mjs';
import { ECHO_AGENT, networkState, readAudit, startServer } from './net-helpers.mjs';

const WAIT = 20_000;
const MAIN = join(REPO, 'out', 'server', 'main.js');
const VERSION = JSON.parse(readFileSync(join(REPO, 'package.json'), 'utf8')).version;

const SSH = join(REPO, 'test/e2e/fixtures/fake-mutual-ssh.cjs');

function sshFixture() {
  const dir = mkdtempSync(join(tmpdir(), 'conduit-mutual-'));
  const map = join(dir, 'targets.json');
  return {
    env: {
      CONDUIT_E2E: '1',
      CONDUIT_SSH_PATH: process.execPath,
      CONDUIT_E2E_SSH_ARGS_PREFIX: JSON.stringify([SSH, map, MAIN, VERSION]),
    },
    inject: join(dir, 'wrong-direction'),
    targets: (value) => writeFileSync(map, JSON.stringify(value)),
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
}

async function eventually(label, check) {
  assert(await pollUntil(check, WAIT, 50), label);
}

async function openAdd(page) {
  await page.getByRole('button', { name: 'Add link', exact: true }).click();
  await page
    .getByRole('dialog', { name: 'New link' })
    .getByRole('button', { name: /^Add a machine over SSH/ })
    .click();
  return page.getByRole('dialog', { name: 'Add a machine' });
}

async function enterTarget(page, target) {
  const dialog = await openAdd(page);
  const input = dialog.getByRole('textbox', { name: 'Or type an ssh target' });
  await input.click();
  await page.keyboard.type(target);
  await page.keyboard.press('Enter');
  return dialog;
}

async function addMachine(page, target) {
  const addDialog = await enterTarget(page, target);
  await addDialog.waitFor({ state: 'hidden', timeout: WAIT });
  const setupDialog = page.getByRole('dialog', { name: `Set up agents on ${target}`, exact: true });
  await setupDialog.getByRole('button', { name: 'Close', exact: true }).click({ timeout: WAIT });
  await setupDialog.waitFor({ state: 'hidden', timeout: WAIT });
}

async function disconnectPeer(server) {
  if (!server || server.c2.closed) return;
  const { machines } = await networkState(server);
  for (const { machine_id: machine } of machines) {
    const result = await server.c2.call('machines.disconnect', { machine });
    assert(result.ok, `disconnect: ${JSON.stringify(result)}`);
  }
}

async function launchPair({ theme, old = false } = {}) {
  const ssh = sshFixture();
  let a;
  let b;
  let local;
  let remote;
  const cleanup = async () => {
    try {
      // B stays live while cleanup verifies A. A retry from B would spawn a new
      // --link-stdio process naming A's profile after A's server has stopped.
      await disconnectPeer(b);
    } finally {
      await cleanupProfiles({ app: local, server: a }, { app: remote, server: b }).finally(
        ssh.cleanup,
      );
    }
  };
  try {
    const options = { electronProfile: true, restartByApp: true, serverEnv: ssh.env };
    a = await startServer('mutual-a', options);
    b = await startServer('mutual-b', options);
    await Promise.all([
      a.c2.call('serverSettings.patch', { patch: { networkSelfName: 'studio' } }),
      b.c2.call('serverSettings.patch', { patch: { networkSelfName: 'archive-workstation' } }),
    ]);
    ssh.targets({
      studio: { userData: a.userData },
      'archive-workstation': { userData: b.userData, old, inject: !old && ssh.inject },
    });
    if (theme) {
      const file = join(a.userData, 'settings.json');
      const config = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : { version: 1 };
      writeFileSync(file, JSON.stringify({ ...config, settings: { ...config.settings, theme } }));
    }
    local = await launchApp({ userDataDir: a.userData, openFolder: false, env: ssh.env });
    if (!old)
      remote = await launchApp({ userDataDir: b.userData, openFolder: false, env: ssh.env });
    return { a, b, local, remote, ssh, cleanup };
  } catch (error) {
    await cleanup();
    throw error;
  }
}

export async function launchOldMutualDialog(theme) {
  const fixture = await launchPair({ theme, old: true });
  try {
    const { a, b, local } = fixture;
    const added = await b.c2.call('link.sshAdd', {
      ssh: { target: 'studio', node: process.execPath, mainJs: MAIN, userData: a.userData },
    });
    assert(added.ok, 'the archive workstation did not establish its first link');
    const { machineId: bId } = await networkState(b);
    await eventually('studio did not accept the archive workstation', async () =>
      (await networkState(a)).links.some((link) => link.machineId === bId && link.state === 'up'),
    );
    const dialog = await enterTarget(local.page, 'archive-workstation');
    await dialog
      .getByRole('alert')
      .getByText('Update Conduit on archive-workstation to link both ways.', { exact: true })
      .waitFor({ timeout: WAIT });
    return { ...local, cleanup: fixture.cleanup };
  } catch (error) {
    await fixture.cleanup();
    throw error;
  }
}

async function echoSession(server) {
  const { sessionId } = await server.c2.call('sessions.create', {
    agentId: ECHO_AGENT,
    home: server.work,
    placement: { focus: false },
  });
  server.c2.notify('term.resize', { sessionId, cols: 100, rows: 30 });
  const started = await server.c2.call('sessions.start', { sessionId });
  assert(started.ok, 'echo session did not start');
  return sessionId;
}

async function typeInRemote(page, peerId, sessionId, marker) {
  await page.evaluate(() => {
    window.__terms ??= {};
  });
  const match = page
    .getByRole('tree', { name: 'Agents' })
    .locator(`[data-remote-id="remote:${peerId}:${sessionId}"]`);
  await match.locator('[data-agent-action="select"]').click({ timeout: WAIT });
  const terminal = page.locator('.remote-pane .xterm');
  await terminal.waitFor({ timeout: WAIT });
  const box = await terminal.boundingBox();
  assert(box && box.width > 0 && box.height > 0, 'remote terminal has no visible bounds');
  await terminal.click();
  await page.keyboard.type(marker);
  await page.keyboard.press('Enter');
  await eventually('remote input was not echoed', async () => {
    const lines = await logicalLines(page, `remote:${peerId}:${sessionId}`);
    // The raw PTY fixture emits an ECHO line per input chunk.
    return lines
      ?.filter((line) => line.startsWith('ECHO:'))
      .map((line) => line.slice('ECHO:'.length))
      .join('')
      .includes(marker);
  });
}

async function bothOnline(a, b, aId, bId, aSession, bSession) {
  await eventually('both dialed connections did not recover with their snapshots', async () => {
    const [x, y] = await Promise.all([networkState(a), networkState(b)]);
    return [
      [x, bId, bSession],
      [y, aId, aSession],
    ].every(
      ([state, id, session]) =>
        state.machines.some((machine) => machine.machine_id === id && machine.state === 'up') &&
        (session === undefined ||
          state.links
            .find((link) => link.machineId === id)
            ?.snapshot?.sessions.some((row) => row.sessionId === session)),
    );
  });
}

async function run() {
  const first = await launchPair();
  try {
    const { a, b, local, remote, ssh } = first;
    const [{ machineId: aId }, { machineId: bId }] = await Promise.all([
      networkState(a),
      networkState(b),
    ]);
    const [aSession, bSession] = await Promise.all([echoSession(a), echoSession(b)]);
    phase('Add each machine from its own dialog');
    await addMachine(local.page, 'archive-workstation');
    await addMachine(remote.page, 'studio');
    await bothOnline(a, b, aId, bId, aSession, bSession);
    await typeInRemote(local.page, bId, bSession, 'studio-to-archive');
    await typeInRemote(remote.page, aId, aSession, 'archive-to-studio');

    phase('Refuse a file request delivered on the dialed connection');
    writeFileSync(ssh.inject, aSession);
    await eventually('wrong-way file request did not reach Activity', () =>
      readAudit(a.userData).some(
        (event) =>
          event.kind === 'link.refused' &&
          event.peer === bId &&
          event.detail?.reason === 'direction',
      ),
    );

    phase('Recover both links after either server restarts');
    await a.restart();
    await bothOnline(a, b, aId, bId, aSession, bSession);
    await b.restart();
    await bothOnline(a, b, aId, bId, aSession, bSession);

    phase('Remove the outbound machine and retain its inbound control');
    await a.c2.call('machines.remove', { machineId: bId });
    const removed = await networkState(a);
    assert(
      !removed.machines.some((machine) => machine.machine_id === bId),
      'removed machine is still listed',
    );
    assert(
      removed.links.find((link) => link.machineId === bId)?.snapshot === null,
      'removed rows are still listed',
    );
    await typeInRemote(remote.page, aId, aSession, 'still-controls-studio');
    await a.restart();
    await eventually('removed endpoint was restored on restart', async () => {
      const state = await networkState(a);
      return (
        !state.machines.some((machine) => machine.machine_id === bId) &&
        state.links.some((link) => link.machineId === bId && link.state === 'up')
      );
    });
  } finally {
    await first.cleanup();
  }

  phase('Add both machines simultaneously');
  const second = await launchPair();
  try {
    const { a, b, local, remote } = second;
    const [{ machineId: aId }, { machineId: bId }] = await Promise.all([
      networkState(a),
      networkState(b),
    ]);
    await Promise.all([
      addMachine(local.page, 'archive-workstation'),
      addMachine(remote.page, 'studio'),
    ]);
    await bothOnline(a, b, aId, bId);
  } finally {
    await second.cleanup();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    await run();
    finishScenario(0);
  } catch (error) {
    console.error(error);
    finishScenario(1);
  }
}
