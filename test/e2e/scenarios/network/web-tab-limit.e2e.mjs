import assert from 'node:assert/strict';
import { finishScenario, logicalLines, phase, pollUntil } from '../../harness.mjs';
import { ECHO_AGENT } from '../../helpers/net-helpers.mjs';
import { twoEngineDirectory } from '../../helpers/two-engines.mjs';
import { visibleBox } from '../../helpers/visible-box.mjs';
import { webAccount, webCloud } from '../../helpers/web-account.mjs';

async function tabLimit({ cloud, peer, remote, bName }) {
  const name = 'Shared terminal';
  const { sessionId } = await peer.c2.call('sessions.create', {
    agentId: ECHO_AGENT,
    home: peer.work,
    name,
  });
  assert((await peer.c2.call('sessions.start', { sessionId })).ok);
  await webAccount(
    'web-tab-limit',
    async ({ login, newTab, closeTab }) => {
      await login();
      phase('fill the signed-in browser’s relay slots with ordinary tabs');
      const dashboard = (tab) => tab.getByRole('navigation', { name: 'Dashboard' });
      let existing;
      for (let index = 1; index < 10; index++) {
        existing = await newTab();
        await dashboard(existing).waitFor();
      }

      phase('open one more tab and retry after closing another');
      const extra = await newTab();
      const limit = extra.getByRole('alertdialog', { name: 'Too many tabs are open' });
      const retry = limit.getByRole('button', { name: 'Try again', exact: true });
      await visibleBox(extra, retry, 'Try again after the tab limit');
      assert.equal(await retry.isEnabled(), true);

      assert(existing);
      await closeTab(existing);
      await retry.click();
      await limit.waitFor({ state: 'hidden' });
      await dashboard(extra)
        .getByRole('button', { name: /^Machines\b/ })
        .click();
      await extra
        .getByRole('article', { name: bName, exact: true })
        .getByRole('button', { name, exact: true })
        .click();
      await extra.locator('.xterm:visible').click();
      const marker = 'ReconnectedAfterClosingATab';
      await extra.keyboard.insertText(marker);
      assert(
        await pollUntil(
          async () =>
            (await logicalLines(extra, `machine:${remote}:${sessionId}`))?.some((line) =>
              line.includes(`ECHO:${marker}`),
            ),
          10000,
        ),
        'The retried tab did not connect to the remote terminal',
      );
    },
    cloud,
  );
}

let code = 0;
try {
  await twoEngineDirectory('web-tab-limit', tabLimit, { createCloud: webCloud });
} catch (error) {
  console.error(error);
  code = 1;
}
await finishScenario(code);
