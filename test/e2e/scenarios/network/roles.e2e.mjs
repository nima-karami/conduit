import assert from 'node:assert/strict';
import { finishScenario, phase, pollUntil } from '../../harness.mjs';
import { showAgents } from '../../helpers/dashboard.mjs';
import { peopleCloud } from '../../helpers/people-cloud.mjs';
import { publishedAgent, twoEngines } from '../../helpers/two-engines.mjs';
import { visibleBox } from '../../helpers/visible-box.mjs';

let code = 0;
try {
  await twoEngines(
    'roles',
    async ({ page, directory, openGuest, owner, peer, remote }) => {
      const button = (name, scope = page) => scope.getByRole('button', { name, exact: true });
      const rolesTab = page.getByRole('tab', { name: 'Roles', exact: true });
      const nav = page.getByRole('navigation', { name: 'Dashboard' });
      await nav.getByRole('button', { name: /^People\b/ }).click();
      await rolesTab.press('Enter');
      phase('create a role with one permission');
      await button('New role').click();
      const form = page.getByRole('dialog', { name: 'New role' });
      const field = form.getByRole('textbox', { name: 'Name' });
      const permission = (scope) => scope.getByRole('checkbox', { name: 'See activity' });
      const title = await visibleBox(page, field, 'Role name');
      const option = await visibleBox(page, permission(form), 'See activity');
      assert(title.y + title.height <= option.y);
      await field.fill('Auditor');
      await permission(form).check();
      await button('Create', form).click();
      await form.waitFor({ state: 'hidden' });
      phase('reopen the saved role and check its permissions');
      await button('Edit Auditor').click();
      const edit = page.getByRole('dialog', { name: 'Edit role' });
      await permission(edit).waitFor();
      assert(await permission(edit).isChecked());
      assert.equal(await edit.getByRole('checkbox', { checked: true }).count(), 1);
      assert.equal(await edit.getByRole('checkbox').count(), 8);
      await page.keyboard.press('Escape');
      phase('invite Sam as Auditor, then share a session using that role');
      const label = 'Audit review';
      const sessionId = await publishedAgent({ peer, directory }, { name: label });
      const agents = await showAgents(page);
      await agents.content.getByRole('treeitem').filter({ hasText: label }).waitFor();
      const guest = await openGuest();
      await nav.getByRole('button', { name: /^People\b/ }).click();
      await button('Invite').click();
      const invite = page.getByRole('dialog', { name: 'Invite', exact: true });
      await button('Role', invite).click();
      await page.getByRole('menuitem', { name: 'Auditor', exact: true }).click();
      assert.equal((await button('Role', invite).textContent()).trim(), 'Auditor');
      await button('Copy link', invite).click();
      const link = invite.getByRole('textbox', { name: 'Link', exact: true });
      await link.waitFor();
      const token = new URL(await link.inputValue()).pathname.split('/').at(-1);
      assert.equal(
        (
          await guest.call('POST invites/:token/answer', {
            params: { token },
            body: { accept: true },
          })
        ).network,
        owner.network,
      );
      await button('Done', invite).click();

      await page
        .getByRole('button', { name: /^Sam\b/ })
        .first()
        .click();
      const person = page.getByRole('article', { name: 'Sam', exact: true });
      const role = button('Sam’s role', person);
      assert.equal((await role.textContent()).trim(), 'Auditor');
      await button('Share something with Sam', person).click();
      await page.getByRole('menuitem', { name: label, exact: true }).click();
      const share = page.getByRole('dialog', { name: `Share ${label}`, exact: true });
      const control = share.getByRole('radio', { name: 'Control', exact: true });
      await control.waitFor();
      assert(await control.isDisabled());
      assert.match(await control.getAttribute('title'), /Auditor/);
      await button('Share', share).click();
      await share.waitFor({ state: 'hidden' });
      assert(
        await pollUntil(async () => {
          const seen = await guest.directory();
          return (
            !seen.machines.some(({ id, access }) => id === remote && access !== 'locked') &&
            seen.sessions.some(
              ({ machine, session, access }) =>
                machine === remote && session === sessionId && access === 'view',
            )
          );
        }, 15000),
      );

      await role.click();
      await page.getByRole('menuitem', { name: 'Guest', exact: true }).click();
      const change = page.getByRole('alertdialog');
      await button('Change role', change).click();
      await change.waitFor({ state: 'hidden' });
      await rolesTab.press('Enter');
      await button('More for Auditor').click();
      await page.getByRole('menuitem', { name: 'Delete…' }).click();
      await button('Delete', page.getByRole('alertdialog', { name: 'Delete Auditor?' })).click();
      await button('Edit Auditor').waitFor({ state: 'detached' });
      await visibleBox(page, page.getByRole('rowheader', { name: /Owner/ }), 'Built-in Owner role');
      assert.equal(await button('Edit Owner').count(), 0);
    },
    { createCloud: peopleCloud },
  );
} catch (error) {
  console.error(error);
  code = 1;
}
await finishScenario(code);
