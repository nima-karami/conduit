import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { finishScenario, phase, pollUntil, showRightView } from '../../harness.mjs';
import { isDirty } from '../../helpers/auto-save-helpers.mjs';
import { showAgents } from '../../helpers/dashboard.mjs';
import { ECHO_AGENT } from '../../helpers/net-helpers.mjs';
import { twoEngineDirectory } from '../../helpers/two-engines.mjs';
import { webAccount, webCloud } from '../../helpers/web-account.mjs';

const BEFORE = 'As it was';
const TYPED = 'Typed here. ';

async function saveOnAnotherMachine({ cloud, peer, directory }) {
  const path = join(peer.work, 'notes.txt');
  writeFileSync(path, BEFORE);
  const { sessionId } = await peer.c2.call('sessions.create', {
    agentId: ECHO_AGENT,
    home: peer.work,
    name: 'Release notes',
  });
  assert((await peer.c2.call('sessions.start', { sessionId })).ok);
  assert(
    await pollUntil(
      async () => (await directory()).sessions.some((s) => s.session === sessionId),
      30000,
    ),
    'The agent never came into the directory',
  );
  await webAccount(
    'remote-unsaved-close-browser',
    async ({ page, login, newTab, closeTab }) => {
      await login();
      await showAgents(page);
      phase('Type into a file of the other machine');
      await page
        .getByRole('region', { name: 'Agents', exact: true })
        .getByRole('treeitem')
        .filter({ hasText: 'Release notes' })
        .click();
      await showRightView(page, 'files');
      await page.locator('.filerow__name').filter({ hasText: 'notes.txt' }).first().click();
      await page
        .locator('.monaco-editor .view-lines')
        .getByText(BEFORE, { exact: true })
        .first()
        .click();
      await page.keyboard.press('Home');
      await page.keyboard.type(TYPED);
      assert(
        await pollUntil(() => isDirty(page, 'notes.txt'), 5000),
        'Editor did not mark the remote file dirty',
      );
      assert.equal(readFileSync(path, 'utf8'), BEFORE, 'It was saved before anyone asked');

      phase('Close the browser tab with an unsaved remote file');
      // A spare tab keeps the fixture alive while the first window closes.
      await newTab();
      const [, warned] = await Promise.all([page.waitForEvent('close'), closeTab(page)]);
      assert(
        warned || readFileSync(path, 'utf8') === TYPED + BEFORE,
        'Closing lost the unsaved text without warning',
      );
      assert(
        (await directory()).sessions.some(
          (row) => row.session === sessionId && row.state !== 'ended',
        ),
        'Closing a browser tab stopped the agent',
      );
    },
    cloud,
  );
}
let code = 0;
try {
  await twoEngineDirectory('remote-unsaved-close-browser', saveOnAnotherMachine, {
    createCloud: webCloud,
  });
} catch (error) {
  console.error(error);
  code = 1;
}
await finishScenario(code);
