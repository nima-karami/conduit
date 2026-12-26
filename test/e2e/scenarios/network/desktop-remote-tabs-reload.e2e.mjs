import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { finishScenario, phase, pollUntil, showRightView } from '../../harness.mjs';
import { ECHO_AGENT } from '../../helpers/net-helpers.mjs';
import { twoEngines } from '../../helpers/two-engines.mjs';
import { webCloud } from '../../helpers/web-account.mjs';

async function restoreDesktop({ page, peer, remote, directory }) {
  const file = 'desktop-notes.txt';
  const title = 'Restore from the other computer';
  const before = 'First disk version';
  const after = 'Updated disk version';
  const path = join(peer.work, file);
  writeFileSync(path, before);
  const { sessionId } = await peer.c2.call('sessions.create', {
    agentId: ECHO_AGENT,
    home: peer.work,
    name: title,
  });
  assert((await peer.c2.call('sessions.start', { sessionId })).ok);
  assert(
    await pollUntil(
      async () =>
        (await directory()).sessions.some(
          (entry) => entry.machine === remote && entry.session === sessionId,
        ),
      30000,
    ),
  );
  await page.reload();
  const agents = page.getByRole('region', { name: 'Agents', exact: true });
  if (!(await agents.isVisible()))
    await page.getByRole('button', { name: 'Dashboard', exact: true }).click();
  await agents.getByRole('treeitem').filter({ hasText: title }).click();
  await showRightView(page, 'files');
  await page.locator('.filerow__name').filter({ hasText: file }).first().dblclick();
  const body = (text) => page.locator('.monaco-editor:visible .view-lines').getByText(text);
  await body(before).waitFor();
  assert(
    await pollUntil(
      () =>
        page.evaluate(
          ({ remote, file }) =>
            new Promise((resolve) => {
              const off = window.agentDeck.subscribe((message) => {
                if (message.type !== 'restoreDocs') return;
                off();
                resolve(
                  message.docs.some(
                    ({ path, sessionId }) =>
                      path.startsWith(`machine:${remote}:`) &&
                      path.endsWith(file) &&
                      sessionId.startsWith(`machine:${remote}:`),
                  ),
                );
              });
              window.agentDeck.post({ type: 'ready' });
            }),
          { remote, file },
        ),
      10000,
    ),
    'Desktop did not save the qualified file with its agent',
  );

  phase('the Desktop window restores the qualified file under its own agent');
  writeFileSync(path, after);
  await page.reload();
  const tab = page.getByRole('tab').filter({ hasText: file });
  if (!(await tab.isVisible())) {
    const dashboard = page.getByRole('button', { name: 'Dashboard', exact: true });
    if (!(await agents.isVisible())) await dashboard.click();
    await agents.getByRole('treeitem').filter({ hasText: title }).click();
  }
  await tab.waitFor();
  assert.equal(await tab.getAttribute('aria-selected'), 'true');
  await body(after).waitFor();
}

let code = 0;
try {
  await twoEngines('desktop-remote-tabs-reload', restoreDesktop, { createCloud: webCloud });
} catch (error) {
  console.error(error);
  code = 1;
}
await finishScenario(code);
