import assert from 'node:assert/strict';
import { finishScenario, phase, pollUntil } from '../../harness.mjs';
import { openAgentOnMachine } from '../../helpers/dashboard.mjs';
import { ECHO_AGENT } from '../../helpers/net-helpers.mjs';
import { giveControl, withSharedMachine } from '../../helpers/people.mjs';
import { pauseOverlaySpinners } from '../../hidden-window-frames.mjs';

let code = 0;
try {
  await withSharedMachine('guest-session-menu', async (fixture) => {
    const { peer, remote, guest, bName } = fixture;
    const { page } = guest;
    const { sessionId } = await peer.c2.call('sessions.create', {
      agentId: ECHO_AGENT,
      home: peer.work,
      name: 'Shared terminal',
    });
    await peer.c2.call('sessions.start', { sessionId });
    await openAgentOnMachine(page, bName, 'Shared terminal');
    await page.locator('.xterm:visible').waitFor();
    // The palette blurs what is behind it, and the working spinner moves there.
    await pauseOverlaySpinners(page);
    phase('The guest’s palette omits remote language and trust commands');
    await page.getByRole('button', { name: /Search sessions, agents, files/i }).click();
    const palette = page.locator('.palette__input');
    for (const [query, label] of [
      ['>Workspace Trust', /Workspace Trust/],
      ['language server', /Restart .* language server/],
    ]) {
      await palette.fill(query);
      assert.equal(await page.locator('.palette__title').filter({ hasText: label }).count(), 0);
    }
    // The first Escape empties the field, the second closes.
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    await palette.waitFor({ state: 'hidden' });
    const row = page.locator(`.session[data-sessionid="machine:${remote}:${sessionId}"]`);
    const tab = page.locator('button.tab[data-tabid]').first();
    const item = (name) => page.getByRole('menuitem', { name, exact: true });
    const blocked = async (name) => {
      const entry = item(name);
      await entry.waitFor();
      assert(await entry.isDisabled(), name);
      assert(await entry.evaluate((el) => el.closest('[title]')?.title), name);
    };
    const close = async () => {
      await page.keyboard.press('Escape');
      await page.locator('.ctxmenu').waitFor({ state: 'hidden' });
    };
    phase('View on the session and terminal tab');
    for (const target of [row, tab]) {
      await target.click({ button: 'right' });
      for (const name of ['Rename', 'Timed message…', 'Duplicate agent']) await blocked(name);
      assert.equal(await item('Move to new window').count(), 0);
      if (target === row)
        for (const name of ['Permissions', 'Move to space…', 'Close', 'Close all'])
          await blocked(name);
      else await blocked('Close session');
      await close();
    }
    phase('Control allows closing and names the owner and computer');
    await giveControl(fixture);
    assert(
      await pollUntil(
        async () =>
          (await guest.directory()).sessions.some(
            (s) => s.session === sessionId && s.access === 'control',
          ),
        15000,
      ),
    );
    await row.click({ button: 'right' });
    await blocked('Duplicate agent');
    await blocked('Permissions');
    assert(await item('Rename').isEnabled());
    await item('Close all').click();
    const dialog = page.getByRole('alertdialog');
    const text = await dialog.innerText();
    assert(text.includes(bName), text);
    assert(text.includes('Owner'), text);
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await row.waitFor();
  });
} catch (error) {
  console.error(error);
  code = 1;
}
await finishScenario(code);
