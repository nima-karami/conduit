import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { finishScenario, phase, pollUntil, showRightView, tapBridge } from '../../harness.mjs';
import { ECHO_AGENT } from '../../helpers/net-helpers.mjs';
import { twoEngines } from '../../helpers/two-engines.mjs';

let code = 0;
try {
  await twoEngines('editor-directory-agents', async ({ page, peer, directory, bName }) => {
    await tapBridge(page);
    const name = 'Unopened agent';
    const { sessionId } = await peer.c2.call('sessions.create', {
      agentId: ECHO_AGENT,
      home: peer.work,
      name,
    });
    assert((await peer.c2.call('sessions.start', { sessionId })).ok);
    assert(
      await pollUntil(
        async () => (await directory()).sessions.some(({ session }) => session === sessionId),
        30_000,
      ),
    );

    phase('the only agent is visible before attaching its terminal');
    const editor = page.getByRole('button', { name: 'Editor', exact: true });
    await editor.click();
    const tree = page.getByRole('tree', { name: 'Agents', exact: true });
    const row = tree.getByRole('treeitem', { name: /Unopened agent/ });
    await row.waitFor();
    assert.equal(await row.locator('.session__machine').getAttribute('title'), bName);
    assert.equal(await page.getByText('No agents yet', { exact: true }).count(), 0);
    assert.equal(await page.locator('.center-empty--card').count(), 0);
    assert.equal(await page.locator('.termpane:visible').count(), 0);
    assert.equal(await page.evaluate(() => (window.__sessions ?? []).length), 0);
    const panel = page.locator('#right-pane');
    await showRightView(page, 'changes');
    assert.equal(await panel.textContent(), 'Changes');
    await showRightView(page, 'files');
    assert.equal(await panel.textContent(), 'Files');
    const evidence = process.env.CONDUIT_EDITOR_ZONES_EVIDENCE;
    if (evidence) {
      mkdirSync(evidence, { recursive: true });
      await page.screenshot({ path: join(evidence, 'directory-agent-before-open.png') });
    }

    phase('press Enter to attach the selected agent');
    await row.focus();
    await page.keyboard.press('Enter');
    await page.locator('.termpane:visible').waitFor({ timeout: 30_000 });
    assert.equal(await row.count(), 1);
    assert.equal(await row.getAttribute('aria-current'), 'true');
    assert.equal(
      await page.locator('[data-status-item="machine"] .statusbar__text').first().textContent(),
      bName,
    );
    if (evidence) await page.screenshot({ path: join(evidence, 'directory-agent-open.png') });
  });
} catch (error) {
  console.error(error);
  code = 1;
}
await finishScenario(code);
