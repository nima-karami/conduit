import { assert, runScenario } from './harness.mjs';

async function click(page, locator) {
  await locator.waitFor({ state: 'visible' });
  await locator.scrollIntoViewIfNeeded();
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
    'Click lands on the control',
  );
  await page.mouse.click(x, y);
}

await runScenario(
  'settings-roles-library',
  async ({ page, log }) => {
    await click(page, page.locator('.footbtn[title^="Settings"]'));
    const settings = page.getByRole('region', { name: 'Settings', exact: true });
    const mcp = settings.getByRole('button', { name: 'MCP', exact: true });
    const roles = settings.getByRole('tab', { name: 'Roles', exact: true });
    const worker = settings.getByRole('row', { name: /^Worker/ });
    const drawer = settings.getByRole('complementary', { name: 'Worker', exact: true });
    const access = drawer.getByRole('region', { name: 'Library collections', exact: true });

    await click(page, mcp);
    await click(page, roles);
    await click(page, worker);
    await access.getByText('No collections yet.', { exact: true }).waitFor({ state: 'visible' });
    await click(page, access.getByRole('button', { name: 'Open Settings › Library' }));
    const library = settings.getByRole('region', { name: 'Library', exact: true });
    await click(page, library.getByRole('button', { name: 'New collection' }));
    await click(page, library.getByRole('textbox', { name: 'Collection name' }));
    await page.keyboard.type('Writing');
    await click(page, library.getByRole('button', { name: 'Save', exact: true }));
    await library.getByRole('option', { name: /^Writing/ }).waitFor({ state: 'visible' });

    await click(page, mcp);
    await click(page, worker);
    const combo = access.getByRole('combobox', { name: 'Add a collection for Worker' });
    await click(page, combo);
    await page.keyboard.type('Wri');
    const choices = access.getByRole('listbox', { name: 'Collections' });
    await choices.getByRole('option', { name: 'Writing' }).waitFor({ state: 'visible' });
    const input = await combo.boundingBox();
    const list = await choices.boundingBox();
    assert(
      input &&
        list &&
        list.y >= input.y + input.height &&
        list.x <= input.x &&
        list.x + list.width >= input.x + input.width,
      'Role Library options sit below their input',
    );
    await page.keyboard.press('Enter');
    const remove = access.getByRole('button', { name: 'Remove Writing' });
    await remove.waitFor({ state: 'visible' });
    await click(page, drawer.getByRole('button', { name: 'Close', exact: true }));
    await drawer.waitFor({ state: 'hidden' });
    await click(page, worker);
    await remove.waitFor({ state: 'visible' });
    await click(page, remove);
    await access
      .getByText('No collections. Agents with this role read nothing from the Library.', {
        exact: true,
      })
      .waitFor({ state: 'visible' });
    log('Worker Library permissions saved, reopened and removed');
  },
  { openFolder: false },
);
