import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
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
import { networkState, pairServers, readAudit, startServer } from './net-helpers.mjs';
import { linkedAgentsEnv, linkedAgentsProfile } from './net-remote-agents.e2e.mjs';

const WAIT = 20_000;
export const START_SCENES = [
  'links-start-machine',
  'links-start-folders',
  'links-start-folder-missing',
];

export async function runRemoteStart({ theme, prepare, capture } = {}) {
  let launched;
  let client;
  let peer;
  let guest;
  const userDataDir = linkedAgentsProfile(theme);
  const dropFile = join(userDataDir, 'drop-agent-reply');
  try {
    peer = await startServer('start-peer', { withOwnerKey: true });
    mkdirSync(join(peer.work, 'nested'));
    launched = await launchApp({
      userDataDir,
      openFolder: false,
      env: { ...linkedAgentsEnv(), FAKE_SSH_DROP_AGENT_REPLY_FILE: dropFile },
    });
    await prepare?.(launched);
    const { page } = launched;
    page.setDefaultTimeout(WAIT);
    client = await appServerClient(userDataDir);
    await client.call('events.subscribe');
    await client.call('serverSettings.patch', { patch: { networkSelfName: 'Controller' } });
    const { bId } = await addSshMachine(client, peer, WAIT);
    assert(
      await pollUntil(
        async () =>
          (await networkState({ c2: client })).links
            .find((link) => link.machineId === bId)
            ?.snapshot?.agents.some((agent) => agent.label === 'Echo'),
        WAIT,
        50,
      ),
      'B did not publish its agent catalogue',
    );
    const modal = page.getByRole('dialog', { name: 'New session', exact: true });
    const chooseMachineAndAgent = async () => {
      await page
        .locator('.sidebar')
        .getByRole('button', { name: 'New agent', exact: true })
        .click();
      const machine = modal.getByRole('combobox', { name: 'Machine' });
      await machine.press('End');
      await machine.press('Enter');
      assert((await machine.inputValue()) === bId, 'keyboard machine choice did not select B');
      await modal.getByRole('button', { name: 'Remote agent' }).click();
      await page.getByRole('menuitem', { name: 'Echo', exact: true }).click();
    };
    const browse = async () => {
      await modal.getByRole('button', { name: 'Add folder…' }).click();
      const path = modal.getByRole('textbox', { name: 'Remote folder path' });
      await path.fill(peer.work);
      await modal.getByRole('button', { name: 'Go', exact: true }).click();
      const list = modal.getByRole('listbox', { name: 'Remote folders' });
      await list.getByRole('option', { name: 'nested' }).waitFor({ state: 'visible' });
      return list;
    };
    const pickFolder = async () => {
      const list = await browse();
      await list.press('ArrowDown');
      await list.press('ArrowDown');
      await list.press('Enter');
      await modal
        .getByRole('textbox', { name: 'Remote folder path' })
        .waitFor({ state: 'visible' });
      assert(
        await pollUntil(
          async () =>
            (
              await modal.getByRole('textbox', { name: 'Remote folder path' }).inputValue()
            ).endsWith('nested'),
          WAIT,
          40,
        ),
        'Enter did not open the selected folder',
      );
      await modal.getByRole('button', { name: 'Use this folder' }).click();
    };
    const setName = (name) => modal.getByRole('textbox', { name: 'Name' }).fill(name);
    const start = () => modal.getByRole('button', { name: 'Start session', exact: true }).click();
    const sessionsNamed = async (name) =>
      (await peer.c2.call('events.subscribe')).sessions.filter((session) => session.name === name);
    const waitFor = async (label, test) => assert(await pollUntil(test, WAIT, 60), label);

    phase('choose a linked machine and browse its folders with the keyboard');
    await chooseMachineAndAgent();
    await capture?.('links-start-machine', launched);
    if (capture) {
      await browse();
      await capture('links-start-folders', launched);
      await modal
        .getByRole('textbox', { name: 'Remote folder path' })
        .fill(join(peer.work, 'absent'));
      await modal.getByRole('button', { name: 'Go', exact: true }).click();
      await modal.getByText('Folder not found or unavailable.').waitFor({ state: 'visible' });
      await capture('links-start-folder-missing', launched);
      return;
    }
    await pickFolder();
    await setName('Linked worker');
    await start();
    await modal.waitFor({ state: 'hidden' });
    const [linked] = await sessionsNamed('Linked worker');
    assert(linked?.home.endsWith('nested'), 'linked agent did not use B’s selected home');
    assert(
      readAudit(peer.userData).some(
        (entry) =>
          entry.kind === 'agent.manage' &&
          entry.target === 'Linked worker' &&
          entry.peerName === 'Controller',
      ),
      'B did not audit the remote start with A’s name',
    );
    const view = await client.call('remote.attach', { machineId: bId, sessionId: linked.id });
    const terminalOutput = () =>
      view.firstPaint +
      client.events
        .filter((event) => event.type === 'remote.data' && event.data.viewId === view.viewId)
        .map((event) => event.data.data)
        .join('');
    await waitFor('remote agent did not start its echo program', () =>
      terminalOutput().includes('E2E-READY'),
    );
    await client.call('remote.detach', { viewId: view.viewId });

    phase('a guest-shared space asks for consent before starting');
    guest = await startServer('start-guest', { withOwnerKey: true });
    for (const host of [peer, guest])
      await host.c2.call('serverSettings.patch', {
        patch: { networkBindHost: '127.0.0.1', networkPort: 0 },
      });
    const pairing = await pairServers(peer, guest, { guest: true });
    const { id: spaceId } = await peer.c2.call('projects.create', { name: 'Guest work' });
    const guestLink = (await networkState(peer)).links.find(
      (link) => link.machineId === pairing.bId,
    );
    assert(guestLink?.trust === 'guest', 'B has no guest link');
    await peer.c2.call('shares.setSpaceLevel', {
      linkId: guestLink.linkId,
      spaceId,
      level: 'message',
      confirmed: true,
    });
    await page
      .locator('[data-space-id]')
      .filter({ hasText: 'Guest work' })
      .waitFor({ state: 'visible' });
    await chooseMachineAndAgent();
    await pickFolder();
    await setName('Cancelled worker');
    await modal.getByRole('button', { name: 'No space', exact: true }).click();
    await page.getByRole('menuitemradio', { name: 'Guest work', exact: true }).click();
    await start();
    const prompt = page.getByRole('alertdialog', { name: 'Start in “Guest work”?' });
    await prompt.getByText(/will be able to message it/).waitFor({ state: 'visible' });
    await prompt.getByRole('button', { name: 'Cancel', exact: true }).click();
    assert(
      (await sessionsNamed('Cancelled worker')).length === 0,
      'cancelled consent created a session',
    );
    await modal.getByRole('button', { name: 'Cancel', exact: true }).click();

    phase('lose the start reply after B launches, reconnect and retry without a duplicate');
    await chooseMachineAndAgent();
    await pickFolder();
    await setName('Retry worker');
    writeFileSync(dropFile, 'start');
    await start();
    const retry = modal.getByRole('button', { name: 'Try again', exact: true });
    await retry.waitFor({ state: 'visible' });
    await waitFor(
      'B did not start before the link closed',
      async () => (await sessionsNamed('Retry worker')).length === 1,
    );
    await waitFor('the linked machine did not reconnect', async () => await retry.isEnabled());
    await retry.click();
    await modal.waitFor({ state: 'hidden' });
    assert((await sessionsNamed('Retry worker')).length === 1, 'retry created a second session');
    assert(
      readAudit(peer.userData).filter(
        (entry) => entry.kind === 'agent.manage' && entry.target === 'Retry worker',
      ).length === 1,
      'retry recorded a second launch',
    );
  } catch (error) {
    if (launched) await captureFailure();
    throw error;
  } finally {
    client?.close();
    await cleanupProfiles({ app: launched }, { server: peer }, { server: guest });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  let code = 0;
  try {
    await runRemoteStart();
  } catch (error) {
    console.error('[net-remote-start] FAIL', error);
    code = 1;
  }
  await finishScenario(code);
}
