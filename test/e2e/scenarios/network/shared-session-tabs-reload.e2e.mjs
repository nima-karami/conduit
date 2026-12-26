import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { finishScenario, phase, pollUntil, showRightView } from '../../harness.mjs';
import { showAgents } from '../../helpers/dashboard.mjs';
import { ECHO_AGENT } from '../../helpers/net-helpers.mjs';
import { twoEngines } from '../../helpers/two-engines.mjs';
import { webAccount, webCloud } from '../../helpers/web-account.mjs';

async function restoreShared({ page, cloud, peer, remote, owner, directory, openGuest }) {
  const guest = await openGuest();
  const title = 'Shared notes agent';
  const file = 'shared-notes.txt';
  const path = join(peer.work, file);
  const before = 'Shared text before refresh';
  const after = 'Shared text after refresh';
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
  const agents = await showAgents(page);
  await agents.content.getByRole('treeitem').filter({ hasText: title }).waitFor();
  const nav = page.getByRole('navigation', { name: 'Dashboard' });
  await nav.getByRole('button', { name: /^People\b/ }).click();
  await page.getByRole('button', { name: 'Invite', exact: true }).click();
  const invite = page.getByRole('dialog', { name: 'Invite', exact: true });
  await invite.getByRole('button', { name: 'Share something', exact: true }).click();
  await page.getByRole('menuitem', { name: title, exact: true }).click();
  await invite.getByRole('button', { name: 'Copy link', exact: true }).click();
  const token = new URL(await invite.getByRole('textbox', { name: 'Link' }).inputValue()).pathname
    .split('/')
    .at(-1);
  assert.equal(
    (await guest.call('POST invites/:token/answer', { params: { token }, body: { accept: true } }))
      .network,
    owner.network,
  );
  assert(
    await pollUntil(async () => {
      const data = await guest.directory();
      return (
        data.sessions.some(
          (entry) =>
            entry.machine === remote && entry.session === sessionId && entry.online === true,
        ) && !data.machines.some((entry) => entry.id === remote && entry.access !== 'locked')
      );
    }, 30000),
    'Sam sees the online session without access to the whole machine',
  );
  await webAccount(
    'shared-session-tabs-sam',
    async ({ page: sam, login }) => {
      await login();
      await sam
        .getByRole('region', { name: 'Agents', exact: true })
        .getByRole('treeitem')
        .filter({ hasText: title })
        .click();
      await showRightView(sam, 'files');
      await sam.locator('.filerow__name').filter({ hasText: file }).first().dblclick();
      const text = (value) => sam.locator('.monaco-editor:visible .view-lines').getByText(value);
      await text(before).waitFor();
      phase('refresh without a machine grant and reopen the shared agent’s file');
      writeFileSync(path, after);
      await sam.reload();
      const tab = sam.getByRole('tab').filter({ hasText: file });
      await tab.waitFor();
      assert.equal(await tab.getAttribute('aria-selected'), 'true');
      await text(after).waitFor();
      assert.equal(await sam.getByText(/^Waiting for /).count(), 0);
    },
    cloud,
    'Sam',
  );
}

let code = 0;
try {
  await twoEngines('shared-session-tabs-reload', restoreShared, { createCloud: webCloud });
} catch (error) {
  console.error(error);
  code = 1;
}
await finishScenario(code);
