import { showAgents } from './dashboard.mjs';
import { ECHO_AGENT } from './net-helpers.mjs';
import { observeTerminals } from './people.mjs';
import { publishedAgent, twoEngines } from './two-engines.mjs';
import { webCloud } from './web-account.mjs';

export function secondEngineEditor(label, { fixture, run, agentId = ECHO_AGENT }) {
  return twoEngines(
    label,
    async (context) => {
      const { peer, page, directory } = context;
      const data = await fixture(peer.work);
      const sessionId = await publishedAgent(context, { agentId, name: label });
      await observeTerminals(page);
      await showAgents(page);
      await page
        .getByRole('region', { name: 'Agents', exact: true })
        .getByRole('treeitem')
        .filter({ hasText: label })
        .click();
      await run({ ...context, sessionId, data });
    },
    { createCloud: webCloud },
  );
}
