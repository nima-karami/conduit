import assert from 'node:assert/strict';
import {
  captureFailure,
  evaluateMain,
  finishScenario,
  launchApp,
  phase,
  profileDir,
} from '../../harness.mjs';
import { isolatedHome } from '../../helpers/conduit-mcp-helpers.mjs';
import { peopleCloud } from '../../helpers/people-cloud.mjs';
import { installSignInBrowser } from '../../helpers/sign-in-browser.mjs';
import { patchMain } from '../../main-process-patch.mjs';

const userDataDir = profileDir('account-sign-in');
let cloud;
let launched;
let result = 0;
try {
  cloud = await peopleCloud(userDataDir);
  const person = await cloud.person('Alex');
  const { env } = isolatedHome(userDataDir);
  launched = await launchApp({
    userDataDir,
    env: { ...env, CONDUIT_E2E: '1', CONDUIT_CLOUD_ORIGIN: cloud.origin },
  });
  const { app, page } = launched;
  const picture = page.getByRole('button', { name: 'You', exact: true });
  const dialog = page.getByRole('dialog', { name: 'Sign in', exact: true });
  const field = dialog.getByRole('textbox', { name: 'Code from the browser' });

  const selectedItem = () =>
    page.getByRole('menu').evaluate((menu) => {
      const id = menu.getAttribute('aria-activedescendant');
      return id ? document.getElementById(id)?.textContent.trim() : null;
    });

  async function openWithKeyboard() {
    await patchMain(app, installSignInBrowser, cloud.origin);
    await picture.focus();
    await page.keyboard.press('Enter');
    await page.getByRole('menuitem', { name: 'Settings', exact: true }).waitFor();
    await page.getByRole('menuitem', { name: 'Sign in', exact: true }).waitFor();
    for (let index = 0; index < 3 && (await selectedItem()) !== 'Sign in'; index++)
      await page.keyboard.press('ArrowDown');
    assert.equal(await selectedItem(), 'Sign in');
    await page.keyboard.press('Enter');
    await field.waitFor();
    assert.equal(await field.evaluate((input) => input === document.activeElement), true);
  }

  phase('cancel a waiting sign-in with the keyboard');
  await openWithKeyboard();
  assert(await evaluateMain(app, () => globalThis.__conduitSignIn.restore()));
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  const cancel = dialog.getByRole('button', { name: 'Cancel', exact: true });
  assert.equal(await cancel.evaluate((button) => button === document.activeElement), true);
  await page.keyboard.press('Enter');
  await dialog.waitFor({ state: 'detached' });
  assert.equal(await picture.evaluate((button) => button === document.activeElement), true);

  phase('enter a wrong code and then sign in manually');
  await openWithKeyboard();
  const id = await evaluateMain(app, () => globalThis.__conduitSignIn.restore());
  assert(id);
  const reply = await fetch(new URL(`/v2/desktop/${id}/approve`, cloud.origin), {
    method: 'POST',
    headers: {
      origin: cloud.origin,
      cookie: cloud.signIn(person.id),
      'content-type': 'application/json',
    },
    body: '{}',
    signal: AbortSignal.timeout(10_000),
  });
  assert(reply.ok, 'Test Cloud did not approve the desktop flow');
  const approval = await reply.json();
  assert(approval.ok);
  const code = approval.value.code;
  const wrong = `${code[0] === 'A' ? 'B' : 'A'}${code.slice(1)}`;
  await page.keyboard.type(wrong);
  await page.keyboard.press('Enter');
  await dialog.getByRole('alert').filter({ hasText: 'That didn’t work.' }).waitFor();
  assert.equal(await field.evaluate((input) => input === document.activeElement), true);
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+a' : 'Control+a');
  await page.keyboard.type(code);
  await page.keyboard.press('Enter');
  await dialog.waitFor({ state: 'detached', timeout: 30_000 });
  await page.getByRole('button', { name: person.name, exact: true }).waitFor({ timeout: 30_000 });
  phase('account and network settings follow sign in');
  await page.getByRole('button', { name: person.name, exact: true }).click();
  await page.getByRole('menuitem', { name: 'Settings', exact: true }).click();
  const settings = page.getByRole('region', { name: 'Settings', exact: true });
  await settings.getByRole('button', { name: 'Network', exact: true }).click();
  await settings.getByRole('heading', { name: 'Network', exact: true }).waitFor();
  await settings.getByRole('button', { name: 'Account', exact: true }).click();
  await settings.getByRole('heading', { name: 'Devices', exact: true }).waitFor();
  await settings.getByRole('button', { name: 'Sign out', exact: true }).click();
  await settings.getByRole('button', { name: 'Sign out?', exact: true }).click();
  const confirm = page.getByRole('alertdialog', { name: 'Sign out?' });
  await confirm.getByRole('button', { name: 'Cancel', exact: true }).click();
  await settings.getByRole('heading', { name: 'Account', exact: true }).waitFor();
} catch (error) {
  result = 1;
  console.error(error);
  await captureFailure();
} finally {
  try {
    await launched?.cleanup();
  } finally {
    await cloud?.close();
  }
}
await finishScenario(result);
