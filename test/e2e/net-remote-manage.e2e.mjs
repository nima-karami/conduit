import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  assert,
  captureFailure,
  cleanupProfiles,
  finishScenario,
  launchApp,
  phase,
  pollUntil,
} from './harness.mjs';
import { addSshMachine, appServerClient } from './net-app-helpers.mjs';
import { ECHO_AGENT, networkState, startServer } from './net-helpers.mjs';
import { linkedAgentsEnv, linkedAgentsProfile } from './net-remote-agents.e2e.mjs';

const WAIT = 15_000;
export const MANAGE_SCENES = [
  'links-agents-row-menu-full',
  'links-agents-row-menu-old',
  'links-manage-failed',
];

export async function runRemoteManage({ theme, legacy = false, prepare, capture } = {}) {
  let launched;
  let peer;
  let client;
  let peerWindow;
  const userDataDir = linkedAgentsProfile(theme);
  try {
    peer = await startServer('manage-peer', { electronProfile: !capture && !legacy });
    launched = await launchApp({
      userDataDir,
      openFolder: false,
      env: linkedAgentsEnv(legacy),
    });
    await prepare?.(launched);
    client = await appServerClient(userDataDir);
    const name = 'Remote worker';
    const { sessionId } = await peer.c2.call('sessions.create', {
      agentId: ECHO_AGENT,
      home: peer.work,
      name,
    });
    assert(
      (await peer.c2.call('sessions.start', { sessionId })).ok,
      'peer could not start the test agent',
    );
    const { bId } = await addSshMachine(client, peer, WAIT);
    const { page } = launched;
    page.setDefaultTimeout(WAIT);
    const row = page.locator(`[data-remote-id="remote:${bId}:${sessionId}"]`);
    const menu = () => page.getByRole('menuitem');
    const item = (name) => page.getByRole('menuitem', { name, exact: true });
    const peerRow = async () =>
      (await peer.c2.call('events.subscribe')).sessions.find((session) => session.id === sessionId);
    const waitFor = async (label, check) => assert(await pollUntil(check, WAIT, 50), label);
    await row.waitFor({ state: 'visible' });
    await row.click({ button: 'right' });

    if (legacy) {
      await item('How to update').waitFor({ state: 'visible' });
      assert(
        (await item('Open').isVisible()) && (await item('Close').isVisible()),
        'legacy Open or Close is missing',
      );
      assert((await item('Rename').count()) === 0, 'legacy menu offers Rename');
      await capture?.('links-agents-row-menu-old', launched);
      if (!capture) {
        await item('How to update').click();
        await page
          .getByText(/Install the latest Conduit on .* then disconnect and reconnect this link/)
          .waitFor();
      }
      return;
    }

    phase('the full remote row menu exposes only supported actions');
    await item('Move to space').waitFor({ state: 'visible' });
    assert(await item('New agent here').isVisible(), 'remote menu is missing New agent here');
    assert(
      !(await menu().allTextContents()).some((text) => /Pin|split|Move to window/.test(text)),
      'remote menu exposes a local action',
    );
    await capture?.('links-agents-row-menu-full', launched);
    await page.keyboard.press('Escape');

    if (!capture) peerWindow = await launchApp({ userDataDir: peer.userData, openFolder: false });
    const peerUiRow = peerWindow?.page.locator(`[role="treeitem"][data-sessionid="${sessionId}"]`);
    await peerUiRow?.waitFor({ timeout: WAIT });
    phase('rename by F2, then move by menu and drag');
    await row.press('F2');
    const rename = page.getByRole('textbox', { name: `Rename ${name}` });
    await rename.fill('Renamed worker');
    await rename.press('Enter');
    await waitFor(
      'the rename did not reach B',
      async () => (await peerRow())?.name === 'Renamed worker',
    );
    await peerUiRow?.getByText('Renamed worker', { exact: true }).waitFor({ timeout: WAIT });
    const { id: target } = await peer.c2.call('projects.create', { name: 'Remote work' });
    const space = page.locator('[data-space-id]').filter({ hasText: 'Remote work' });
    await space.waitFor({ state: 'visible' });
    await row.click({ button: 'right' });
    await item('Move to space').hover();
    if (capture) {
      await item('Remote work').waitFor({ state: 'visible' });
      await peer.c2.call('projects.delete', { id: target });
      await space.waitFor({ state: 'hidden' });
      await item('Remote work').click();
      await page
        .getByRole('button', { name: 'Try again', exact: true })
        .waitFor({ state: 'visible' });
      assert(!(await peerRow())?.projectId, 'a refused move changed the remote membership');
      await capture('links-manage-failed', launched);
      return;
    }
    await item('Remote work').click();
    await waitFor('the move did not reach B', async () => (await peerRow())?.projectId === target);
    await peerWindow?.page.locator(`[data-space-id="${target}"]`).click({ timeout: WAIT });
    await peerUiRow?.waitFor({ state: 'visible', timeout: WAIT });
    await row.waitFor({ state: 'visible' });
    const { sessionId: unfiled } = await peer.c2.call('sessions.create', {
      agentId: ECHO_AGENT,
      home: peer.work,
      name: 'Unfiled worker',
    });
    const noSpace = page.locator('[data-space-id="no-space"]');
    await noSpace.waitFor({ state: 'visible', timeout: WAIT });
    // The new worker can switch from Idle to Working between hover and mouse-down,
    // putting a group header under the pointer. Keep it outside the source view.
    const unfiledRow = page.locator(`[data-remote-id="remote:${bId}:${unfiled}"]`);
    await unfiledRow.waitFor();
    await space.click();
    await unfiledRow.waitFor({ state: 'hidden' });
    await row.hover();
    const dropBounds = await noSpace.boundingBox();
    assert(dropBounds, 'No space has no drop bounds');
    await page.mouse.down();
    try {
      const x = dropBounds.x + dropBounds.width / 2;
      const y = dropBounds.y + dropBounds.height / 2;
      await page.mouse.move(x, y, { steps: 8 });
      // Chromium needs a second move over the target to deliver dragover.
      await page.mouse.move(x + 2, y);
      await page.locator('[data-space-id="no-space"].space--drop').waitFor();
    } finally {
      await page.mouse.up();
    }
    await waitFor(
      'drag to No space did not clear B membership',
      async () => !(await peerRow())?.projectId,
    );

    await row.waitFor({ state: 'hidden' });
    await page.locator('[data-space-id="all"]').click();
    await row.waitFor();
    await peerWindow?.page.locator('[data-space-id="no-space"]').click({ timeout: WAIT });
    await peerUiRow?.waitFor({ state: 'visible', timeout: WAIT });

    phase('relaunch and close a stopped remote agent');
    const stop = async () => {
      const view = await client.call('remote.attach', { machineId: bId, sessionId });
      await client.call('remote.input', { machineId: bId, sessionId, data: 'exit-23\r' });
      await client.call('remote.detach', { viewId: view.viewId });
      await waitFor('the agent did not stop', async () => (await peerRow())?.status === 'exited');
      await waitFor(
        'the stopped snapshot did not reach A',
        async () =>
          (await networkState({ c2: client })).links
            .find((link) => link.machineId === bId)
            ?.snapshot?.sessions.find((session) => session.sessionId === sessionId)?.status ===
          'exited',
      );
      const stopped = page.locator('[data-agent-group="stopped"]');
      await stopped.waitFor();
      if ((await stopped.getAttribute('aria-expanded')) === 'false') await stopped.click();
      await row.waitFor({ state: 'visible' });
    };
    await stop();
    await row.click({ button: 'right' });
    await item('Relaunch').click();
    await waitFor(
      'B did not relaunch the agent',
      async () => (await peerRow())?.status === 'running',
    );
    await stop();
    await row.click({ button: 'right' });
    await item('Close').click();
    await waitFor('B still has the closed agent', async () => (await peerRow()) === undefined);
    await row.waitFor({ state: 'hidden' });
    await peerUiRow?.waitFor({ state: 'hidden', timeout: WAIT });
  } catch (error) {
    if (launched) await captureFailure();
    throw error;
  } finally {
    client?.close();
    await cleanupProfiles({ app: launched }, { app: peerWindow, server: peer });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  let code = 0;
  try {
    await runRemoteManage();
    await runRemoteManage({ legacy: true });
  } catch (error) {
    console.error('[net-remote-manage] FAIL', error);
    code = 1;
  }
  await finishScenario(code);
}
