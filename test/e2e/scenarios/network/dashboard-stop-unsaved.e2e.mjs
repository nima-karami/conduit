import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { finishScenario, phase, pollUntil, showRightView } from '../../harness.mjs';
import { ECHO_AGENT } from '../../helpers/net-helpers.mjs';
import { twoEngineDirectory } from '../../helpers/two-engines.mjs';
import { visibleBox } from '../../helpers/visible-box.mjs';
import { webAccount, webCloud } from '../../helpers/web-account.mjs';

const BEFORE = 'As it was';
const TYPED = 'Typed here. ';

async function stopWithUnsavedText({ cloud, peer, directory }) {
  const agents = [];
  for (const [name, file] of [
    ['Release notes', 'notes.txt'],
    ['Price list', 'prices.txt'],
  ]) {
    const path = join(peer.work, file);
    writeFileSync(path, BEFORE);
    const { sessionId } = await peer.c2.call('sessions.create', {
      agentId: ECHO_AGENT,
      home: peer.work,
      name,
    });
    assert((await peer.c2.call('sessions.start', { sessionId })).ok);
    agents.push({ name, file, path, sessionId });
  }
  const running = async ({ sessionId }) =>
    (await directory()).sessions.some((s) => s.session === sessionId && s.state !== 'ended');
  assert(
    await pollUntil(async () => (await running(agents[0])) && running(agents[1]), 30000),
    'The agents never came into the directory',
  );

  await webAccount(
    'dashboard-stop-unsaved',
    async ({ page, login }) => {
      const row = ({ name }) =>
        page
          .getByRole('region', { name: 'Agents', exact: true })
          .getByRole('treeitem')
          .filter({ hasText: name });
      const question = page.getByRole('alertdialog');
      const asks = async ({ file }) => {
        await visibleBox(page, question, 'The question about unsaved text');
        assert((await question.textContent()).includes(file), `${file} is not in the question`);
      };
      const answer = async (name) => {
        await question.getByRole('button', { name, exact: true }).click();
        await question.waitFor({ state: 'detached' });
      };
      async function typeInto(agent) {
        await row(agent).click();
        await showRightView(page, 'files');
        await page.locator('.filerow__name').filter({ hasText: agent.file }).first().click();
        const line = page
          .locator('.monaco-editor .view-lines')
          .getByText(BEFORE, { exact: true })
          .first();
        await line.click();
        await page.keyboard.press('Home');
        await page.keyboard.type(TYPED);
        await page
          .getByRole('radiogroup', { name: 'View' })
          .getByRole('radio', { name: 'Dashboard', exact: true })
          .click();
      }
      await login();
      const [saved, dropped] = agents;

      phase('Stop with the mouse asks about the text, and Cancel stops nothing');
      await typeInto(saved);
      await row(saved).click({ button: 'right' });
      await page.getByRole('menuitem', { name: 'Stop', exact: true }).click();
      await asks(saved);
      await answer('Cancel');
      assert(await running(saved), 'Cancel stopped the agent');
      assert.equal(readFileSync(saved.path, 'utf8'), BEFORE);

      phase('Stop with the keyboard from where Cancel left it, back with Escape, then Save');
      const stop = page.getByRole('menuitem', { name: 'Stop', exact: true });
      const menu = page.getByRole('menu');
      const stopByKeys = async () => {
        await page.keyboard.press('Shift+F10');
        const id = await stop.getAttribute('id');
        for (let i = 0; i < 10; i++) {
          if ((await menu.getAttribute('aria-activedescendant')) === id) break;
          await page.keyboard.press('ArrowDown');
        }
        assert.equal(await menu.getAttribute('aria-activedescendant'), id);
        await page.keyboard.press('Enter');
      };
      await stopByKeys();
      await asks(saved);
      await page.keyboard.press('Escape');
      await question.waitFor({ state: 'detached' });
      assert(await running(saved), 'Escape stopped the agent');
      await stopByKeys();
      await asks(saved);
      await answer('Save');
      assert(await pollUntil(async () => !(await running(saved)), 20000), 'It did not stop');
      assert.equal(readFileSync(saved.path, 'utf8'), TYPED + BEFORE);

      phase("Don't Save stops the agent and never offers the text again");
      await typeInto(dropped);
      await row(dropped).click({ button: 'right' });
      await stop.click();
      await asks(dropped);
      await answer("Don't Save");
      assert(await pollUntil(async () => !(await running(dropped)), 20000), 'It did not stop');
      await row(dropped).waitFor({ state: 'detached' });
      assert.equal(readFileSync(dropped.path, 'utf8'), BEFORE);
      assert.equal(await page.evaluate(() => sessionStorage.getItem('conduit.unsaved-text')), null);
      assert.equal(await page.getByText(/^Unsaved text of/).count(), 0);
    },
    cloud,
  );
}
let code = 0;
try {
  await twoEngineDirectory('dashboard-stop-unsaved', stopWithUnsavedText, {
    createCloud: webCloud,
  });
} catch (error) {
  console.error(error);
  code = 1;
}
await finishScenario(code);
