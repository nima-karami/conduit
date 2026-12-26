import assert from 'node:assert/strict';
import { finishScenario, hcTerminalOf, ownHc, phase, pollUntil } from '../../harness.mjs';
import { showMachines } from '../../helpers/dashboard.mjs';
import { ECHO_AGENT } from '../../helpers/net-helpers.mjs';
import { twoEngines } from '../../helpers/two-engines.mjs';

let exitCode = 0;
try {
  await twoEngines('remote-session-edits', async ({ page, peer, remote, bName }) => {
    const name = 'Remote notes';
    const { sessionId } = await peer.c2.call('sessions.create', {
      name,
      agentId: ECHO_AGENT,
      home: peer.work,
    });
    assert((await peer.c2.call('sessions.start', { sessionId })).ok);
    const { content } = await showMachines(page);
    await content
      .getByRole('article', { name: bName, exact: true })
      .getByRole('button', { name, exact: true })
      .click();
    const row = page.locator(`.session[data-sessionid="machine:${remote}:${sessionId}"]`);
    const snapshot = () => peer.c2.call('events.subscribe');
    const choose = async (label) => {
      await row.click({ button: 'right' });
      await page.getByRole('menuitem', { name: label, exact: true }).click();
    };
    phase('duplicate on the source computer');
    await choose('Duplicate agent');
    assert(
      await pollUntil(
        async () =>
          (await snapshot()).sessions.some(
            (item) =>
              item.id !== sessionId && item.name.includes(name) && item.status === 'running',
          ),
        30000,
      ),
      'The copy did not start on the second computer.',
    );
    phase('move under another session on the source computer');
    const { sessionId: parentId } = await peer.c2.call('sessions.create', {
      name: 'Remote parent',
      agentId: ECHO_AGENT,
      home: peer.work,
    });
    assert((await peer.c2.call('sessions.start', { sessionId: parentId })).ok);
    await page.locator(`.session[data-sessionid="machine:${remote}:${parentId}"]`).waitFor();
    await row.click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Move under…', exact: true }).hover();
    await page.getByRole('menuitem', { name: 'Remote parent', exact: true }).click();
    assert(
      await pollUntil(
        async () =>
          (await snapshot()).sessions.some(
            (item) => item.id === sessionId && item.treeParentId === parentId,
          ),
        30000,
      ),
      'The second computer did not reparent the session.',
    );
    phase('the agent’s whole menu fits the window');
    await row.click({ button: 'right' });
    const close = page.getByRole('menuitem', { name: 'Close', exact: true });
    await close.waitFor();
    const box = await close.boundingBox();
    assert(box.y + box.height <= (await page.evaluate(() => innerHeight)));
    const clipped = await page
      .getByRole('menu')
      .first()
      .evaluate((node) => node.scrollHeight - node.clientHeight);
    assert.equal(clipped, 0, 'the menu has room in the window and must not scroll');
    await page.keyboard.press('Escape');
    await close.waitFor({ state: 'hidden' });
    phase('relaunch a stopped session on the source computer');
    const terminal = hcTerminalOf(peer.userData, sessionId);
    assert(terminal);
    const stop = ownHc(peer.userData, ['send', terminal.address, 'exit-23']);
    assert.equal(stop.status, 0, stop.out);
    assert(
      await pollUntil(
        async () =>
          (await snapshot()).sessions.some(
            (item) => item.id === sessionId && item.status === 'exited',
          ),
        30000,
      ),
      'The agent did not exit.',
    );
    // The menu offers Relaunch only once this window has heard of the exit too.
    await row.and(page.locator('.session--stopped')).waitFor();
    await choose('Relaunch');
    assert(
      await pollUntil(
        async () =>
          (await snapshot()).sessions.some(
            (item) => item.id === sessionId && item.status === 'running',
          ),
        30000,
      ),
      'The second computer did not relaunch the session.',
    );
    phase('send an immediate timed message on the source computer');
    await choose('Timed message…');
    const composer = page.locator('.tmdlg');
    await composer.locator('.tmdlg__input').fill('Remote send now');
    await composer.getByRole('button', { name: 'Send now', exact: true }).first().click();
    await composer.waitFor({ state: 'hidden' });
    assert(
      await pollUntil(async () => {
        const terminal = hcTerminalOf(peer.userData, sessionId);
        if (!terminal) return false;
        const screen = ownHc(peer.userData, ['read', terminal.address]);
        return screen.status === 0 && screen.out.includes('ECHO:Remote send now');
      }, 10000),
      'The terminal on the second computer did not receive the message.',
    );
    phase('schedule a timed message on the source computer');
    await choose('Timed message…');
    const dialog = page.locator('.tmdlg');
    const message = 'Check remote notes';
    await dialog.locator('.tmdlg__input').fill(message);
    await dialog.getByRole('button', { name: 'Schedule', exact: true }).click();
    assert(
      await pollUntil(
        async () =>
          (await snapshot()).timers.schedules.some(
            (timer) => timer.sessionId === sessionId && timer.message === message,
          ),
        30000,
      ),
      'The second computer did not store the timed message.',
    );
  });
} catch (error) {
  console.error(error);
  exitCode = 1;
}
await finishScenario(exitCode);
