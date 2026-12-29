import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import {
  finishScenario,
  hcTerminalOf,
  logicalLines,
  openSession,
  ownHc,
  phase,
  pollUntil,
  showRightView,
} from '../../harness.mjs';
import { openMachine, runningAgent, showMachines } from '../../helpers/dashboard.mjs';
import { machineOption } from '../../helpers/machine-option.mjs';
import { ECHO_AGENT } from '../../helpers/net-helpers.mjs';
import { observeTerminals } from '../../helpers/people.mjs';
import { twoEngines } from '../../helpers/two-engines.mjs';

const REMOTE_OFF_MS = 2_000;
const CLOUD_LOSS_MS = 60_000;
const hasLine = async (page, id, text) =>
  (await logicalLines(page, id))?.some((line) => line.trim() === text);

let code = 0;
try {
  await twoEngines('terminal-cloud-loss', async (fixture) => {
    const { app, cloud, page, peer, remote, bName, directory, home } = fixture;
    const [localWindow] = await Promise.all([
      app.waitForEvent('window', { timeout: 30_000 }),
      page.evaluate(() => window.agentDeck.post({ type: 'win:new' })),
    ]);
    await localWindow.waitForFunction(() => !!window.agentDeck);
    await localWindow
      .getByRole('radiogroup', { name: 'View', exact: true })
      .getByRole('radio', { name: 'Editor', exact: true })
      .click();
    const localWork = join(dirname(home), 'local-work');
    mkdirSync(localWork);
    writeFileSync(join(localWork, 'kept-here.txt'), 'x');
    await observeTerminals(page, localWindow);
    const localId = await openSession(localWindow, { path: localWork });
    const proveLocal = async (marker) => {
      await localWindow.locator('.xterm:visible').click();
      await localWindow.keyboard.insertText(`echo ${marker}`);
      await localWindow.keyboard.press('Enter');
      assert(
        await pollUntil(() => hasLine(localWindow, localId, marker), 10_000),
        `The local shell did not run the command for ${marker}`,
      );
    };
    const name = 'Remote outage check';
    const { sessionId } = await peer.c2.call('sessions.create', {
      agentId: ECHO_AGENT,
      home: peer.work,
      name,
    });
    assert((await peer.c2.call('sessions.start', { sessionId })).ok);
    const remoteId = `machine:${remote}:${sessionId}`;
    const source = hcTerminalOf(peer.userData, sessionId);
    assert(source, 'The second Engine did not start a terminal');
    const showAtSource = (marker) => {
      const sent = ownHc(peer.userData, ['send', source.address, marker]);
      assert.equal(sent.status, 0, sent.out);
      return pollUntil(
        () => ownHc(peer.userData, ['read', source.address]).out.includes(`ECHO:${marker}`),
        8_000,
      );
    };
    const openRemote = async () => {
      const { content } = await showMachines(page);
      await openMachine(content, bName);
      const row = runningAgent(content, name);
      await row.click();
      assert(
        await pollUntil(() => hasLine(page, remoteId, 'E2E-READY'), 20_000),
        'One Dashboard click did not open the available remote terminal',
      );
    };

    await openRemote();
    await page.locator('.termpane:visible .xterm').click();
    await page.keyboard.insertText('beforeRemoteOff');
    assert(
      await pollUntil(() => hasLine(page, remoteId, 'ECHO:beforeRemoteOff'), 5_000),
      'The browser renderer did not send input to the open remote terminal',
    );
    await proveLocal('localBefore');
    phase('switch remote access off while both terminals are attached');
    const reason = page.getByText(/You no longer have access/);
    const offReason = page.getByText(/Remote access is off on that machine/);
    const switchedAt = performance.now();
    const off = await peer.c2.call('machine.change', { set: 'remoteAccess', to: false });
    assert.equal(off.value?.remoteAccess, false);
    const removed = await pollUntil(
      async () => (await logicalLines(page, remoteId)) === null && (await offReason.isVisible()),
      Math.max(0, REMOTE_OFF_MS - (performance.now() - switchedAt)),
      25,
    );
    const remoteOffElapsed = performance.now() - switchedAt;
    await proveLocal('localAfterRemoteOff');

    phase('restore remote access before taking the test Cloud away');
    const on = await peer.c2.call('machine.change', { set: 'remoteAccess', to: true });
    assert.equal(on.value?.remoteAccess, true);
    const restoredDirectory = await pollUntil(async () => {
      const view = await directory();
      return view.machines.some((m) => m.id === remote && m.online && m.remoteAccess) && view;
    }, 30_000);
    assert(restoredDirectory, 'The second Engine did not come back online');
    console.log(
      `[terminal-cloud-loss] reenabling made directory revision ${restoredDirectory.revision} available`,
    );
    await openRemote();

    phase('browse that computer from New agent, straight after another off and on');
    mkdirSync(join(peer.work, 'browse-me'), { recursive: true });
    for (const to of [false, true]) {
      assert((await peer.c2.call('machine.change', { set: 'remoteAccess', to })).ok);
      if (!to)
        assert(
          await pollUntil(async () => (await logicalLines(page, remoteId)) === null, 10_000),
          'Remote access off did not close the remote terminal',
        );
    }
    await page.getByRole('button', { name: 'New agent', exact: true }).first().click();
    const dialog = page.getByRole('dialog', { name: 'New agent', exact: true });
    await dialog.getByRole('button', { name: 'Machine', exact: true }).click();
    await machineOption(page, bName).click();
    await dialog.getByRole('button', { name: 'Browse', exact: true }).click();
    const browser = page.getByRole('dialog', { name: 'Choose a folder' });
    await browser.getByRole('option', { name: /browse-me/ }).waitFor({ timeout: 20_000 });
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'hidden' });
    await openRemote();

    // Never looked at until the Cloud is gone, so its Files tree has nothing to show.
    const unread = join(dirname(peer.work), 'unread-work');
    mkdirSync(unread, { recursive: true });
    await peer.c2.call('sessions.create', {
      agentId: ECHO_AGENT,
      home: unread,
      name: 'Unread outage check',
    });
    await page.getByRole('treeitem', { name: /Unread outage check/ }).waitFor({ timeout: 20_000 });

    const terminal = page.locator('.termpane:visible .xterm');
    const cloudReason = page
      .locator('.term-paused__label:visible')
      .getByText('Can’t reach Conduit Cloud.', { exact: true });
    const cutoffInput = 'ignoredDuringCloudLoss';
    const resumedInput = 'acceptedAfterCloudRestore';
    const afterCutoff = 'sourceAfterCloudLoss';
    const reads = () => ownHc(peer.userData, ['read', source.address]).out;

    phase('interrupt Cloud with both terminals open');
    await terminal.click();
    const lostAt = performance.now();
    cloud.setAvailable(false);
    const pausedAt = await pollUntil(
      async () => (await cloudReason.isVisible()) && performance.now(),
      CLOUD_LOSS_MS,
      25,
    );
    assert(
      pausedAt && pausedAt - lostAt <= CLOUD_LOSS_MS,
      'The remote view did not pause at the cutoff',
    );
    const outageWording = await cloudReason.innerText();
    await proveLocal('localDuringCloudLoss');
    phase('files: this computer loads, the other one says why it cannot');
    await showRightView(localWindow, 'files');
    await localWindow.getByRole('treeitem', { name: /kept-here/ }).waitFor({ timeout: 15_000 });
    await page.getByRole('treeitem', { name: /Unread outage check/ }).click();
    await showRightView(page, 'files');
    const tree = page.locator('.files-section__tree:visible');
    assert(
      await pollUntil(async () => /Can’t reach Conduit Cloud/.test(await tree.innerText()), 15_000),
      `the Files tree of the other computer shows: ${await tree.innerText()}`,
    );

    // Probe the boundary measured from the real interruption, not from the reconnect message.
    const untilCutoff = Math.max(0, lostAt + CLOUD_LOSS_MS - performance.now());
    await pollUntil(() => performance.now() >= lostAt + CLOUD_LOSS_MS, untilCutoff + 250, 25);
    assert(
      await cloudReason.isVisible(),
      'The remote terminal became active during the Cloud outage',
    );
    await page.keyboard.insertText(cutoffInput);
    const refused = await page.evaluate(
      async ({ to, name }) => {
        const network = window.agentDeck.network;
        const id = crypto.randomUUID();
        const open = await network.invoke({ op: 'open', id, to, kind: 'terminal', name });
        if (!open.ok) return open.error;
        try {
          const sent = await network.invoke({
            op: 'send',
            id,
            body: JSON.stringify({ t: 'attach', cols: 80, rows: 24 }),
          });
          return sent.ok ? null : sent.error;
        } finally {
          await network.invoke({ op: 'close', id });
        }
      },
      { to: remote, name: sessionId },
    );
    assert(refused, 'A new remote terminal request succeeded after the cutoff');
    assert(
      !reads().includes(cutoffInput),
      'Input typed during the outage reached the remote shell',
    );
    const deliveries = cloud.relayed.frames;
    assert(await showAtSource(afterCutoff), 'The remote shell did not print its cutoff marker');
    assert.equal(cloud.relayed.frames, deliveries, 'A relay frame was forwarded after the cutoff');
    assert(
      await hasLine(page, remoteId, 'ECHO:beforeRemoteOff'),
      'The last visible output was lost',
    );
    assert(
      !(await hasLine(page, remoteId, `ECHO:${afterCutoff}`)),
      'The paused terminal showed new output',
    );
    await proveLocal('localAfterCloudLoss');

    if (process.env.E2E_ARTIFACT_DIR) {
      mkdirSync(process.env.E2E_ARTIFACT_DIR, { recursive: true });
      await page.screenshot({ path: join(process.env.E2E_ARTIFACT_DIR, 'files-unreachable.png') });
    }
    await page.getByRole('treeitem', { name: /Remote outage check/ }).click();

    phase('restore the Cloud and resume the same remote view');
    cloud.setAvailable(true);
    assert(
      await pollUntil(async () => !(await cloudReason.isVisible()), 30_000),
      'The remote view did not resume',
    );
    assert(await showAtSource('sourceAfterRestore'), 'The remote PTY did not resume');
    assert(
      await pollUntil(() => hasLine(page, remoteId, 'ECHO:sourceAfterRestore'), 10_000),
      'The same remote view did not receive fresh output',
    );
    assert(
      !reads().includes(cutoffInput),
      'Input typed during the outage was replayed after reconnect',
    );
    await terminal.click();
    await page.keyboard.insertText(resumedInput);
    const accepted = () => reads().split(`ECHO:${resumedInput}`).length - 1;
    assert(
      await pollUntil(() => accepted() > 0, 10_000),
      'The remote shell did not accept input after Cloud returned',
    );

    phase('revoke the machine while Cloud is unreachable and restore Cloud');
    cloud.setAvailable(false);
    assert(
      await pollUntil(() => cloudReason.isVisible(), 15_000),
      'The second outage did not pause the remote view',
    );
    cloud.revoke(remote);
    cloud.setAvailable(true);
    assert(
      await pollUntil(
        async () => (await logicalLines(page, remoteId)) === null && (await reason.isVisible()),
        30_000,
      ),
      'A previously open remote view survived a revocation that happened during the outage',
    );
    await proveLocal('localAfterRevocation');
    assert(
      !reads().includes(cutoffInput),
      'The remote shell recorded input typed during the outage',
    );
    assert.equal(accepted(), 1, 'The remote shell did not record the resumed input exactly once');

    const artifacts = process.env.E2E_ARTIFACT_DIR;
    if (artifacts) {
      mkdirSync(artifacts, { recursive: true });
      writeFileSync(
        join(artifacts, 'terminal-cloud-loss-measurements.json'),
        JSON.stringify(
          {
            remoteOffMs: removed ? Math.round(remoteOffElapsed) : null,
            cloudPausedMs: Math.round(pausedAt - lostAt),
            outageWording,
            newRemoteRequestRefusal: refused,
            framesForwardedAfterCutoff: 0,
            inputReplayed: false,
            postRestoreInputCountAtSource: accepted(),
            resumedInPlace: true,
            closedAfterRevocation: true,
          },
          null,
          2,
        ),
      );
    }
    assert(
      removed && remoteOffElapsed <= REMOTE_OFF_MS,
      'Remote access off did not close the remote terminal with a reason within two seconds',
    );
  });
} catch (error) {
  console.error(error);
  code = 1;
}
await finishScenario(code);
