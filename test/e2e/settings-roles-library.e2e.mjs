import { assert, runScenario } from './harness.mjs';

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

await runScenario(
  'settings-roles-library',
  async ({ page, log }) => {
    await click(page, page.locator('.footbtn[title^="Settings"]'));
    const settings = page.getByRole('region', { name: 'Settings', exact: true });
    await click(page, settings.getByRole('button', { name: 'Library', exact: true }));
    const library = settings.getByRole('region', { name: 'Library', exact: true });
    await click(page, library.getByRole('button', { name: '+ New collection' }));
    await library.getByRole('textbox', { name: 'Collection name' }).waitFor({ state: 'visible' });
    await page.keyboard.type('Design refs');
    await page.keyboard.press('Enter');
    await click(
      page,
      library.getByRole('button', { name: 'Choose who reads it in MCP › Roles ›' }),
    );
    const roles = settings.getByRole('tabpanel', { name: 'Roles', exact: true });
    const worker = roles.getByRole('row', { name: /^Worker/ });
    await worker.getByRole('cell', { name: 'None', exact: true }).waitFor({ state: 'visible' });
    const drawer = roles.getByRole('complementary', { name: 'Worker', exact: true });
    if (!(await drawer.isVisible())) await click(page, worker);
    const checklist = drawer.getByRole('group', { name: 'Library collections it can read' });
    const box = checklist.getByRole('checkbox', { name: 'Design refs' });
    const back = settings.getByRole('button', { name: '‹ Back to Library · Design refs' });
    const backRect = await back.boundingBox();
    const titleRect = await settings
      .getByRole('heading', { name: 'MCP', exact: true })
      .boundingBox();
    const tableRect = await roles.getByRole('table').boundingBox();
    const checklistRect = await checklist.boundingBox();
    assert(
      backRect && titleRect && backRect.y + backRect.height <= titleRect.y,
      'Back link sits above the MCP title',
    );
    assert(
      tableRect && checklistRect && checklistRect.x >= tableRect.x + tableRect.width,
      'The checklist sits beside the role table',
    );
    await click(page, box);
    await worker
      .getByRole('cell', { name: 'Design refs', exact: true })
      .waitFor({ state: 'visible' });
    await click(
      page,
      page
        .locator('.toast')
        .filter({ hasText: 'Worker can now read Design refs.' })
        .getByRole('button', { name: 'Undo' }),
    );
    await worker.getByRole('cell', { name: 'None', exact: true }).waitFor({ state: 'visible' });
    assert(!(await box.isChecked()), 'Undo clears the checkbox');
    await click(page, box);
    await worker
      .getByRole('cell', { name: 'Design refs', exact: true })
      .waitFor({ state: 'visible' });
    await click(page, back);
    const collection = library.getByRole('option', { name: /^Design refs/ });
    await collection.waitFor({ state: 'visible' });
    assert(
      await collection.evaluate((row) => row === document.activeElement),
      'Back focuses the collection row',
    );
    assert(
      (await collection.getAttribute('aria-selected')) === 'true',
      'Back restores the collection selection',
    );
    await library.getByText('Read by Worker', { exact: false }).waitFor({ state: 'visible' });
    await click(page, library.getByRole('button', { name: 'See reads in MCP › Activity ›' }));
    await settings
      .getByRole('tabpanel', { name: 'Activity', exact: true })
      .waitFor({ state: 'visible' });
    await back.waitFor({ state: 'hidden' });
    log(
      'Set and undid Worker access, returned to the same collection, and followed the Activity link',
    );
  },
  { openFolder: false },
);
