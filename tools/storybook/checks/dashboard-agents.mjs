import assert from 'node:assert/strict';
import { assertOnTop, assertUnder, button, focused, open } from './signed-in-app.mjs';

/** Dashboard › Agents under a real mouse, keyboard and finger, against the made-up network. */
const agents = 'components-dashboard-agenttable--';
const space = 'components-dashboard-spacepage--';

// By its title: another row may name it as its lead.
const row = (page, title) =>
  page
    .locator('.agent-row')
    .filter({ has: page.locator('.agent-row__title').getByText(title, { exact: true }) });
const titles = (page) => page.locator('.agent-row__title').allTextContents();
const menuItem = (page, name) => page.getByRole('menuitem', { name });
const menuItemRadio = (page, name) => page.getByRole('menuitemradio', { name });

async function rowMenu(page, origin) {
  await open(page, origin, `${agents}all`);
  await row(page, 'Payment tests').click({ button: 'right' });
  const menu = page.getByRole('menu');
  await menu.waitFor();
  await assertOnTop(menu, 'right-click menu');
  await page.keyboard.press('Escape');
  await menu.waitFor({ state: 'detached' });

  await row(page, 'Payment tests').hover();
  const more = button(page, 'More for Payment tests');
  await page.waitForFunction(
    (el) => getComputedStyle(el).opacity === '1',
    await more.elementHandle(),
  );
  await assertOnTop(more, 'the row’s menu button');
  await more.click();
  await menu.waitFor();
  await assertUnder(menu, more, 'row menu');
  await menuItem(page, 'Move to').hover();
  await menuItem(page, 'infra').waitFor();
  await assertOnTop(page.getByRole('menu').last(), 'Move to menu');
  await menuItem(page, 'Rename').click();
  const field = page.getByRole('textbox', { name: 'Rename Payment tests' });
  await field.waitFor();
  assert.ok(await focused(field), 'the name takes the keyboard');
  await page.keyboard.press('Escape');
  await field.waitFor({ state: 'detached' });
  assert.ok(await focused(page.locator('.dtable').first()), 'the list has the keyboard again');
}

async function stopAsksFirst(page, origin) {
  await open(page, origin, `${agents}all`);
  await row(page, 'Payment tests').click({ button: 'right' });
  await menuItem(page, 'Stop').click();
  const dialog = page.getByRole('alertdialog').or(page.getByRole('dialog'));
  await dialog.getByText('Payment tests on Workstation will end.').waitFor();
  await assertOnTop(dialog, 'stop confirmation');
}

async function keyboardReachesEveryRow(page, origin) {
  await open(page, origin, `${agents}many-agents`);
  const tree = page.locator('.dtable').first();
  await tree.focus();
  await page.keyboard.press('ArrowDown');
  const current = () =>
    tree.evaluate((el) => {
      const at = document.getElementById(el.getAttribute('aria-activedescendant'));
      if (!at) return null;
      const box = at.getBoundingClientRect();
      const view = el.closest('.dash__content').getBoundingClientRect();
      return {
        position: Number(at.getAttribute('aria-rowindex')) - 1,
        shown: box.top >= view.top - 1 && box.bottom <= view.bottom + 1,
      };
    });
  assert.deepEqual(await current(), { position: 2, shown: true });
  for (let i = 0; i < 40; i++) await page.keyboard.press('ArrowDown');
  await page.waitForFunction(() => document.querySelector('.dash__content').scrollTop > 0);
  assert.deepEqual(await current(), { position: 42, shown: true });
  await page.keyboard.press('Home');
  assert.deepEqual(await current(), { position: 1, shown: true });
}

