import { assert, openSession, runScenario, showRightView } from '../../harness.mjs';
import { fileRowByName } from '../../helpers/file-tree.mjs';
import { sampleProject } from '../../helpers/sample-project.mjs';

const project = sampleProject();

runScenario('explorer-icons', async ({ page, log }) => {
  await openSession(page, { path: project });

  // Capture the live settings object so we can post a valid full updateSettings payload.
  await page.evaluate(() => {
    window.__settings = null;
    window.agentDeck.subscribe((m) => {
      if (m.type === 'state') window.__settings = m.settings;
    });
    window.agentDeck.post({ type: 'ready' });
  });

  await showRightView(page, 'files');
  await page.locator('.filerow').first().waitFor({ state: 'attached', timeout: 20000 });

  const row = fileRowByName(page, 'package.json').first();
  await row.waitFor({ state: 'attached', timeout: 20000 });

  const icon = row.locator('.filerow__icon');
  const color = await icon.first().getAttribute('stroke');
  assert(color && color !== 'currentColor', 'a file icon has its type color');
  const cur = await page.evaluate(() => window.__settings);
  assert(cur, 'should have captured the live settings object');
  await page.evaluate((settings) => {
    window.agentDeck.post({ type: 'updateSettings', settings: { ...settings, iconPack: 'none' } });
  }, cur);
  await page.waitForFunction(
    () => window.__settings && !Object.hasOwn(window.__settings, 'iconPack'),
  );
  assert(
    (await icon.first().getAttribute('stroke')) === color,
    'the retired choice cannot hide file colors',
  );
  log('Explorer keeps its file type colors after receiving the retired choice');
});
