import assert from 'node:assert/strict';
import { finishScenario, openNeedsYou, phase, pollUntil } from '../../harness.mjs';
import { visibleBox } from '../../helpers/visible-box.mjs';
import { webAccount } from '../../helpers/web-account.mjs';

let code = 0;
try {
  await webAccount('web-first-run', async ({ page, github, passkey, login, account, cloud }) => {
    const title = await visibleBox(
      page,
      page.getByRole('heading', { name: 'Sign in to Conduit' }),
      'Sign-in title',
    );
    const provider = await visibleBox(page, github, 'GitHub');
    const google = await visibleBox(
      page,
      page.getByRole('link', { name: 'Continue with Google' }),
      'Google',
    );
    const key = await visibleBox(page, passkey, 'Passkey');
    assert(title.y < provider.y && title.y < google.y && Math.max(provider.y, google.y) < key.y);
    const needsList = cloud.holdClientAsset('/chunks/needs-you-list-');
    const busy = page.getByRole('dialog', { name: 'Needs you', exact: true, busy: true });
    try {
      await login();
      phase('open Needs you while the Cloud holds its list bundle');
      await openNeedsYou(page);
      assert(await pollUntil(needsList.requested, 10000), 'The browser did not request the list');
      await busy.waitFor();
      assert.equal(await busy.getByRole('option').count(), 0);
    } finally {
      needsList.release();
    }
    const settled = page.getByRole('dialog', { name: 'Needs you', exact: true, busy: false });
    await settled.getByText('Nothing needs you', { exact: true }).waitFor();
    assert.equal(await settled.getByRole('alert').count(), 0);
    await page.keyboard.press('Escape');
    await settled.waitFor({ state: 'hidden' });
    const region = await account();
    assert.equal(await region.getByText('This device', { exact: true }).count(), 1);
    await page.reload();
    await visibleBox(
      page,
      page.getByRole('navigation', { name: 'Dashboard' }),
      'Dashboard after reload',
    );
  });
} catch (error) {
  console.error(error);
  code = 1;
}
await finishScenario(code);
