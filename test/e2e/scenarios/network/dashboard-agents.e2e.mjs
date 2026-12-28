import assert from 'node:assert/strict';
import { finishScenario, phase } from '../../harness.mjs';
import { seedAgents, showAgents } from '../../helpers/dashboard.mjs';
import { twoEngines } from '../../helpers/two-engines.mjs';
import { visibleBox } from '../../helpers/visible-box.mjs';

let code = 0;
try {
  await twoEngines(
    'dashboard-agents',
    async ({ page, peer, remote, directory, publishHistory }) => {
      const { lead, worker } = await seedAgents({ peer, remote, directory, publishHistory });
      const { content, agents } = await showAgents(page);
      await page
        .getByRole('navigation', { name: 'Dashboard' })
        .getByRole('button', { name: /^Agents\s*500$/ })
        .waitFor();
      phase('group by lead');
      const view = content.getByRole('button', { name: 'Sort and group', exact: true });
      await view.click();
      await page
        .getByRole('group', { name: 'Group', exact: true })
        .getByRole('menuitemradio', { name: 'Parent', exact: true })
        .click();
      await page.keyboard.press('Escape');
      await page.getByRole('menu').waitFor({ state: 'hidden' });
      const tree = content.getByRole('treegrid', { name: 'Agents', exact: true });
      const rows = tree.locator('.agent-row');
      const title = (name) => tree.locator('.agent-row__title').getByText(name, { exact: true });
      const named = (name) =>
        rows.filter({ has: page.locator('.agent-row__title').getByText(name, { exact: true }) });
      const parent = named(lead),
        child = named(worker);
      const a = await visibleBox(page, title(lead), 'Lead');
      const b = await visibleBox(page, title(worker), 'Worker on another machine');
      assert(b.y >= a.y + a.height - 1, 'The worker belongs below the lead');
      assert.equal(await parent.getAttribute('aria-level'), '1');
      assert.equal(await child.getAttribute('aria-level'), '2');
      assert(
        (await rows.count()) < 80,
        'Only the visible part of the 500-agent list should be mounted',
      );
      await tree.press('Home');
      await page.keyboard.press('ArrowRight');
      assert.equal(
        await tree.getAttribute('aria-activedescendant'),
        await child.getAttribute('id'),
      );
      await page.keyboard.press('ArrowLeft');
      assert.equal(
        await tree.getAttribute('aria-activedescendant'),
        await parent.getAttribute('id'),
      );
      phase('measure input to filtered results inside the renderer');
      await content.getByRole('button', { name: 'Search', exact: true }).click();
      const search = content.getByRole('textbox', { name: 'Search Agents' });
      await search.evaluate((field) => {
        field.addEventListener(
          'input',
          () => {
            performance.mark('filter-start');
            const changes = new MutationObserver(() => {
              if (document.querySelectorAll('.agents-page .agent-row').length !== 1) return;
              changes.disconnect();
              performance.measure('filter-results', 'filter-start');
            });
            changes.observe(document.body, {
              subtree: true,
              childList: true,
              attributes: true,
              characterData: true,
            });
          },
          { once: true },
        );
      });
      await page.keyboard.insertText(worker);
      await parent.waitFor({ state: 'detached' });
      await visibleBox(page, title(worker), 'Filtered worker');
      assert.equal(await rows.count(), 1);
      const elapsed = await page.evaluate(
        () => performance.getEntriesByName('filter-results').at(-1)?.duration,
      );
      assert(elapsed < 100, `500 agents filtered in ${elapsed} ms`);
      await page.keyboard.press('Escape');
      await visibleBox(page, title(lead), 'Cleared search');
      assert.equal(await agents.getAttribute('aria-current'), 'page');
    },
  );
} catch (error) {
  console.error(error);
  code = 1;
}
await finishScenario(code);
