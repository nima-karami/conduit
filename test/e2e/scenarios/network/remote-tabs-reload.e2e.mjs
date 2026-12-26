import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { finishScenario, phase, pollUntil, showRightView } from '../../harness.mjs';
import { showAgents } from '../../helpers/dashboard.mjs';
import { ECHO_AGENT } from '../../helpers/net-helpers.mjs';
import { twoEngineDirectory } from '../../helpers/two-engines.mjs';
import { webAccount, webCloud } from '../../helpers/web-account.mjs';

const title = 'Files that come back';
const first = 'notes.txt';
const second = 'other.txt';
const stale = 'Saved content must never be reused';
const current = 'New text read from the machine';
const notes = 'Some notes';
const draft = 'An unsaved addition. ';
const changedWhileAway = 'Someone edited this on the other machine';

async function restoreTabs({ cloud, peer, directory, remote, bName }) {
  const notesPath = join(peer.work, first);
  writeFileSync(notesPath, notes);
  writeFileSync(join(peer.work, second), stale);
  const { sessionId } = await peer.c2.call('sessions.create', {
    agentId: ECHO_AGENT,
    home: peer.work,
    name: title,
  });
  assert((await peer.c2.call('sessions.start', { sessionId })).ok);
  assert(
    await pollUntil(
      async () => (await directory()).sessions.some((entry) => entry.session === sessionId),
      30000,
    ),
  );

  await webAccount(
    'remote-tabs-reload',
    async ({ page, login, newTab }) => {
      await login();
      await page
        .getByRole('region', { name: 'Agents', exact: true })
        .getByRole('treeitem')
        .filter({ hasText: title })
        .click();
      await showRightView(page, 'files');
      const file = (name) => page.locator('.filerow__name').filter({ hasText: name }).first();
      await file(first).dblclick();
      await file(second).dblclick();
      const tab = (page, name) => page.getByRole('tab').filter({ hasText: name });
      const line = (page, text) =>
        page.locator('.monaco-editor:visible .view-lines').getByText(text, { exact: true });
      await tab(page, first).waitFor();
      await tab(page, second).waitFor();
      await page.locator('.monaco-editor:visible .view-lines').getByText(stale).waitFor();
      const order = async (page) =>
        (await page.locator('.tabbar__tabs [role=tab]').allTextContents()).filter(
          (text) => text.includes(first) || text.includes(second),
        );
      const expected = await order(page);

      phase('a new tab inherits the last saved layout and can select its own tab');
      const other = await newTab();
      await tab(other, second).waitFor();
      await tab(other, first).click();
      await line(other, notes).waitFor();

      phase('refresh keeps each tab’s own selection and reads the latest file from disk');
      writeFileSync(join(peer.work, second), current);
      await page.reload();
      await tab(page, second).waitFor();
      assert.deepEqual(await order(page), expected);
      assert.equal(await tab(page, second).getAttribute('aria-selected'), 'true');
      await page.locator('.monaco-editor:visible .view-lines').getByText(current).waitFor();
      await other.reload();
      await tab(other, first).waitFor();
      assert.equal(await tab(other, first).getAttribute('aria-selected'), 'true');

      let warned = false;
      let handling = Promise.resolve();
      let dialogError;
      other.on('dialog', (dialog) => {
        warned ||= dialog.type() === 'beforeunload';
        handling = dialog.accept().catch((error) => {
          dialogError = error;
        });
      });
      try {
        await line(other, notes).click();
        await other.keyboard.press('Home');
        await other.keyboard.type(draft);
        await line(other, draft + notes).waitFor();
        assert.equal(readFileSync(notesPath, 'utf8'), notes);

        phase('refresh a clean tab while the machine is away and change the other tab’s file');
        await peer.restart(async () => {
          assert(
            await pollUntil(
              async () =>
                (await directory()).machines.some(
                  (machine) => machine.id === remote && !machine.online,
                ),
              60000,
            ),
          );
          phase('the directory says the machine is away, reload the clean browser tab');
          writeFileSync(notesPath, changedWhileAway);
          await page.reload();
          await page.getByText(`Waiting for ${bName}`, { exact: true }).waitFor();
          assert.equal(await tab(page, second).count(), 0);
          phase('restart the machine after the clean tab shows that it is waiting');
        });
        phase('restore the selection when the machine comes back');
        await tab(page, second)
          .waitFor()
          .catch(async (cause) => {
            const view = await directory();
            const online = view.machines.some((machine) => machine.id === remote && machine.online);
            const listed = view.sessions.some(
              (entry) => entry.machine === remote && entry.session === sessionId,
            );
            throw new Error(
              `The clean tab did not return (machine online: ${online}, agent listed: ${listed})`,
              { cause },
            );
          });
        assert.deepEqual(await order(page), expected);
        assert.equal(await tab(page, second).getAttribute('aria-selected'), 'true');
        await line(page, current).waitFor();

        phase('the unreloaded page keeps its draft and reports the disk conflict');
        if (!(await tab(other, first).isVisible())) {
          const agents = await showAgents(other);
          await agents.content.getByRole('treeitem').filter({ hasText: title }).click();
        }
        await tab(other, first).click();
        await other.getByText(`${first} changed on disk.`, { exact: false }).waitFor();
        await line(other, draft + notes).waitFor();
        assert.equal(readFileSync(notesPath, 'utf8'), changedWhileAway);
      } finally {
        // The scenario has already checked the draft and must not leave a quit prompt in teardown.
        await other.close({ runBeforeUnload: false }).catch(() => {});
        await handling;
      }
      // Electron can close the page after emitting beforeunload, before CDP accepts it.
      if (dialogError && (!warned || !dialogError.message.includes('No dialog is showing')))
        throw dialogError;
    },
    cloud,
  );
}
let code = 0;
try {
  await twoEngineDirectory('remote-tabs-reload', restoreTabs, { createCloud: webCloud });
} catch (error) {
  console.error(error);
  code = 1;
}
await finishScenario(code);
