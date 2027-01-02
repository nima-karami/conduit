import assert from 'node:assert/strict';
import { finishScenario, phase } from '../../harness.mjs';
import { twoEngines } from '../../helpers/two-engines.mjs';
import { visibleBox } from '../../helpers/visible-box.mjs';

let code = 0;
try {
  await twoEngines('account-devices', async ({ page, owner, cloud, directory, local, remote }) => {
    phase('open Account and distinguish clients from Engines');
    const name = 'Travel laptop';
    await cloud.device(owner.id, 'client', name);
    await page.keyboard.press('ControlOrMeta+,');
    await page.getByRole('button', { name: 'Account', exact: true }).click();
    const account = page.getByRole('region', { name: 'Account', exact: true });
    phase('the section fills its column, on one left edge, and the search bar names Settings');
    await account.getByRole('heading', { name: 'Devices', exact: true }).waitFor();
    const column = await visibleBox(page, account, 'Account section');
    const room = await page.locator('.settings__pane').boundingBox();
    assert(column.width > room.width * 0.8, `${column.width} of ${room.width}`);
    const edges = await account
      .getByRole('heading')
      .evaluateAll((all) => all.map((node) => Math.round(node.getBoundingClientRect().left)));
    // Sign in with starts at the left edge of the Account section.
    assert.equal(edges[0], Math.round(column.x), `${edges}`);
    const signIn = account.locator('section[data-setting="Sign in with"]');
    const providers = signIn.locator('.account__who');
    const github = await visibleBox(
      page,
      providers.filter({ hasText: /^GitHub/ }),
      'GitHub provider',
    );
    const google = await visibleBox(
      page,
      providers.filter({ hasText: /^Google/ }),
      'Google provider',
    );
    assert.equal(Math.round(github.x), Math.round(google.x), 'the Google row lines up with GitHub');
    await page.getByRole('button', { name: /^Settings \/ Account, / }).waitFor();
    const current = account.getByRole('listitem').and(account.locator('[aria-current="true"]'));
    await current.getByText('now', { exact: true }).waitFor({ state: 'visible' });
    const other = account.getByText(name, { exact: true });
    assert.equal(await current.getByRole('button', { name: /Sign out/ }).count(), 0);
    const signOut = account.getByRole('button', { name: 'Sign out Travel laptop' });
    const here = await visibleBox(page, current, 'Current device');
    const there = await visibleBox(page, other, 'Other client');
    const action = await visibleBox(page, signOut, 'Sign out another client');
    assert(here.y < there.y && there.x + there.width <= action.x);
    assert.equal(
      await account.getByRole('listitem').filter({ hasText: 'Second computer' }).count(),
      0,
    );
    phase('cancel once, then sign out only the other client');
    const confirm = page.getByRole('alertdialog', { name: 'Sign out Travel laptop?' });
    await signOut.click();
    await confirm.getByRole('button', { name: 'Cancel' }).click();
    await confirm.waitFor({ state: 'hidden' });
    await signOut.press('Enter');
    await confirm.getByRole('button', { name: 'Sign out', exact: true }).click();
    await confirm.waitFor({ state: 'hidden' });
    await other.waitFor({ state: 'detached' });
    await visibleBox(page, current, 'Still signed in');
    const { machines } = await directory();
    assert([local, remote].every((id) => machines.some((m) => m.id === id && m.online)));
  });
} catch (error) {
  console.error(error);
  code = 1;
}
await finishScenario(code);
