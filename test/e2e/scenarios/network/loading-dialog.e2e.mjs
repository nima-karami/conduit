import assert from 'node:assert/strict';
import { finishScenario, phase } from '../../harness.mjs';
import { visibleBox } from '../../helpers/visible-box.mjs';
import { webAccount } from '../../helpers/web-account.mjs';

const SEARCH = '**/chunks/search-bar-*.js';
const NEW_AGENT = '**/chunks/new-session-modal-*.js';

let code = 0;
try {
  await webAccount('loading-dialog', async ({ page, login }) => {
    await login();
    const place = page.locator('.location__name');
    const library = page
      .getByRole('navigation', { name: 'Dashboard' })
      .getByRole('button', { name: /^Library/ });
    const hasFocus = (locator) => locator.evaluate((el) => el === document.activeElement);

    phase('keys pressed while search is still loading reach nothing behind it');
    let arrive;
    const held = new Promise((done) => (arrive = done));
    let asked = 0;
    await page.route(SEARCH, async (route) => {
      asked += 1;
      await held;
      await route.continue();
    });
    const before = await place.textContent();
    await library.focus();
    await page.keyboard.press('ControlOrMeta+p');
    const loading = page.getByRole('dialog', { name: 'Loading', exact: true });
    await loading.waitFor({ state: 'attached' });
    assert.equal(asked, 1, 'search was held back');
    assert.equal(await hasFocus(loading), true, 'the loading dialog has the focus');
    await page.keyboard.press('Enter');
    await page.keyboard.press('Space');
    await page.keyboard.press('ControlOrMeta+n');
    assert.equal(await place.textContent(), before, 'the page behind did not change');
    assert.equal(await page.getByRole('dialog').count(), 1, 'no second dialog opened');

    phase('search takes the keyboard when it arrives');
    arrive();
    const field = page.locator('.palette input');
    await visibleBox(page, field, 'Search');
    assert.equal(await hasFocus(field), true, 'search has the focus');
    await page.keyboard.type('lib');
    assert.equal(await field.inputValue(), 'lib');
    // The first Escape empties the field, the second closes.
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    await field.waitFor({ state: 'detached' });
    await library.focus();

    phase('a dialog that cannot be downloaded can be closed');
    await page.route(NEW_AGENT, (route) => route.abort());
    const failed = page.getByRole('dialog', { name: "This couldn't be loaded." });
    await page.keyboard.press('ControlOrMeta+n');
    await visibleBox(page, failed, 'Failed dialog');
    await page.keyboard.press('Escape');
    await failed.waitFor({ state: 'detached' });
    assert.equal(await hasFocus(library), true, 'the focus is back after Escape');
    await page.keyboard.press('ControlOrMeta+n');
    const close = failed.getByRole('button', { name: 'Close', exact: true });
    await visibleBox(page, close, 'Close');
    await close.click();
    await failed.waitFor({ state: 'detached' });
    await library.click();
    await page.waitForFunction(
      (was) => document.querySelector('.location__name')?.textContent !== was,
      before,
    );

    phase('Try again brings the dialog back within reach');
    await page.keyboard.press('ControlOrMeta+n');
    await visibleBox(page, failed, 'Failed dialog again');
    await page.unroute(NEW_AGENT);
    const reloaded = page.waitForEvent('load');
    await failed.getByRole('button', { name: 'Try again', exact: true }).click();
    await reloaded;
    await visibleBox(page, library, 'Dashboard after the reload');
    await page.keyboard.press('ControlOrMeta+n');
    const newAgent = page.getByRole('dialog', { name: /^New agent/ });
    await visibleBox(page, newAgent, 'New agent');
  });
} catch (error) {
  console.error(error);
  code = 1;
}
await finishScenario(code);