async function wheelDrawsLaterRows(page, origin) {
  await open(page, origin, `${agents}many-agents`);
  const drawn = await page.locator('.agent-row').count();
  assert.ok(drawn < 100, `${drawn} rows drawn at once`);
  const content = page.locator('.dash__content:visible');
  await content.hover();
  await page.mouse.wheel(0, 100_000);
  await assert.doesNotReject(
    page.waitForFunction(() => {
      const view = document.querySelector('.dash__content').getBoundingClientRect();
      const rows = [...document.querySelectorAll('.agent-row')].filter(
        (el) => el.getBoundingClientRect().top < view.bottom,
      );
      return rows.length > 0 && rows.at(-1).getAttribute('aria-rowindex') === '501';
    }),
    'the last agent is drawn at the end of the page',
  );
}

async function dragToAnotherSpace(page, origin) {
  await open(page, origin, `${agents}all`);
  await button(page, 'Sort and group').click();
  await menuItemRadio(page, 'Space').last().click();
  await page.keyboard.press('Escape');
  await row(page, 'Docs site').dragTo(page.getByRole('row', { name: 'shop', exact: true }));
  const dialog = page.getByRole('alertdialog').or(page.getByRole('dialog'));
  await dialog.getByText('Everyone in shop can view this').waitFor();
  await assertOnTop(dialog, 'move confirmation');
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'detached' });
}

async function filterNarrows(page, origin) {
  await open(page, origin, `${space}shared`);
  assert.equal((await titles(page)).length, 4);
  await button(page, 'Filter').click();
  await page.getByRole('menuitemcheckbox', { name: 'Workstation' }).click();
  await page.getByRole('menuitemcheckbox', { name: 'Mac' }).click();
  assert.deepEqual(await titles(page), ['Payment tests', 'Cart page']);
  await menuItem(page, 'Clear').click();
  assert.equal((await titles(page)).length, 4);
}

async function newSpace(page, origin) {
  await open(page, origin, `${agents}all`);
  await button(page, 'More').click();
  await menuItem(page, 'New space').click();
  const dialog = page.getByRole('dialog', { name: 'New space' });
  await dialog.waitFor();
  await assertOnTop(dialog, 'New space');
  const name = dialog.getByRole('textbox', { name: 'Name' });
  assert.ok(await focused(name), 'the name takes the keyboard');
  assert.ok(await button(page, 'Create').isDisabled(), 'a space needs a name');
  await page.keyboard.type('docs');
  const docs = dialog.getByRole('checkbox', { name: /^Docs site/ });
  await dialog.getByText('Docs site').click();
  assert.ok(await docs.isChecked(), 'the whole row picks the agent');

  // Text selected and let go outside must not throw the form away.
  const box = await name.boundingBox();
  await page.mouse.move(box.x + 60, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(40, 40, { steps: 5 });
  await page.mouse.up();
  assert.equal(await name.inputValue(), 'docs');
  await page.mouse.click(40, 40);
  await dialog.waitFor({ state: 'detached' });
}

async function phoneLongPress(page, origin) {
  await open(page, origin, `${agents}all`, 390);
  const box = await row(page, 'Payment tests').boundingBox();
  const at = { x: Math.round(box.x + 120), y: Math.round(box.y + box.height / 2) };
  const touch = await page.context().newCDPSession(page);
  await touch.send('Emulation.setTouchEmulationEnabled', { enabled: true });
  await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [at] });
  const menu = page.getByRole('menu');
  await menu.waitFor();
  await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await assertOnTop(menu, 'long-press menu');
  await menuItem(page, 'Rename').waitFor();
}

export const agentChecks = [
  ['an agent’s menu opens by right click and by its button', rowMenu],
  ['stopping an agent asks first', stopAsksFirst],
  ['arrow keys reach and show every agent', keyboardReachesEveryRow],
  ['the wheel draws later agents', wheelDrawsLaterRows],
  ['an agent dragged to another space asks who may see it', dragToAnotherSpace],
  ['the filter narrows a space', filterNarrows],
  ['a new space is named and filled', newSpace],
  ['a long press on the phone opens an agent’s menu', phoneLongPress],
];
