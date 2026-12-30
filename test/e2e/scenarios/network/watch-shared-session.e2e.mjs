import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { finishScenario, logicalLines, phase, pollUntil, showRightView } from '../../harness.mjs';
import { showAgents, showMachines } from '../../helpers/dashboard.mjs';
import { ECHO_AGENT } from '../../helpers/net-helpers.mjs';
import { observeTerminals } from '../../helpers/people.mjs';
import { peopleCloud } from '../../helpers/people-cloud.mjs';
import { watchForStall } from '../../helpers/stall-probe.mjs';
import { twoEngines } from '../../helpers/two-engines.mjs';

let code = 0;
try {
  await twoEngines(
    'watch-shared-session',
    async ({ app, page, peer, remote, owner, openGuest, directory }) => {
      const guest = await openGuest();
      const file = join(peer.work, 'review.txt');
      writeFileSync(file, 'First review\n');
      const git = (...args) => execFileSync('git', args, { cwd: peer.work });
      git('init', '-q');
      git('add', 'review.txt');
      git(
        '-c',
        'user.name=Owner',
        '-c',
        'user.email=owner@example.test',
        'commit',
        '-qm',
        'Initial review',
      );
      const start = async (name) => {
        const { sessionId } = await peer.c2.call('sessions.create', {
          agentId: ECHO_AGENT,
          home: peer.work,
          name,
        });
        assert((await peer.c2.call('sessions.start', { sessionId })).ok);
        return sessionId;
      };
      const title = 'Public notes';
      const sessionId = await start(title);
      const sibling = await start('Private notes');
      assert(
        await pollUntil(
          async () =>
            (await directory()).sessions.some(
              (s) => s.session === sessionId && s.title === title && s.state !== 'ended',
            ),
          30000,
        ),
      );
      const ownerAgents = await showAgents(page);
      await ownerAgents.content.locator('.agent-row').filter({ hasText: title }).waitFor();
      phase('invite Sam to watch just one session');
      const nav = page.getByRole('navigation', { name: 'Dashboard' });
      await nav.getByRole('button', { name: /^People\b/ }).click();
      await page.getByRole('button', { name: 'Invite', exact: true }).click();
      const invite = page.getByRole('dialog', { name: 'Invite', exact: true });
      await invite.getByRole('button', { name: 'Share something', exact: true }).click();
      await page.getByRole('menuitem', { name: title, exact: true }).click();
      assert.equal(
        (await invite.getByRole('button', { name: `Access to ${title}` }).innerText()).trim(),
        'View',
      );
      await invite.getByRole('button', { name: 'Copy link', exact: true }).click();
      const token = new URL(
        await invite.getByRole('textbox', { name: 'Link' }).inputValue(),
      ).pathname
        .split('/')
        .at(-1);
      await invite.getByRole('button', { name: 'Done', exact: true }).click();
      await invite.waitFor({ state: 'hidden' });
      assert.equal(
        (
          await guest.call('POST invites/:token/answer', {
            params: { token },
            body: { accept: true },
          })
        ).network,
        owner.network,
      );
      const rows = await pollUntil(async () => {
        const found = (await guest.directory()).sessions;
        return found.some((s) => s.session === sessionId) && found;
      }, 30000);
      assert.deepEqual(
        rows
          .filter((s) => s.machine === remote)
          .map(({ session, access }) => ({ session, access })),
        [{ session: sessionId, access: 'view' }],
      );
      assert(!rows.some((s) => s.session === sibling));
      assert(
        !(await guest.directory()).machines.some(
          (machine) => machine.id === remote && machine.access !== 'locked',
        ),
        'The invitation granted access to the session alone.',
      );

      phase('watch terminal and file changes while keystrokes remain blocked');
      await observeTerminals(guest.page);
      const { content } = await showAgents(guest.page);
      await content.locator('.agent-row').filter({ hasText: title }).click();
      const id = `machine:${remote}:${sessionId}`;
      const sees = async (text) =>
        (await logicalLines(guest.page, id))?.some((line) => line.includes(text));
      assert(await pollUntil(() => sees('E2E-READY'), 20000));
      const publisher = await showAgents(page);
      await publisher.content.locator('.agent-row').filter({ hasText: title }).click();
      const type = async (target, message) => {
        await target.locator('.xterm:visible').click();
        await target.keyboard.insertText(message);
        await target.keyboard.press('Enter');
      };
      await type(page, 'owner-update');
      assert(await pollUntil(() => sees('ECHO:owner-update'), 20000));
      await guest.page
        .locator('.session-bar:visible')
        .getByRole('img', { name: 'Owner', exact: true })
        .waitFor();
      await type(guest.page, 'blocked-guest-input');
      await type(page, 'owner-after-block');
      assert(await pollUntil(() => sees('ECHO:owner-after-block'), 20000));
      assert(!(await sees('blocked-guest-input')));
      await showRightView(guest.page, 'files');
      await guest.page.locator('.filerow__name').filter({ hasText: 'review.txt' }).first().click();
      const editor = guest.page.locator('.monaco-editor .view-lines');
      await editor.getByText('First review', { exact: true }).first().waitFor();
      writeFileSync(file, 'Updated review\n');
      await editor.getByText('Updated review', { exact: true }).first().waitFor();
      await showRightView(guest.page, 'changes');
      const change = guest.page.locator('.change').filter({ hasText: 'review.txt' });
      await change
        .locator('.diffstat--add')
        .filter({ hasText: /^\s*\+1\s*$/ })
        .waitFor();
      await change
        .locator('.diffstat--del')
        .filter({ hasText: /^\s*−1\s*$/ })
        .waitFor();

      phase('Control requires a warning and lets Sam type without sharing either machine');
      const share = async () => {
        const { content } = await showAgents(page);
        await content.locator('.agent-row').filter({ hasText: title }).click({ button: 'right' });
        await page.getByRole('menuitem', { name: 'Share', exact: true }).click();
        const dialog = page.getByRole('dialog', { name: `Share ${title}`, exact: true });
        await dialog.waitFor();
        return dialog;
      };
      const changeAccess = async (dialog, level) => {
        await dialog.getByRole('button', { name: 'Sam’s access', exact: true }).click();
        await page.getByRole('menuitem', { name: level, exact: true }).click();
      };
      const rank = async () =>
        (await guest.directory()).sessions.find(
          ({ machine, session }) => machine === remote && session === sessionId,
        )?.access;
      const sharing = await share();
      await changeAccess(sharing, 'Control');
      const warning = page.getByRole('alertdialog', { name: 'Give Sam control?', exact: true });
      await warning.getByText(/reach your other machines through this agent/).waitFor();
      assert.equal(await rank(), 'view');
      await warning.getByRole('button', { name: 'Back', exact: true }).click();
      await warning.waitFor({ state: 'hidden' });
      assert.equal(await rank(), 'view');
      await changeAccess(sharing, 'Control');
      await warning.getByRole('button', { name: 'Give control', exact: true }).click();
      await warning.waitFor({ state: 'hidden' });
      assert(await pollUntil(async () => (await rank()) === 'control', 15000));
      await page.keyboard.press('Escape');
      await sharing.waitFor({ state: 'hidden' });
      const ownerView = await showAgents(page);
      await ownerView.content.locator('.agent-row').filter({ hasText: title }).click();
      await page.locator('.xterm:visible').waitFor();

      const { content: machines } = await showMachines(guest.page);
      const listed = (await guest.directory()).machines;
      assert(listed.every(({ owner: machineOwner }) => machineOwner === guest.person.id));
      assert.equal(await machines.locator('.machine-row').count(), listed.length);
      await guest.page
        .getByRole('radiogroup', { name: 'View', exact: true })
        .getByRole('radio', { name: 'Editor', exact: true })
        .click();
      await guest.page.locator('.tabbar [data-tabid="__terminal__"]').click();
      await guest.page.getByRole('button', { name: 'Take control', exact: true }).click();
      await page
        .getByRole('group', { name: 'Sam wants control', exact: true })
        .getByRole('button', { name: 'Allow', exact: true })
        .click();
      await type(guest.page, 'sam-has-control');
      assert(await pollUntil(() => sees('ECHO:sam-has-control'), 20000));

      phase('Stop sharing closes the session and removes the right to type');
      // On Windows the window has stopped answering here (the click on Share never returned).
      const stopProbe = await watchForStall(app);
      const stop = await share();
      await changeAccess(stop, 'Stop sharing');
      assert(await pollUntil(async () => (await rank()) === undefined, 15000));
      assert(await pollUntil(async () => (await logicalLines(guest.page, id)) === null, 15000));
      assert.equal(await guest.page.locator('.xterm:visible').count(), 0);
      await stopProbe();
    },
    { createCloud: (dir) => peopleCloud(dir, undefined, 'google') },
  );
} catch (error) {
  console.error(error);
  code = 1;
}
await finishScenario(code);
