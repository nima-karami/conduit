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
const MORE = 'And more. ';
const THEIRS = 'Someone else saved this';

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
    'remote-save',
    async ({ page, login }) => {
      await login();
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
      assert.equal(readFileSync(path, 'utf8'), BEFORE, 'It was saved before anyone asked');

      phase('Save it by hand');
      await page.keyboard.press('Control+s');
      const saved = await pollUntil(() => readFileSync(path, 'utf8') === TYPED + BEFORE, 15000);
      const said = await page.getByText('You no longer have access').count();
      assert(saved, `Not on the disk of the other machine; lost access said ${said} times`);
      assert.equal(said, 0);

      phase(
        'Someone else saves the file there, and a save by hand asks before it writes over that',
      );
      await page.keyboard.type(MORE);
      writeFileSync(path, THEIRS);
      await page.keyboard.press('Control+s');
      const banner = page.getByText('notes.txt changed on disk.', { exact: false });
      await visibleBox(page, banner, 'Changed on disk');
      assert.equal(readFileSync(path, 'utf8'), THEIRS, 'It wrote over what someone else saved');
      const overwrite = page.getByRole('button', { name: 'Overwrite', exact: true });
      await visibleBox(page, overwrite, 'Overwrite');
      await overwrite.click();
      assert(
        await pollUntil(() => readFileSync(path, 'utf8') === TYPED + MORE + BEFORE, 15000),
        `Overwrite left ${readFileSync(path, 'utf8')}`,
      );
      await banner.waitFor({ state: 'detached' });
    },
    cloud,
  );
}
let code = 0;
try {
  await twoEngineDirectory('remote-save', saveOnAnotherMachine, { createCloud: webCloud });
} catch (error) {
  console.error(error);
  code = 1;
}
await finishScenario(code);
