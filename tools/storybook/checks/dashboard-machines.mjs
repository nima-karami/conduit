import assert from 'node:assert/strict';
import { assertOnTop, assertUnder, button, focused, open } from './signed-in-app.mjs';

/** Dashboard › Machines under a real mouse and keyboard, against the made-up network. */
const list = 'components-dashboard-machinecard--';
const page_ = 'components-dashboard-machinepage--';

const card = (page, name) => page.getByRole('article', { name, exact: true });
const heading = (page) => page.locator('h1:visible').textContent();
const dialog = (page, name) => page.getByRole('dialog', { name });

async function wholeCardOpens(page, origin) {
  await open(page, origin, `${list}all`);
  const box = await card(page, 'Workstation').boundingBox();
  await page.mouse.click(box.x + box.width / 2, box.y + box.height - 8);
  await page.getByRole('heading', { name: 'Access' }).waitFor();
  assert.equal(await heading(page), 'Workstation');
}

async function controlsOnACard(page, origin) {
  await open(page, origin, `${list}all`);
  const update = card(page, 'Mac').getByRole('button', { name: 'Update' });
  await assertOnTop(update, 'Update');
  await update.click();
  await update.waitFor({ state: 'detached' });
  assert.equal(await heading(page), 'Machines', 'Update stays on the list');
  await assertOnTop(card(page, 'Sam’s server').getByRole('button', { name: 'Ask' }), 'Ask');
  await assertOnTop(card(page, 'Laptop').getByRole('button', { name: 'Log cleanup' }), 'an agent');
}

async function addAMachine(page, origin) {
  await open(page, origin, `${list}all`);
  const add = button(page, 'Add a machine');
  await add.click();
  const asked = dialog(page, 'Add a machine');
  await assertOnTop(asked, 'Add a machine');
  await page.getByRole('radio', { name: 'Linux' }).focus();
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  await asked.getByText('irm https://conduit.example/install.ps1 | iex').waitFor();
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin });
  await button(page, 'Copy').click();
  await button(page, 'Copied').waitFor();
  assert.equal(
    await page.evaluate(() => navigator.clipboard.readText()),
    'irm https://conduit.example/install.ps1 | iex',
  );
  await page.keyboard.press('Escape');
  await asked.waitFor({ state: 'detached' });
  assert.ok(await focused(add), 'Escape returns to Add a machine');
}

async function machineMenu(page, origin) {
  await open(page, origin, `${page_}mine`);
  const more = button(page, 'More');
  await more.click();
  const menu = page.getByRole('menu');
  await menu.waitFor();
  await assertOnTop(menu, 'machine menu');
  await assertUnder(menu, more, 'machine menu');
  await page.getByRole('menuitem', { name: 'Rename' }).click();
  const field = page.getByRole('textbox', { name: 'Name' });
  assert.ok(await focused(field), 'the name takes the keyboard');
  await page.keyboard.press('Escape');
  await more.click();
  await page.getByRole('menuitem', { name: 'Remove' }).click();
  await page.getByText('It leaves your network at once.').waitFor();
  await assertOnTop(page.getByRole('alertdialog'), 'remove confirmation');
}

async function machineSettings(page, origin) {
  await open(page, origin, `${page_}mine`);
  await button(page, 'Settings').click();
  const settings = dialog(page, 'Workstation settings');
  await assertOnTop(settings, 'settings');
  const start = page.getByRole('switch', { name: 'Start with the computer' });
  assert.equal(await start.getAttribute('aria-checked'), 'true');
  await start.click();
  await page.locator('[role="switch"][aria-checked="false"]').waitFor();
  await page.getByRole('switch', { name: 'Remote access' }).click();
  const confirm = page.getByRole('alertdialog');
  await confirm.waitFor();
  await assertOnTop(confirm, 'the warning, over the settings');
  await page.keyboard.press('Escape');
  await confirm.waitFor({ state: 'detached' });
  await assertOnTop(settings, 'the settings, still open');
}

async function phone(page, origin) {
  await open(page, origin, `${list}many-agents`, 390);
  const wide = () =>
    page.evaluate(
      () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
    );
  assert.equal(await wide(), false, 'the list fits a phone');
  await open(page, origin, `${page_}mine`, 390);
  assert.equal(await wide(), false, 'the page fits a phone');
  const install = button(page, 'Install');
  await install.scrollIntoViewIfNeeded();
  await assertOnTop(install, 'Install');
}

export const machineChecks = [
  ['anywhere on a machine’s card opens it', wholeCardOpens],
  ['a card’s own controls lie above it', controlsOnACard],
  ['Add a machine by keyboard, and Copy', addAMachine],
  ['a machine’s menu, rename and remove', machineMenu],
  ['a machine’s settings and their warning', machineSettings],
  ['machines on a phone', phone],
];
