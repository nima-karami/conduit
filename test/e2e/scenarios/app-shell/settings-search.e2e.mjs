import { assert, openAccountSettings, runScenario, settingsGone } from '../../harness.mjs';

await runScenario('settings-search', async ({ page }) => {
  await openAccountSettings(page);
  const settings = page.getByRole('region', { name: 'Settings', exact: true });
  const search = settings.getByRole('combobox', { name: 'Search settings' });
  await search.fill('mo');
  const results = settings.getByRole('grid', { name: 'Search results' });
  const toggle = results.getByRole('switch', { name: 'Animations' });
  const before = await toggle.getAttribute('aria-checked');
  await toggle.click();
  assert(
    (await toggle.getAttribute('aria-checked')) !== before,
    'search updates the live preference',
  );
  assert((await search.inputValue()) === 'mo', 'the result stays open after an edit');
  await search.clear();
  await search.fill('mo');
  const selected = results.getByRole('row', { selected: true });
  await selected.getByRole('button', { name: 'Monospace font', exact: true }).waitFor();
  await search.press('ArrowDown');
  await selected.getByRole('switch', { name: 'Animations' }).waitFor();
  await search.press('ArrowUp');
  await selected.getByRole('button', { name: 'Monospace font', exact: true }).waitFor();
  await search.press('Enter');
  const monospace = settings.getByRole('button', { name: 'Monospace font', exact: true });
  await monospace.waitFor();
  await page.waitForFunction(
    () => document.activeElement?.getAttribute('aria-label') === 'Monospace font',
  );
  assert(
    await monospace.evaluate((element) => element === document.activeElement),
    'Enter opens the row with focus on its control',
  );
  await search.fill('zebra');
  await search.press('Escape');
  assert((await search.inputValue()) === '', 'the first Escape clears the search');
  await search.press('Escape');
  await settingsGone(page);
});
