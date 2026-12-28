import assert from 'node:assert/strict';
import { finishScenario, phase, pollUntil } from '../../harness.mjs';
import { shareSpace, showAgents } from '../../helpers/dashboard.mjs';
import { twoEngines } from '../../helpers/two-engines.mjs';
import { visibleBox } from '../../helpers/visible-box.mjs';

let code = 0;
try {
  await twoEngines('dashboard-space', async ({ page, owner, cloud, directory }) => {
    const { nav, content } = await showAgents(page);
    phase('share a space and show it once, as a group in Agents');
    const { id, name } = shareSpace({ cloud, owner });
    assert(
      await pollUntil(
        async () => (await directory()).spaces.some((space) => space.id === id),
        15000,
      ),
    );
    const inNavigation = nav.getByRole('button', { name: /^Checkout review\b/ });
    phase('group by space with the keyboard alone');
    const view = content.getByRole('button', { name: 'Sort and group', exact: true });
    await view.focus();
    await page.keyboard.press('Enter');
    const bySpace = page
      .getByRole('group', { name: 'Group', exact: true })
      .getByRole('menuitemradio', { name: 'Space', exact: true });
    await bySpace.waitFor();
    const reached = () => bySpace.evaluate((el) => el === document.activeElement);
    for (let step = 0; step < 20 && !(await reached()); step++)
      await page.keyboard.press('ArrowDown');
    assert(await reached(), 'The arrow keys did not reach Group by Space');
    await page.keyboard.press('Enter');
    assert.equal(await bySpace.getAttribute('aria-checked'), 'true');
    await page.keyboard.press('Escape');
    assert(await view.evaluate((el) => el === document.activeElement), 'Escape lost the keyboard');
    const group = content.getByRole('row', { name, exact: true });
    const heading = group.getByRole('button', { name, exact: true });
    await visibleBox(page, heading, 'Shared space in Agents');
    assert.equal(await inNavigation.count(), 0);
    assert.equal(await group.count(), 1);
    phase('share the space from its own menu');
    await group.getByRole('button', { name: `More for ${name}`, exact: true }).click();
    await page.getByRole('menuitem', { name: 'Share', exact: true }).click();
    const sharing = page.getByRole('dialog');
    await sharing.waitFor();
    await page.keyboard.press('Escape');
    await sharing.waitFor({ state: 'hidden' });
    phase('open the space by keyboard and verify its agents and people');
    await heading.press('Enter');
    const area = page.getByRole('region', { name, exact: true });
    const people = area.getByRole('region', { name: 'People', exact: true });
    const library = area.getByRole('region', { name: 'Library', exact: true });
    const agents = area.getByRole('heading', { name: 'Agents', exact: true });
    const agentBox = await visibleBox(page, agents, 'Space agents');
    const sam = await visibleBox(
      page,
      people.getByRole('button', { name: 'Sam', exact: true }),
      'Space member',
    );
    assert(agentBox.x + agentBox.width < sam.x, 'People belong beside Agents');
    // Hidden for a space without Library items (Network core, screen table).
    assert.equal(await library.count(), 0);
    assert.equal(await people.getByRole('button', { name: 'Owner', exact: true }).count(), 1);
    await nav.getByRole('button', { name: /^Agents\b/ }).click();
    await heading.waitFor({ state: 'visible' });
    assert.equal(await group.count(), 1);
    assert.equal(await inNavigation.count(), 0);
  });
} catch (error) {
  console.error(error);
  code = 1;
}
await finishScenario(code);
