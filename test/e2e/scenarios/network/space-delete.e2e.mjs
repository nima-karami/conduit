// A space deleted in the browser is gone on the owner's computers, also on one that was off.
import assert from 'node:assert/strict';
import { finishScenario, phase, pollUntil } from '../../harness.mjs';
import { twoEngineDirectory } from '../../helpers/two-engines.mjs';
import { webAccount, webCloud } from '../../helpers/web-account.mjs';

const NAME = 'Doomed';
const snapshot = (server) => server.c2.call('events.subscribe');
const projects = async (server) => (await snapshot(server)).stores.projects;
const named = async (server) => (await projects(server)).find(({ name }) => name === NAME);
const gone = (server, what) =>
  pollUntil(async () => (await named(server)) === undefined, 45000).then((ok) =>
    assert(ok, `${what} still has the project`),
  );

let code = 0;
try {
  await twoEngineDirectory(
    'space-delete',
    async ({ cloud, first, peer, directory }) => {
      phase('a project of one name on both computers is one space, with an agent in it');
      const agent = await first.c2.call('sessions.create', {
        agentId: process.platform === 'win32' ? 'shell:cmd' : 'shell:sh',
        home: first.work,
        roots: [],
        name: 'Worker',
      });
      await first.c2.call('sessions.start', { sessionId: agent.sessionId });
      for (const server of [first, peer]) await server.c2.call('projects.create', { name: NAME });
      const ids = await pollUntil(async () => {
        const [a, b] = await Promise.all([named(first), named(peer)]);
        return a?.space && a.space === b?.space && { here: a.id, there: b.id };
      }, 45000);
      assert(ids, 'The two projects did not become one space');
      await first.c2.call('sessions.mutate', {
        sessionId: agent.sessionId,
        mutation: { op: 'setProject', projectId: ids.here, confirmedGains: [], confirmedRules: [] },
      });
      const kept = async () =>
        (await snapshot(first)).sessions.find(({ id }) => id === agent.sessionId);
      assert.equal((await kept()).projectId, ids.here);

      await peer.restart(async () => {
        phase('delete the space in the browser while the second computer is off');
        await webAccount(
          'space-delete',
          async ({ page, login }) => {
            await login();
            await page
              .getByRole('radiogroup', { name: 'View', exact: true })
              .getByRole('radio', { name: 'Editor', exact: true })
              .click();
            const row = page.locator(`.sidebar button[data-space-id][aria-label^="${NAME}"]`);
            await row.click({ button: 'right' });
            await page.getByRole('menuitem', { name: 'Delete space…' }).click();
            await page
              .locator('.confirm')
              .getByRole('button', { name: 'Delete space', exact: true })
              .click();
            await row.waitFor({ state: 'detached' });
          },
          cloud,
        );
        await gone(first, 'The first computer');
        const agentNow = await kept();
        assert(agentNow && !agentNow.projectId, 'The agent did not stay, without a space');
      });

      phase('the second computer comes back');
      await gone(peer, 'The second computer');
      const back = await pollUntil(
        async () =>
          (await directory()).spaces.some(({ name }) => name === NAME) ||
          (await named(first)) !== undefined ||
          (await named(peer)) !== undefined,
        10000,
      );
      assert(!back, 'The deleted space came back');
    },
    { createCloud: webCloud },
  );
} catch (error) {
  console.error(error);
  code = 1;
}
await finishScenario(code);
