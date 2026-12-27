import assert from 'node:assert/strict';
import { finishScenario, openNeedsYou, phase } from '../../harness.mjs';
import { answerQuestion, askingAgent } from '../../helpers/asking-agent.mjs';
import { twoEngines } from '../../helpers/two-engines.mjs';

let code = 0;
try {
  await twoEngines('answer-unopened-machine', async (fixture) => {
    const { page } = fixture;
    phase('an agent works on the owner’s second computer, and nothing of it is open here');
    const agent = await askingAgent(fixture);
    for (const [view, folder, label, heard] of [
      ['Dashboard', 'denied', 'Deny', /denied/],
      ['Editor', 'allowed', 'Allow once', /^(?!.*(denied|timeout|null))/],
    ]) {
      await page
        .getByRole('radiogroup', { name: 'View', exact: true })
        .getByRole('radio', { name: view, exact: true })
        .click();
      phase(`its question comes here by itself in ${view}: ${label}`);
      const result = await agent.ask(agent.typedThere, folder);
      const bell = page.locator('.needs-bell');
      await page.getByRole('button', { name: 'Needs you, 1', exact: true }).waitFor();
      assert.equal(await page.locator('.xterm').count(), 0);
      assert.equal(await bell.getAttribute('aria-expanded'), 'false');
      assert.equal(await page.locator('.needs-dialog').count(), 0);
      await openNeedsYou(page);
      const rows = page.locator('.needs-dialog .needs-list [role="option"]');
      await rows.first().waitFor();
      assert.equal(await rows.count(), Number(await bell.locator('.topbar__badge').innerText()));
      await page.getByRole('button', { name: 'Sort, filter and show', exact: true }).click();
      const machine = page.getByRole('menuitem', { name: /^Machine/ });
      const byKeyboard = async () => {
        await machine.focus();
        await page.keyboard.press('ArrowRight');
      };
      for (const reach of [() => machine.click(), byKeyboard]) {
        await reach();
        const sub = page.getByRole('menu', { name: 'Machine', exact: true });
        const box = await sub.boundingBox();
        const width = await page.evaluate(() => window.innerWidth);
        assert(box.x >= 0 && box.x + box.width <= width, `${box.x} + ${box.width} of ${width}`);
        await page.keyboard.press('Escape');
        await sub.waitFor({ state: 'hidden' });
      }
      await page.keyboard.press('Escape');
      await page.keyboard.press('Escape');
      await page.locator('.needs-dialog').waitFor({ state: 'hidden' });
      await answerQuestion(page, label);
      assert.match(await result(), heard);
      assert.equal(await page.locator('.xterm').count(), 0);
    }
  });
} catch (error) {
  console.error(error);
  code = 1;
}
await finishScenario(code);
