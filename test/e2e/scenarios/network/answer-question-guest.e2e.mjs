// The question of an agent on the shared second computer, for a guest: View shows nothing of it,
// Control may answer.
import assert from 'node:assert/strict';
import { finishScenario, openNeedsYou, phase } from '../../harness.mjs';
import { openAgentOnMachine } from '../../helpers/dashboard.mjs';
import { startAgent } from '../../helpers/net-helpers.mjs';
import { giveControl } from '../../helpers/people.mjs';
import { questionElsewhere } from '../../helpers/question-elsewhere.mjs';

let code = 0;
try {
  await questionElsewhere('answer-question-guest', async (fixture) => {
    const { page, browser, guest, peer, until, asks, fromBell, send, gone } = fixture;
    phase('a guest with View sees neither the question nor its words');
    await asks({ kind: 'text', title: 'Secret plan?', body: 'Do not show this', wait_s: 0 });
    await page.getByRole('button', { name: 'Needs you, 1', exact: true }).waitFor();
    // Sent after the question: once the guest has it, anything they were to get about the
    // question has arrived too.
    const marker = await startAgent(fixture.peer, [], 'Marker');
    await openAgentOnMachine(guest.page, fixture.bName, 'Marker');
    await guest.page.locator('.xterm:visible').waitFor();
    await fixture.peer.c2.call('sessions.mutate', {
      sessionId: marker.sessionId,
      mutation: { op: 'rename', name: 'Marker renamed' },
    });
    await guest.page.getByText('Marker renamed', { exact: true }).first().waitFor();
    await openNeedsYou(guest.page);
    assert.equal(await guest.page.locator('.needs-bell .topbar__badge').count(), 0);
    assert.equal(await guest.page.getByText(/Secret plan|Do not show this/).count(), 0);
    await guest.page.keyboard.press('Escape');

    phase('a guest with Control may answer it');
    await giveControl(fixture);
    await guest.page.getByRole('button', { name: 'Needs you, 1', exact: true }).waitFor();
    const open = await fromBell(guest.page, 'Secret plan?');
    await open.getByRole('textbox', { name: 'Your answer', exact: true }).click();
    await guest.page.keyboard.type('From Sam');
    await send(open);
    const state = async () => (await peer.c2.call('events.subscribe')).mcp.requests;
    await until('Sam’s answer never arrived', async () =>
      (await state()).ended.some((r) => r.answer?.text === 'From Sam'),
    );
    await gone(guest.page);
    await gone(page);
    await gone(browser);
  });
} catch (error) {
  console.error(error);
  code = 1;
}
await finishScenario(code);
