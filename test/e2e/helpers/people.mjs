import assert from 'node:assert/strict';
import { phase, pollUntil } from '../harness.mjs';
import { machineRow, showMachines } from './dashboard.mjs';
import { peopleCloud } from './people-cloud.mjs';
import { twoEngines } from './two-engines.mjs';
import { visibleBox } from './visible-box.mjs';

const nav = (page) => page.getByRole('navigation', { name: 'Dashboard', exact: true });

export function withSharedMachine(label, run, { prepareHome, createCloud = peopleCloud } = {}) {
  return twoEngines(
    label,
    async (fixture) => {
      const { page, bName, openGuest, remote, owner, cloud, local } = fixture;
      phase('sign in Sam in a second hidden Desktop');
      const guest = await openGuest();
      assert(!(await guest.directory()).networks.some((n) => n.id === owner.network));
      phase('invite a guest with view access to just the second computer');
      await nav(page)
        .getByRole('button', { name: /^People\b/ })
        .click();
      await page.getByRole('button', { name: 'Invite', exact: true }).click();
      const dialog = page.getByRole('dialog', { name: 'Invite', exact: true });
      await dialog.getByRole('button', { name: 'Share something' }).click();
      await page.getByRole('menuitem', { name: bName }).press('Enter');
      const level = dialog.getByRole('button', { name: `Access to ${bName}`, exact: true });
      await visibleBox(page, level, 'Shared machine access');
      assert.equal((await level.innerText()).trim(), 'View');
      await dialog.getByRole('button', { name: 'Copy link' }).click();
      const link = dialog.getByRole('textbox', { name: 'Link', exact: true });
      await link.waitFor();
      const url = new URL(await link.inputValue());
      assert.equal(url.origin, cloud.origin);
      const token = /^\/invite\/([\w-]+)$/.exec(url.pathname)?.[1];
      assert(token, 'Expected an invite link');
      await dialog.getByRole('button', { name: 'Done' }).click();
      phase('accept from the second signed-in client and verify both directories');
      const answer = await guest.call('POST invites/:token/answer', {
        params: { token },
        body: { accept: true },
      });
      assert.equal(answer.network, owner.network);
      const data = await pollUntil(async () => {
        const current = await guest.directory();
        return current.machines.some((m) => m.id === remote && m.access === 'view') && current;
      }, 15000);
      assert(data, 'Sam should have view access');
      assert(!data.machines.some((m) => m.id === local && m.access !== 'locked'));
      // The name, not the row's middle: a role field sits there.
      const person = page.getByRole('rowheader', { name: 'Sam', exact: true });
      await visibleBox(page, person, 'Guest in People');
      await nav(guest.page)
        .getByRole('button', { name: /^Machines\b/ })
        .click();
      const card = machineRow(guest.page, bName);
      await visibleBox(guest.page, card, 'Shared computer in guest window');
      await run({ ...fixture, guest, person, card });
    },
    { createCloud, prepareHome },
  );
}

/** Sam may do everything on the second computer from now on. */
export async function giveControl({ page, person, guest, bName }) {
  const { nav } = await showMachines(page);
  await nav.getByRole('button', { name: /^People\b/ }).click();
  await person.click();
  await page.getByRole('button', { name: `Sam’s access to ${bName}`, exact: true }).click();
  await page.getByRole('menuitem', { name: /^Control/ }).click();
  await page.getByRole('alertdialog').getByRole('button').last().click();
  assert(
    await pollUntil(
      async () => (await guest.directory()).machines.some((m) => m.access === 'control'),
      30000,
    ),
    'Sam never got Control',
  );
}

export async function observeTerminals(...pages) {
  for (const page of pages) {
    await page.evaluate(() => {
      window.__terms ??= {};
    });
  }
}

export async function removeGuest({ page, person, guest, owner, remote, card }, { removing } = {}) {
  phase('cancel a removal and then confirm it');
  await person.click();
  const sam = page.getByRole('article', { name: 'Sam' });
  const confirm = page.getByRole('alertdialog', { name: 'Remove Sam?' });
  const ask = async () => {
    await sam.getByRole('button', { name: 'More', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Remove…' }).click();
    await visibleBox(page, confirm, 'Removal confirmation');
  };
  await ask();
  await confirm.getByRole('button', { name: 'Cancel' }).click();
  assert((await guest.directory()).machines.some((m) => m.id === remote && m.access === 'view'));
  await ask();
  const remove = confirm.getByRole('button', { name: 'Remove', exact: true });
  removing?.();
  await remove.press('Enter');
  await confirm.waitFor({ state: 'hidden' });
  await sam.waitFor({ state: 'detached' });
  assert(
    await pollUntil(async () => {
      const next = await guest.directory();
      return (
        !next.networks.some((n) => n.id === owner.network) &&
        !next.machines.some((m) => m.id === remote)
      );
    }, 15000),
    'Guest still sees the removed network or machine',
  );
  await card.waitFor({ state: 'detached' });
}
