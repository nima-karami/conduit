import { assert, openAccountSettings, runScenario } from '../../harness.mjs';

async function click(page, locator) {
  await locator.waitFor({ state: 'visible' });
  await locator.click({ trial: true });
  const rect = await locator.boundingBox();
  const viewport = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }));
  assert(rect && rect.width > 0 && rect.height > 0, 'Visible control has a bounding box');
  const x = rect.x + rect.width / 2;
  const y = rect.y + rect.height / 2;
  assert(
    x > 0 && x < viewport.width && y > 0 && y < viewport.height,
    'Control center is inside the window',
  );
  assert(
    await locator.evaluate(
      (element, point) => element.contains(document.elementFromPoint(point.x, point.y)),
      { x, y },
    ),
    `Click lands on ${locator}`,
  );
  await page.mouse.click(x, y);
}

await runScenario('settings-roles-library', async ({ page, log }) => {
  await openAccountSettings(page);
  const settings = page.getByRole('region', { name: 'Settings', exact: true });
  await click(page, settings.getByRole('button', { name: 'Library', exact: true }));
  const library = settings.getByRole('region', { name: 'Library', exact: true });
  await click(page, library.getByRole('button', { name: '+ New collection' }));
  await library.getByRole('textbox', { name: 'Collection name' }).waitFor({ state: 'visible' });
  await page.keyboard.type('Design refs');
  await page.keyboard.press('Enter');
  const readers = library.getByRole('button', { name: 'Choose who reads it', exact: true });
  await click(page, readers);
  await click(page, library.getByRole('checkbox', { name: 'Worker', exact: true }));
  await library.getByText('Read by Worker').waitFor({ state: 'visible' });

  await click(page, settings.getByRole('button', { name: 'Permissions', exact: true }));
  await click(page, settings.getByRole('tab', { name: 'Roles', exact: true }));
  const roles = settings.getByRole('tabpanel', { name: 'Roles', exact: true });
  const worker = roles.getByRole('row', { name: /^Worker/ });
  const reads = (what) =>
    worker.getByRole('cell', { name: what, exact: true }).waitFor({ state: 'visible' });
  await reads('Design refs');
  await click(page, worker);
  const role = settings.getByRole('region', { name: 'Worker', exact: true });
  const remove = role.getByRole('button', { name: 'Remove Design refs collection', exact: true });
  await remove.waitFor({ state: 'visible' });
  assert(!(await roles.isVisible()), 'The role opens as its own page');
  await click(page, remove);
  await remove.waitFor({ state: 'detached' });
  await role.getByText('None', { exact: true }).waitFor({ state: 'visible' });
  await click(page, page.locator('.toast').getByRole('button', { name: 'Undo' }));
  await remove.waitFor({ state: 'visible' });
  await click(page, remove);
  await remove.waitFor({ state: 'detached' });
  await click(page, role.getByRole('button', { name: 'Back to roles', exact: true }));
  await reads('None');

  await click(page, settings.getByRole('button', { name: 'Library', exact: true }));
  await click(page, library.getByRole('option', { name: /^Design refs/ }));
  await readers.waitFor({ state: 'visible' });
  log('Gave Worker a collection in the Library, took it back, undid that and took it in Roles');
});
