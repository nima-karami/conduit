import assert from 'node:assert/strict';
import { assertOnTop, assertUnder, button, focused, open } from './signed-in-app.mjs';

/** Dashboard › Machines under a real mouse and keyboard, against the made-up network. */
const list = 'components-dashboard-machinetable--';
const page_ = 'components-dashboard-machinepage--';

const row = (page, name) => page.locator(`.machine-row[data-name="${name}"]`);
const heading = (page) => page.locator('h1:visible').textContent();
const dialog = (page, name) => page.getByRole('dialog', { name });

async function wholeRowOpens(page, origin) {
  await open(page, origin, `${list}all`);
  const box = await row(page, 'Workstation').boundingBox();
  await page.mouse.click(box.x + box.width / 2, box.y + box.height - 4);
  await page.getByRole('heading', { name: 'Access' }).waitFor();
  assert.equal(await heading(page), 'Workstation');
}

async function controlsOnARow(page, origin) {
  await open(page, origin, `${list}all`);
  const more = button(page, 'More for Mac');
  await row(page, 'Mac').hover();
  await assertOnTop(more, 'More for Mac');
  await more.click();
  const menu = page.getByRole('menu');
  await menu.waitFor();
  await assertOnTop(menu, 'row menu');
  await page.mouse.move(400, 700);
  assert.equal(await more.evaluate((el) => getComputedStyle(el).opacity), '1', '… stays shown');
  assert.equal(await heading(page), 'Machines', 'the menu stays on the list');
  await page.getByRole('menuitem', { name: 'Update' }).click();
  await menu.waitFor({ state: 'detached' });
  await assertOnTop(row(page, 'Sam’s server').getByRole('button', { name: 'Ask' }), 'Ask');
}

async function iconsAndName(page, origin) {
  await open(page, origin, `${list}all`);
  const icon = button(page, 'Change the icon of Mac');
  await icon.click();
  const choice = page.getByRole('menuitemradio', { name: 'Rocket' });
  await assertOnTop(choice, 'icons');
  await choice.click();
  await choice.waitFor({ state: 'detached' });
  assert.equal(await heading(page), 'Machines', 'choosing an icon stays on the list');
  await row(page, 'Mac').hover();
  await button(page, 'Rename Mac').click();
  const field = page.getByRole('textbox', { name: 'Rename Mac' });
  assert.ok(await focused(field), 'the name takes the keyboard');
  await page.keyboard.press('Escape');
  await field.waitFor({ state: 'detached' });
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
  await open(page, origin, `${list}many-machines`, 390);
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
  ['anywhere on a machine’s row opens it', wholeRowOpens],
  ['a row’s menu keeps its button, and Ask lies above the row', controlsOnARow],
  ['a row’s icon and name change in place', iconsAndName],
  ['Add a machine by keyboard, and Copy', addAMachine],
  ['a machine’s menu, rename and remove', machineMenu],
  ['a machine’s settings and their warning', machineSettings],
  ['machines on a phone', phone],
];
