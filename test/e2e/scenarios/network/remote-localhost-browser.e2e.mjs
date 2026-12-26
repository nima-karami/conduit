/**
 * Pages a second Engine serves on `localhost`, in the browser client, with real
 * input. The viewer's own server has the same port on `[::1]`, which a browser tries for
 * `localhost` and the Engine never dials, so any connection there came straight from the viewer.
 * What desktop-remote-localhost.e2e.mjs proves is not repeated.
 * Screenshots: CONDUIT_E2E_SHOTS=<dir>.
 */
import assert from 'node:assert/strict';
import { defaultShellAgent, finishScenario, phase, pollUntil, runCommand } from '../../harness.mjs';
import { agentRecords, callTool, startAgent } from '../../helpers/net-helpers.mjs';
import {
  openedTab,
  servers,
  shot,
  TOOLS_AGENT,
  tabNamed,
  title,
} from '../../helpers/remote-localhost.mjs';
import { tap } from '../../helpers/touch.mjs';
import { publishedAgent, twoEngineDirectory } from '../../helpers/two-engines.mjs';
import { visibleBox } from '../../helpers/visible-box.mjs';
import { webAccount, webCloud } from '../../helpers/web-account.mjs';

const RELOADS = 40;

/** Where `wanted` is printed in the visible terminal, as a point to click. */
async function printed(page, wanted) {
  const cell = await pollUntil(
    () =>
      page.evaluate((text) => {
        for (const term of Object.values(window.__terms ?? {})) {
          if (!term.element?.offsetWidth) continue;
          const buffer = term.buffer.active;
          for (let y = term.rows - 1; y >= 0; y--) {
            const line = buffer.getLine(buffer.viewportY + y)?.translateToString() ?? '';
            const x = line.indexOf(text);
            if (x >= 0) return { x: x + 3, y, cols: term.cols, rows: term.rows };
          }
        }
        return null;
      }, wanted),
    15000,
  );
  assert(cell, `The terminal never showed ${wanted}`);
  const screen = await visibleBox(page, page.locator('.xterm-screen:visible'), 'Terminal screen');
  return {
    x: screen.x + ((cell.x + 0.5) * screen.width) / cell.cols,
    y: screen.y + ((cell.y + 0.5) * screen.height) / cell.rows,
  };
}

