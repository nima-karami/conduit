import assert from 'node:assert/strict';
import { finishScenario, fixtureMkdtemp, openSession, phase, pollUntil } from '../../harness.mjs';
import { withSharedMachine } from '../../helpers/people.mjs';
import { webAccount, webCloud } from '../../helpers/web-account.mjs';

async function requestControl({ page, guest, cloud, owner, local, directory }) {
  const session = await openSession(page, { path: fixtureMkdtemp('view-only-control-') });
  const grant = await page.evaluate(
    ({ network, to, machine }) =>
      window.agentDeck.network.invoke({
        op: 'cloud',
        route: 'PUT grants',
        request: {
          body: {
            network,
            to,
            on: { kind: 'machine', id: machine },
            level: 'view',
            agentsToo: false,
          },
        },
      }),
    { network: owner.network, to: guest.person.id, machine: local },
  );
  assert.equal(grant.ok, true);
  // The Cloud lists an agent a moment after this window does.
  const title = await pollUntil(
    async () => (await directory()).sessions.find((entry) => entry.session === session)?.title,
    10_000,
  );
  assert(title, 'The directory never listed the new agent');

  await webAccount(
    'view-only-sam',
    async ({ page: sam, login }) => {
      await login();
      await sam
        .getByRole('region', { name: 'Agents', exact: true })
        .locator('.agent-row')
        .filter({ hasText: title })
        .click();
      await sam.locator('.xterm:visible').waitFor();
      const eye = sam.getByRole('button', { name: 'View only', exact: true });
      await eye.waitFor();
      await sam.locator('.xterm:visible').click();
      await sam.keyboard.type('blocked');
      await sam.locator('.terminal-view-access__pulse').waitFor();
      await eye.and(sam.locator('[aria-expanded]')).click();
      await webAccount(
        'view-only-owner',
        async ({ page: browser, login: signInOwner, newTab }) => {
          await signInOwner();
          const second = await newTab();
          phase('Sam asks for Control and the owner sees the request in both browser tabs');
          await sam.getByRole('button', { name: 'Ask for Control', exact: true }).click();
          await sam.getByText('Asked', { exact: true }).waitFor();
          for (const tab of [browser, second]) {
            await tab.getByRole('button', { name: /^Needs you, 1$/i }).click();
            await tab
              .getByRole('button', { name: `Sam, Asks to type in ${title}`, exact: true })
              .waitFor();
          }
          phase('Allow requires the Control warning and settles the request in both tabs');
          await browser
            .getByRole('button', { name: `Sam, Asks to type in ${title}`, exact: true })
            .click();
          await browser.getByRole('button', { name: 'Allow', exact: true }).click();
          await browser
            .getByRole('alertdialog')
            .getByRole('button', { name: /^Give control$/i })
            .click();
          await second
            .getByRole('button', { name: `Sam, Asks to type in ${title}`, exact: true })
            .waitFor({ state: 'detached' });
          await sam.getByText(/allowed your access request/).waitFor();
          await eye.waitFor({ state: 'detached' });
          await sam.getByRole('button', { name: 'Take control', exact: true }).waitFor();
        },
        cloud,
      );
    },
    cloud,
    'Sam',
  );
}

let code = 0;
try {
  await withSharedMachine('view-only-control', requestControl, { createCloud: webCloud });
} catch (error) {
  console.error(error);
  code = 1;
}
await finishScenario(code);
