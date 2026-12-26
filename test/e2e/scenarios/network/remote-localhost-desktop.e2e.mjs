/**
 * Pages a second Engine serves on `localhost`, in Desktop, with real
 * input. The viewer's own server has the same port on `[::1]`, which a browser tries for
 * `localhost` and the Engine never dials, so any connection there came straight from the viewer.
 * What desktop-remote-localhost.e2e.mjs proves is not repeated. Desktop's rule for a public host
 * is left to unit tests: it checks real addresses, and a harness can only serve private ones.
 * Screenshots: CONDUIT_E2E_SHOTS=<dir>.
 */
import assert from 'node:assert/strict';
import { evaluateMain, finishScenario, phase, pollUntil, runCommand } from '../../harness.mjs';
import { showAgents } from '../../helpers/dashboard.mjs';
import { clickGuest } from '../../helpers/middle-click-fixture.mjs';
import { callTool, ECHO_AGENT, startAgent } from '../../helpers/net-helpers.mjs';
import { observeTerminals, withSharedMachine } from '../../helpers/people.mjs';
import { openedTab, servers, shot, TOOLS_AGENT, title } from '../../helpers/remote-localhost.mjs';

const agentItem = (page) =>
  page
    .getByRole('region', { name: 'Agents', exact: true })
    .getByRole('treeitem')
    .filter({ hasText: TOOLS_AGENT });
/** What the guest showing `url` answers for `expression`; null while there is no such guest. */
function inGuest(app, url, expression) {
  return evaluateMain(
    app,
    ({ webContents }, input) =>
      webContents
        .getAllWebContents()
        .find((w) => w.getType() === 'webview' && w.getURL() === input.url)
        ?.executeJavaScript(input.expression)
        .catch(() => null) ?? null,
    { url, expression },
  );
}

async function inDesktop({ peer, remote, owner, page: ownerPage, guest }) {
  const web = await servers();
  const { app, page } = guest;
  try {
    const reads = async (id, wanted) =>
      assert(
        await pollUntil(
          async () =>
            (await inGuest(app, web.url(), `document.getElementById('${id}')?.textContent`)) ===
            wanted,
          20000,
        ),
        `#${id} never read ${wanted}`,
      );
    const answer = await ownerPage.evaluate(
      (body) =>
        window.agentDeck.network.invoke({ op: 'cloud', route: 'PUT grants', request: { body } }),
      {
        network: owner.network,
        to: guest.person.id,
        level: 'control',
        agentsToo: false,
        on: { kind: 'machine', id: remote },
      },
    );
    assert.equal(answer.ok, true);
    const { sessionId } = await peer.c2.call('sessions.create', {
      agentId: ECHO_AGENT,
      home: peer.work,
      name: title,
    });
    assert((await peer.c2.call('sessions.start', { sessionId })).ok);

    phase('Desktop: what an agent opens reaches its owner’s Desktop, with no window at the agent');
    const agent = await startAgent(peer, [], TOOLS_AGENT);
    await showAgents(ownerPage);
    await agentItem(ownerPage).click({ timeout: 30000 });
    await ownerPage.locator('.xterm:visible').waitFor();
    const forOwner = `http://localhost:${web.port}/owner`;
    const answered = await callTool(peer, agent, 'open_url', { url: forOwner });
    assert(!answered.error, JSON.stringify(answered));
    await openedTab(ownerPage, 'owner').waitFor();

    await observeTerminals(page);
    await showAgents(page);
    await page
      .getByRole('region', { name: 'Agents', exact: true })
      .getByRole('treeitem')
      .filter({ hasText: title })
      .click({ timeout: 30000 });
    await page.locator('.xterm:visible').waitFor();

    phase('Desktop: the agent’s page loads a script from a second port of that machine');
    await runCommand(page, 'Open web page…');
    await page.getByRole('dialog').locator('.modal__input').fill(web.url());
    await page.keyboard.press('Enter');
    const retry = page.getByRole('button', { name: 'Try again', exact: true });
    assert(
      await pollUntil(async () => {
        if (await retry.isVisible()) await retry.click();
        return (await inGuest(app, web.url(), 'true')) === true;
      }, 30000),
      'The page did not open',
    );
    await reads('second', 'second port');
    await reads('who', 'nobody');

    phase('Desktop: a form login survives a reload, and a socket behind it opens');
    await clickGuest(app, web.url(), 'left', 20, 20);
    await reads('who', 'sam');
    await reads('private', 'behind the login');
    assert.deepEqual(web.seen.logins, ['POST user=sam']);
    const before = web.seen.loads;
    await page.getByRole('button', { name: 'Reload', exact: true }).click();
    await reads('load', String(before + 1));
    await reads('who', 'sam');
    await reads('private', 'behind the login');
    await shot(page, 'desktop-signed-in');
    assert.equal(web.seen.viewer, 0, 'The viewer’s own localhost was contacted');
  } finally {
    web.close();
  }
}

let code = 0;
try {
  await withSharedMachine('remote-localhost-desktop', inDesktop);
} catch (error) {
  console.error(error);
  code = 1;
}
await finishScenario(code);