async function inBrowser({ cloud, peer, remote, owner, directory, bName }) {
  const web = await servers();
  try {
    const sam = await cloud.person('Sam');
    const api = async (person, route, body) => {
      const [method, path] = route.split(' ');
      const response = await fetch(`${cloud.origin}/v2/${path}`, {
        method,
        headers: {
          cookie: cloud.signIn(person.id),
          origin: cloud.origin,
          'content-type': 'application/json',
        },
        body: body && JSON.stringify(body),
        signal: AbortSignal.timeout(20000),
      });
      const answer = await response.json();
      assert(answer.ok, `${route}: ${answer.error}`);
      return answer.value;
    };
    const roles = await api(owner, `GET networks/${owner.network}/roles`);
    const invited = await api(owner, `POST networks/${owner.network}/invites`, {
      role: roles.find((role) => role.name === 'Guest').id,
      email: null,
      shares: [],
    });
    const token = new URL(invited.url).pathname.split('/').at(-1);
    await api(sam, `POST invites/${token}/answer`, { accept: true });
    const share = (level) =>
      api(owner, 'PUT grants', {
        network: owner.network,
        to: sam.id,
        level,
        agentsToo: false,
        on: { kind: 'machine', id: remote },
      });
    await share('control');
    const agent = await startAgent(peer, [], TOOLS_AGENT);
    // Sized by the test's own client, which therefore holds the terminal until Sam takes it.
    await publishedAgent(
      { peer, directory },
      { agentId: defaultShellAgent(), name: title, size: { cols: 100, rows: 30 } },
    );

    await webAccount(
      'remote-localhost-browser',
      async ({ page, login }) => {
        await login();
        const frame = page.frameLocator('iframe.webview__frame:visible').frameLocator('iframe');
        const reads = async (id, wanted, within = 20000) =>
          assert(
            await pollUntil(
              async () =>
                (await frame
                  .locator(`#${id}`)
                  .textContent({ timeout: 500 })
                  .catch(() => null)) === wanted,
              within,
            ),
            `#${id} never read ${wanted}; it reads ${await frame
              .locator(`#${id}`)
              .textContent({ timeout: 500 })
              .catch(() => 'nothing')}`,
          );
        const address = page.locator('.webview__address:visible');
        const terminalTab = page.locator('button.tab[data-tabid="__terminal__"]');
        const submit = async (line) => {
          await page.locator('.xterm:visible').click();
          await page.keyboard.type(line);
          await page.keyboard.press('Enter');
        };

        phase('browser: open the agent on the other machine');
        await page
          .getByRole('navigation', { name: 'Dashboard' })
          .getByRole('button', { name: /^Machines\b/ })
          .click();
        await page
          .getByRole('article', { name: bName, exact: true })
          .getByRole('button', { name: title, exact: true })
          .click({ timeout: 30000 });
        await page.locator('.xterm:visible').waitFor();
        await page.getByRole('button', { name: 'Take control', exact: true }).click();
        await page
          .getByRole('button', { name: 'Take control', exact: true })
          .waitFor({ state: 'detached' });

        phase('browser: Open web page shows the agent’s page, with a working WebSocket');
        await runCommand(page, 'Open web page…');
        await page.getByRole('dialog').locator('.modal__input').fill(web.url());
        await page.keyboard.press('Enter');
        await reads('echo', 'over the channel');
        await reads('who', 'nobody');
        assert.equal(await address.inputValue(), `localhost:${web.port}/`);
        await visibleBox(page, page.locator('.webview__machine:visible'), 'Machine name');
        await page.locator('.tabbar .tab').filter({ hasText: 'Agent page' }).waitFor();
        await shot(page, 'browser-1-agent-page');

        phase('browser: a public script and a second port are refused, silently');
        await reads('refused', `localhost:${web.second} public.invalid`);
        await reads('second', '');
        assert.equal(web.seen.second, 0, 'The second port was reached');
        assert.equal(await page.locator('.webview__error:visible').count(), 0);

        phase('browser: an address printed in the terminal shows the page too');
        await terminalTab.click();
        // Printed in two pieces, so the command line never reads as the address.
        // Split, so that only the output holds a whole address, in any shell.
        await submit(`node -e "console.log('http://loc'+'alhost:${web.port}/term')"`);
        const at = await printed(page, `localhost:${web.port}/term`);
        await page.mouse.move(at.x, at.y - 40);
        await page.mouse.move(at.x, at.y, { steps: 4 });
        // The link is a target only once the terminal has found it under the pointer.
        await page.locator('.xterm:visible .xterm-cursor-pointer').waitFor();
        await page.mouse.click(at.x, at.y);
        await frame.getByRole('heading', { name: 'term', exact: true }).waitFor();

        phase('browser, as a phone: back to an open page after leaving it');
        const wide = page.viewportSize();
        await page.setViewportSize({ width: 390, height: 844 });
        const devtools = await page.context().newCDPSession(page);
        await devtools.send('Emulation.setTouchEmulationEnabled', { enabled: true });
        const button = (name) => page.getByRole('button', { name, exact: true });
        const openPage = async () => {
          await tap(page, button('Agent actions'));
          await tap(page, page.getByRole('menuitem', { name: 'term', exact: true }));
          await address.waitFor({ timeout: 10000 });
          assert.equal(await address.inputValue(), `localhost:${web.port}/term`);
        };
        // A window that narrows starts at the list of agents, as a phone does.
        await page.getByRole('heading', { name: 'Agents', level: 1 }).waitFor();
        await tap(page, page.getByRole('treeitem', { name: new RegExp(title) }));
        await openPage();
        await tap(page, button('Back'));
        await address.waitFor({ state: 'hidden' });
        await openPage();
        await shot(page, 'phone-page-again');
        await devtools.send('Emulation.setTouchEmulationEnabled', { enabled: false });
        await devtools.detach();
        await page.setViewportSize(wide ?? { width: 1280, height: 800 });

        phase('browser: a redirect is followed on the same machine');
        await address.fill(web.url());
        await address.press('Enter');
        await reads('echo', 'over the channel');
        await frame.locator('#old').click();
        await frame.getByRole('heading', { name: 'landed', exact: true }).waitFor();
        await address.fill(web.url());
        await address.press('Enter');
        await reads('echo', 'over the channel');

        phase('browser: a form signs in, and the cookie it sets reaches a socket');
        await frame.locator('#form').click();
        await reads('who', 'sam');
        await reads('private', 'behind the login');
        assert.deepEqual(web.seen.logins, ['POST user=sam']);
        assert.equal(await frame.locator('body').evaluate(() => document.cookie), '');
        // The browser puts an error page where the form would have gone, so what it refused is
        // read from its console.
        const complaints = [];
        const heard = (message) => complaints.push(message.text());
        page.on('console', heard);
        await frame.locator('#outside').click();
        assert(
          await pollUntil(
            () => complaints.some((text) => /forms\.invalid.*form-action 'self'/.test(text)),
            10000,
          ),
          `The form to another origin was not refused: ${complaints.join('; ')}`,
        );
        page.off('console', heard);
        await address.fill(web.url());
        await address.press('Enter');
        await reads('who', 'sam');
        await reads('who', 'sam');

        phase(`browser: ${RELOADS} reloads with an event stream and two sockets`);
        for (let i = 1; i <= RELOADS; i++) {
          const next = web.seen.loads + 1;
          await frame.locator('#reload').click();
          await reads('load', String(next));
          await reads('stream', `stream ${next}`);
          await reads('who', 'sam');
          await reads('echo', 'over the channel');
          await reads('private', 'behind the login');
        }
        // One for each open tab, a hidden one included; none for a page that was reloaded away.
        const frames = await page.locator('iframe.webview__frame').count();
        assert(
          await pollUntil(() => web.streams.size <= frames && web.sockets.size <= 2 * frames, 5000),
          `${web.streams.size} event streams and ${web.sockets.size} sockets for ${frames} pages`,
        );

        phase('browser: taking Control away closes the page within 5 s');
        const taken = Date.now();
        await share('view');
        await page
          .locator('.webview__error-title:visible')
          .getByText('You need Control to open this page', { exact: true })
          .waitFor({ timeout: 5000 });
        assert(
          await pollUntil(
            () => web.sockets.size === 0 && web.streams.size === 0,
            5000 - (Date.now() - taken),
          ),
          `Outlived Control: ${web.sockets.size} sockets, ${web.streams.size} streams`,
        );
        console.log(`Control was taken and the page closed after ${Date.now() - taken} ms.`);
        await shot(page, 'browser-2-control-taken');
        assert.equal(web.seen.viewer, 0, 'The viewer’s own localhost was contacted');

        phase('browser: with Control, what the agent opens is a tab here');
        await share('control');
        await page.getByRole('button', { name: 'Dashboard', exact: true }).click();
        await page
          .getByRole('navigation', { name: 'Dashboard' })
          .getByRole('button', { name: /^Machines\b/ })
          .click();
        await page
          .getByRole('article', { name: bName, exact: true })
          .getByRole('button', { name: TOOLS_AGENT, exact: true })
          .click({ timeout: 30000 });
        await page.locator('.xterm:visible').waitFor();
        // Nobody has typed to this agent yet, so there is nobody to ask.
        const take = page.getByRole('button', { name: 'Take control', exact: true });
        await take.click();
        await take.waitFor({ state: 'detached' });
        const url = `http://localhost:${web.port}/shown`;
        // Typed here by Sam: a call typed at the agent's machine would take Control back.
        const answers = () => agentRecords(peer, agent.sessionId, 'RESULT');
        await submit(`call open_url ${JSON.stringify({ url })}`);
        assert(await pollUntil(() => answers().length > 0, 20000), 'The agent got no answer');
        assert(!answers()[0].result.error, JSON.stringify(answers()[0]));
        await openedTab(page, 'shown').waitFor();
        // Sam is not the owner: it opens behind what he looks at.
        assert.equal(await openedTab(page, 'shown').getAttribute('aria-selected'), 'false');
        await shot(page, 'browser-3-agent-opened');

        phase('browser: what an agent opens reaches nobody who may only view');
        await share('view');
        await take.waitFor({ state: 'detached' });
        const refusal = await callTool(peer, agent, 'open_url', {
          url: `http://localhost:${web.port}/unseen`,
        });
        assert.match(JSON.stringify(refusal), /window_not_ready/);
        assert.equal(await tabNamed(page, 'unseen').count(), 0);
      },
      cloud,
      'Sam',
    );
  } finally {
    web.close();
  }
}

let code = 0;
try {
  await twoEngineDirectory('remote-localhost-browser', inBrowser, {
    createCloud: (dir) => webCloud(dir, { secure: true }),
  });
} catch (error) {
  console.error(error);
  code = 1;
}
await finishScenario(code);
