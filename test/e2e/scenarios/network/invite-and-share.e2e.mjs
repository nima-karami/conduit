import assert from 'node:assert/strict';
import { finishScenario, phase, pollUntil } from '../../harness.mjs';
import { showMachines } from '../../helpers/dashboard.mjs';
import { withSharedMachine } from '../../helpers/people.mjs';
import { visibleBox } from '../../helpers/visible-box.mjs';

let code = 0;
try {
  await withSharedMachine(
    'invite-and-share',
    async ({ page, person, bName, guest: sam, cloud, owner }) => {
      phase('verify the grant on the guest’s page');
      await person.press('Enter');
      const guest = page.getByRole('article', { name: 'Sam' });
      const role = guest.getByRole('button', { name: 'Sam’s role' });
      const grant = guest.getByRole('button', { name: `Sam’s access to ${bName}` });
      const head = await visibleBox(page, role, 'Assigned role');
      const access = await visibleBox(page, grant, 'Guest’s machine access');
      assert(head.y + head.height <= access.y);
      assert.equal((await role.textContent()).trim(), 'Guest');
      assert.equal((await grant.textContent()).trim(), 'View');

      phase('Sam sees the shared machine and permitted people only');
      async function roleId(name) {
        const reply = await page.evaluate(
          (id) =>
            window.agentDeck.network.invoke({
              op: 'cloud',
              route: 'GET networks/:id/roles',
              request: { params: { id } },
            }),
          owner.network,
        );
        assert(reply.ok);
        const found = reply.value.find((role) => role.name === name);
        assert(found, `Missing role ${name}`);
        return found.id;
      }
      const riley = await cloud.person('Riley');
      const member = await roleId('Member');
      const invitation = await page.evaluate(
        ({ network, role }) =>
          window.agentDeck.network.invoke({
            op: 'cloud',
            route: 'POST networks/:id/invites',
            request: { params: { id: network }, body: { role, email: null, shares: [] } },
          }),
        { network: owner.network, role: member },
      );
      assert(invitation.ok);
      const inviteCode = new URL(invitation.value.url).pathname.split('/').at(-1);
      const response = await fetch(`${cloud.origin}/v2/invites/${inviteCode}/answer`, {
        method: 'POST',
        headers: {
          cookie: cloud.signIn(riley.id),
          origin: cloud.origin,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ accept: true }),
        signal: AbortSignal.timeout(10000),
      });
      assert((await response.json()).ok);
      const dashboard = page.getByRole('navigation', { name: 'Dashboard' });
      await dashboard.getByRole('button', { name: /^People\b/ }).click();
      await page.getByRole('button', { name: /^Riley\b/ }).waitFor();

      const samMachines = await showMachines(sam.page);
      await samMachines.content.getByRole('article', { name: bName, exact: true }).waitFor();
      const visibleNames = (await sam.directory()).machines.map(({ name }) => name);
      assert.equal(await samMachines.content.getByRole('article').count(), visibleNames.length);
      assert(
        (await sam.directory()).machines.every(
          (machine) => machine.owner === sam.person.id || machine.name === bName,
        ),
      );
      await samMachines.nav.getByRole('button', { name: /^People\b/ }).click();
      const networkName = (await sam.directory()).networks.find(
        ({ id }) => id === owner.network,
      )?.name;
      assert(networkName);
      await sam.page.getByRole('button', { name: 'View', exact: true }).click();
      await sam.page.getByRole('menuitemradio', { name: networkName, exact: true }).click();
      await sam.page.getByRole('button', { name: /^Owner\b/ }).waitFor();
      assert.equal(await sam.page.getByRole('button', { name: /^Riley\b/ }).count(), 0);
      assert(!(await sam.directory()).people.some(({ id }) => id === riley.id));

      phase('a Member brings a machine and its owner receives a request from the locked card');
      await person.press('Enter');
      await role.click();
      await page.getByRole('menuitem', { name: 'Member', exact: true }).click();
      assert(
        await pollUntil(async () => {
          const directory = await sam.directory();
          return directory.people
            .find(({ id }) => id === sam.person.id)
            ?.roles.some(({ network, role }) => network === owner.network && role === member);
        }, 15000),
      );
      await sam.call('POST networks/:id/machines', {
        params: { id: owner.network },
        body: { machines: [sam.local] },
      });
      const samMachine = (await sam.directory()).machines.find(({ id }) => id === sam.local);
      assert(samMachine?.name);
      const { content } = await showMachines(page);
      const locked = content
        .getByRole('article', { name: samMachine.name, exact: true })
        .filter({ has: page.locator('svg.lucide-lock') });
      await locked.locator('svg.lucide-lock').waitFor();
      await locked.getByRole('img', { name: 'Sam', exact: true }).waitFor();
      assert.equal(await locked.locator('.machine-card__agent').count(), 0);
      await locked.getByRole('button', { name: 'Ask for access', exact: true }).click();
      assert(
        await pollUntil(
          async () =>
            (await sam.call('GET access-requests', {})).some(
              ({ from, on }) => from === owner.id && on.kind === 'machine' && on.id === sam.local,
            ),
          15000,
        ),
      );
    },
  );
} catch (error) {
  console.error(error);
  code = 1;
}
await finishScenario(code);
