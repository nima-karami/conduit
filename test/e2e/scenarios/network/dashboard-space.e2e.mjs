import assert from 'node:assert/strict';
import { finishScenario, phase, pollUntil } from '../../harness.mjs';
import { shareSpace, showAgents } from '../../helpers/dashboard.mjs';
import { twoEngines } from '../../helpers/two-engines.mjs';
import { visibleBox } from '../../helpers/visible-box.mjs';

let code = 0;
try {
  await twoEngines('dashboard-space', async ({ page, owner, cloud, directory }) => {
    const { nav, content } = await showAgents(page);
    phase('share a space and show it once in both navigation and Agents');
    const { id, name } = shareSpace({ cloud, owner });
    assert(
      await pollUntil(
        async () => (await directory()).spaces.some((space) => space.id === id),
        15000,
      ),
    );
    const link = nav.getByRole('button', { name: /^Checkout review\b/ });
    const group = content.getByRole('region', { name, exact: true });
    const heading = group.getByRole('button', { name, exact: true });
    const a = await visibleBox(page, link, 'Shared space in navigation');
    const b = await visibleBox(page, heading, 'Shared space in Agents');
    assert(a.x + a.width <= b.x, 'Navigation and space group must not overlap');
    assert.equal(await link.count(), 1);
    assert.equal(await group.count(), 1);
    phase('open the space by keyboard and verify its agents and people');
    await link.press('Enter');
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
    assert.equal(await link.count(), 1);
  });
} catch (error) {
  console.error(error);
  code = 1;
}
await finishScenario(code);
