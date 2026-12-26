import assert from 'node:assert/strict';
import { finishScenario, logicalLines, phase, pollUntil } from '../../harness.mjs';
import { ECHO_AGENT } from '../../helpers/net-helpers.mjs';
import { twoEngineDirectory } from '../../helpers/two-engines.mjs';
import { visibleBox } from '../../helpers/visible-box.mjs';
import { webAccount, webCloud } from '../../helpers/web-account.mjs';

async function tabs({ cloud, peer, remote, bName, directory }) {
  const names = ['First tab', 'Second tab'];
  const ids = [];
  for (const name of names) {
    const { sessionId } = await peer.c2.call('sessions.create', {
      agentId: ECHO_AGENT,
      home: peer.work,
      name,
    });
    assert((await peer.c2.call('sessions.start', { sessionId })).ok);
    ids.push(`machine:${remote}:${sessionId}`);
  }
  const machines = (await directory()).machines.map((m) => m.name);
  assert.equal(machines.length, 2);
  await webAccount(
    'web-two-tabs',
    async ({ page, login, newTab, account, origin }) => {
      await login();
      const showDirectory = async (tab) => {
        // A tab opens in the last view, and the other tab may just have made that Editor.
        await tab.getByRole('button', { name: 'Dashboard', exact: true }).click();
        await tab
          .getByRole('navigation', { name: 'Dashboard' })
          .getByRole('button', { name: /^Machines\b/ })
          .click();
        const card = (name) => tab.getByRole('article', { name, exact: true });
        for (const name of machines) await visibleBox(tab, card(name), name);
        for (const name of names)
          await visibleBox(tab, card(bName).getByRole('button', { name, exact: true }), name);
        return card(bName);
      };
      const other = await newTab();
      const views = [page, other];
      const selected = (i) =>
        views[i].evaluate((id) => !!window.__terms?.[id]?.element?.checkVisibility(), ids[i]);
      for (const [i, tab] of views.entries()) {
        const machine = await showDirectory(tab);
        await machine.getByRole('button', { name: names[i], exact: true }).click();
        await visibleBox(
          tab,
          tab.locator('.terminal-grid-scroll:visible').filter({ has: tab.locator('.xterm') }),
          names[i],
        );
        assert(
          await pollUntil(() => selected(i), 15000),
          `Opening ${names[i]} selected the wrong session`,
        );
      }
      async function echo(i, marker) {
        const tab = views[i];
        await tab.bringToFront();
        await tab.locator('.xterm:visible').click();
        assert(await selected(i), `${names[i]} switched sessions before input`);
        await tab.keyboard.insertText(marker);
        assert(
          await pollUntil(
            async () =>
              (await logicalLines(tab, ids[i]))?.some((line) => line.includes(`ECHO:${marker}`)),
            10000,
          ),
          `${names[i]} lost its terminal`,
        );
      }
      phase('exchange fresh terminal output in both tabs for a full minute');
      const start = performance.now();
      let round = 0;
      assert(
        await pollUntil(
          async () => {
            round++;
            for (const i of [0, 1]) await echo(i, `Tab${i}Round${round}End`);
            return performance.now() - start >= 60000;
          },
          90000,
          3000,
        ),
      );
      assert(round >= 3);
      phase('close the second tab and keep the first terminal live');
      await other.close();
      await echo(0, 'AfterClose');
      const reopened = await newTab();
      await showDirectory(reopened);
      phase('sign out once and verify both open tabs lose access without reloading');
      await page.bringToFront();
      // The terminal keeps Ctrl+, for its agent.
      await page.getByRole('button', { name: 'Dashboard', exact: true }).click();
      await account();
      await page.getByRole('button', { name: 'Sign out', exact: true }).click();
      const response = page.waitForResponse(
        (r) => r.url() === `${origin}/v2/auth/sign-out` && r.ok(),
      );
      await page
        .getByRole('alertdialog', { name: 'Sign out?' })
        .getByRole('button', { name: 'Sign out', exact: true })
        .press('Enter');
      await response;
      for (const tab of [page, reopened]) {
        await tab.getByRole('navigation', { name: 'Dashboard' }).waitFor({ state: 'detached' });
        await tab.locator('.xterm').waitFor({ state: 'detached' });
        await visibleBox(tab, tab.getByText(/Sign in/i).first(), 'Signed-out tab');
      }
    },
    cloud,
  );
}
let code = 0;
try {
  await twoEngineDirectory('web-two-tabs', tabs, { createCloud: webCloud });
} catch (error) {
  console.error(error);
  code = 1;
}
await finishScenario(code);
