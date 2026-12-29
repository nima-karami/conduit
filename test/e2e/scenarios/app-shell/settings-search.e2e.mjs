/**
 * Settings' search with a real keyboard: an old word finds its page, the arrows move, Enter opens the
 * page with the focus on the control, and Escape clears the search before it leaves Settings.
 */
import { assert, openAccountSettings, runScenario, settingsGone } from '../../harness.mjs';

await runScenario('settings-search', async ({ page, log }) => {
  await openAccountSettings(page);
  const settings = page.getByRole('region', { name: 'Settings', exact: true });
  const field = settings.getByRole('combobox', { name: 'Search settings', exact: true });
  const results = settings.getByRole('listbox', { name: 'Search results', exact: true });
  const chosen = results.getByRole('option', { selected: true });
  const focused = () =>
    page.evaluate(
      () => document.activeElement?.closest('[data-setting]')?.getAttribute('data-setting') ?? null,
    );

  await field.click();
  await page.keyboard.type('autosave');
  await results.waitFor();
  assert((await chosen.textContent()) === 'General', 'the first hit is not the chosen one');
  await page.keyboard.press('ArrowDown');
  assert((await chosen.textContent()) === 'Auto save', 'the arrow did not move to the setting');
  await page.keyboard.press('Enter');
  await results.waitFor({ state: 'detached' });
  await settings.getByRole('heading', { name: 'General', exact: true }).waitFor();
  assert((await focused()) === 'Auto save', 'Enter did not put the focus on the control');
  log('autosave led to Auto save on General ✓');

  await field.click();
  await page.keyboard.type('zebra');
  await settings.getByText('Nothing matches', { exact: true }).waitFor();
  await page.keyboard.press('Escape');
  assert((await field.inputValue()) === '', 'Escape did not clear the search');
  assert(await settings.isVisible(), 'the first Escape left Settings');
  await page.keyboard.press('Escape');
  await settingsGone(page);
  log('Escape cleared the search, then left ✓');
});
