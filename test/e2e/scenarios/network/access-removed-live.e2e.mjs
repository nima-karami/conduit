import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { finishScenario, logicalLines, phase, pollUntil, showRightView } from '../../harness.mjs';
import { showMachines } from '../../helpers/dashboard.mjs';
import { ECHO_AGENT } from '../../helpers/net-helpers.mjs';
import { observeTerminals, removeGuest, withSharedMachine } from '../../helpers/people.mjs';
import { visibleBox } from '../../helpers/visible-box.mjs';
import { webAccount, webCloud } from '../../helpers/web-account.mjs';

const file = 'review.txt';
const name = 'Live review';
const seen = async (page, id, text) =>
  (await logicalLines(page, id))?.some((line) => line.includes(text));

async function openViewer(page, card, id) {
  await observeTerminals(page);
  await card.getByRole('button', { name, exact: true }).click();
  await visibleBox(
    page,
    page.locator('.terminal-grid-scroll:visible').filter({ has: page.locator('.xterm') }),
    'Guest terminal',
  );
  assert(
    await pollUntil(async () => {
      const dialog = page.getByText('Something went wrong', { exact: true });
      assert(!(await dialog.isVisible()), 'Guest open showed an error dialog');
      return seen(page, id, 'E2E-READY');
    }, 20000),
    'Guest never received the terminal output',
  );
  await showRightView(page, 'files');
  await page.locator('.filerow__name').filter({ hasText: file }).first().click();
  const tab = page.getByRole('tab', { name: /review\.txt/ });
  await visibleBox(page, tab, 'Shared file');
  await page
    .locator('.monaco-editor .view-lines')
    .getByText('BeforeRemoval', { exact: true })
    .first()
    .waitFor();
  assert(await seen(page, id, 'E2E-READY'), 'The terminal must still be attached');
  return { page, tab, reason: page.getByText(/You no longer have access/) };
}

let code = 0;
try {
  await withSharedMachine(
    'access-removed-live',
    async (fixture) => {
      const { peer, remote, guest, card, page: owner, bName, cloud } = fixture;
      await observeTerminals(owner);
      const path = join(peer.work, file);
      writeFileSync(path, 'BeforeRemoval');
      const { sessionId } = await peer.c2.call('sessions.create', {
        agentId: ECHO_AGENT,
        home: peer.work,
        name,
      });
      assert((await peer.c2.call('sessions.start', { sessionId })).ok);
      const id = `machine:${remote}:${sessionId}`;

      phase('open the shared terminal and file in the guest’s Desktop');
      const desktop = await openViewer(guest.page, card, id);
      await webAccount(
        'access-removed-browser',
        async ({ page, login }) => {
          await login();
          phase('open the same shared terminal and file in the guest’s browser');
          const { content } = await showMachines(page);
          const browser = await openViewer(
            page,
            content.getByRole('article', { name: bName, exact: true }),
            id,
          );

          phase('close the guest’s file and terminal in both clients within five seconds');
          const { promise: removedAt, resolve: removingAt } = Promise.withResolvers();
          const removing = removeGuest(fixture, { removing: () => removingAt(performance.now()) });
          const checkClose = async ({ page, tab, reason }) => {
            const at = await removedAt;
            const closed = await pollUntil(
              async () =>
                (await tab.count()) === 0 &&
                (await logicalLines(page, id)) === null &&
                (await reason.isVisible()),
              5000,
              25,
            );
            assert(closed, 'The file and terminal must close within five seconds');
            assert(performance.now() - at <= 5000, 'The views closed too late');
          };
          await Promise.all([removing, checkClose(desktop), checkClose(browser)]);

          phase('confirm new output on the owner side after the guest views close');
          writeFileSync(path, 'AfterRemoval');
          const machines = await showMachines(owner);
          await machines.content
            .getByRole('article', { name: bName, exact: true })
            .getByRole('button', { name, exact: true })
            .click();
          await owner.locator('.xterm:visible').click();
          await owner.keyboard.insertText('AfterRemoval');
          assert(
            await pollUntil(() => seen(owner, id, 'AfterRemoval'), 15000),
            'Owner should still receive live output',
          );
          for (const viewer of [desktop, browser]) {
            assert.equal(await logicalLines(viewer.page, id), null);
            assert.equal(await viewer.tab.count(), 0);
            assert.equal(await viewer.page.getByText(/AfterRemoval/).count(), 0);
          }
        },
        cloud,
        'Sam',
      );
    },
    { createCloud: webCloud },
  );
} catch (error) {
  console.error(error);
  code = 1;
}
await finishScenario(code);
