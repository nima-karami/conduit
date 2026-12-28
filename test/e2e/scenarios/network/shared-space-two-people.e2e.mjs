import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { finishScenario, logicalLines, phase, pollUntil } from '../../harness.mjs';
import { showAgents } from '../../helpers/dashboard.mjs';
import { observeTerminals } from '../../helpers/people.mjs';
import { twoEngines } from '../../helpers/two-engines.mjs';

const title = 'Release review';
const secondTitle = 'Sam’s planning';
const wait = 30000;
async function startIn(page, read, machine, space, label) {
  const own = async () => (await read()).sessions.filter((s) => s.machine === machine);
  const before = new Set((await own()).map((s) => s.session));
  await page
    .getByRole('radiogroup', { name: 'View', exact: true })
    .getByRole('radio', { name: 'Editor', exact: true })
    .click();
  await page.getByRole('button', { name: 'New agent', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'New agent', exact: true });
  await dialog.getByRole('button', { name: /^Space: / }).click();
  await page.getByRole('menuitemradio', { name: space, exact: true }).click();
  if (!(await dialog.locator('.ns-folder--home').isVisible())) {
    await dialog.getByRole('button', { name: 'Browse', exact: true }).click();
    await page
      .getByRole('dialog', { name: 'Choose a folder', exact: true })
      .getByRole('button', { name: 'Choose', exact: true })
      .click();
  }
  await dialog.getByRole('button', { name: 'Start', exact: true }).click();
  await dialog.waitFor({ state: 'hidden' });
  const created = await pollUntil(
    async () => (await own()).find((s) => !before.has(s.session)),
    wait,
  );
  assert(created, `The local agent didn't start in ${space}.`);
  await page.evaluate(({ id, name }) => window.agentDeck.post({ type: 'rename', id, name }), {
    id: created.session,
    name: label,
  });
  assert(
    await pollUntil(
      async () => (await own()).some((s) => s.session === created.session && s.title === label),
      wait,
    ),
  );
  return created.session;
}
async function type(page, text) {
  await page.locator('.xterm:visible').click();
  await page.keyboard.insertText(text);
  await page.keyboard.press('Enter');
}
let code = 0;
try {
  await twoEngines(
    'shared-space-two-people',
    async ({ page, cloud, owner, local, directory, openGuest }) => {
      const guest = await openGuest();
      const sam = guest.person;
      const shared = randomUUID(),
        other = randomUUID();
      cloud.addMember(owner.network, sam.id);
      cloud.addMember(sam.network, owner.id);
      cloud.setSpaces([
        {
          id: shared,
          name: title,
          network: owner.network,
          owner: owner.id,
          people: [sam.id],
          sessions: [],
        },
        {
          id: other,
          name: secondTitle,
          network: sam.network,
          owner: sam.id,
          people: [owner.id],
          sessions: [],
        },
      ]);
      await observeTerminals(page, guest.page);
      phase('each member brings a session from their own computer to one space');
      const ownerSession = await startIn(page, directory, local, title, 'Owner release notes');
      const samSession = await startIn(
        guest.page,
        guest.directory,
        guest.local,
        title,
        'Sam’s release notes',
      );
      const address = { machine: guest.local, session: samSession };
      const row = (data, id) => data.sessions.find((session) => session.session === id);
      const entries = await pollUntil(async () => {
        const a = await directory(),
          b = await guest.directory();
        return (
          row(a, ownerSession)?.space === shared &&
          row(a, samSession)?.space === shared &&
          row(b, ownerSession)?.space === shared &&
          row(b, samSession)?.space === shared && { a, b }
        );
      }, wait);
      assert(entries, 'Both people must see both sessions in the same space.');
      assert.equal(row(entries.a, samSession).access, 'view');
      assert.equal(row(entries.b, ownerSession).access, 'view');
      assert.equal(row(entries.a, ownerSession).machine, local);
      assert.equal(row(entries.b, samSession).machine, guest.local);
      const name = row(entries.a, samSession).title;
      const { content } = await showAgents(page);
      const samRow = content
        .locator('.agent-row')
        .filter({ hasText: name })
        .filter({
          has: page.getByRole('button', { name: title, exact: true, includeHidden: true }),
        });
      await samRow.click();

      phase('typing with View reaches no terminal, while the owning computer still works');
      const seen = (window, id, text) =>
        logicalLines(window, id).then((lines) => lines?.some((line) => line.trim() === text));
      const remoteId = `machine:${guest.local}:${samSession}`;
      await type(page, 'echo blocked-for-view');
      await type(guest.page, 'echo typed-by-sam');
      assert(await pollUntil(() => seen(page, remoteId, 'typed-by-sam'), wait));
      const lines = await logicalLines(guest.page, samSession);
      assert(
        !lines.some((line) => line.includes('blocked-for-view')),
        'View text arrived at Sam’s terminal.',
      );

      phase('Sam grants Control on her session and the other member takes control');
      const grant = await guest.call('PUT grants', {
        body: {
          network: owner.network,
          to: owner.id,
          agentsToo: false,
          level: 'control',
          on: { kind: 'session', ...address },
        },
      });
      assert(grant);
      assert(
        await pollUntil(async () => row(await directory(), samSession)?.access === 'control', wait),
      );
      const control = page.getByRole('button', { name: 'Take control', exact: true });
      await control.click();
      const request = guest.page.getByRole('group', { name: 'Owner wants control', exact: true });
      await request.getByRole('button', { name: 'Allow', exact: true }).click();
      await type(page, 'echo reached-after-control');
      assert(await pollUntil(() => seen(guest.page, samSession, 'reached-after-control'), wait));

      phase('one Agents view shows both networks and filters them independently');
      const second = await startIn(
        guest.page,
        guest.directory,
        guest.local,
        secondTitle,
        'Sam’s planning notes',
      );
      assert(await pollUntil(async () => row(await directory(), second)?.space === other, wait));
      const dashboard = await showAgents(page);
      await dashboard.content.getByRole('button', { name: 'Sort and group', exact: true }).click();
      await page
        .getByRole('group', { name: 'Group', exact: true })
        .getByRole('menuitemradio', { name: 'Space', exact: true })
        .click();
      await page.keyboard.press('Escape');
      const heading = (name) => dashboard.content.getByRole('row', { name, exact: true });
      await heading(title).waitFor();
      await heading(secondTitle).waitFor();
      await page.getByRole('button', { name: 'Filter', exact: true }).click();
      await page.getByRole('menuitemcheckbox', { name: 'Sam’s network', exact: true }).click();
      await heading(secondTitle).waitFor();
      await heading(title).waitFor({ state: 'hidden' });
    },
  );
} catch (error) {
  console.error(error);
  code = 1;
}
await finishScenario(code);
