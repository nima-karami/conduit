/**
 * A guest's Desktop opens pages an agent serves on `localhost` of another computer. The viewer's
 * page has the same port on `[::1]`, which a browser tries for `localhost` and the Engine never
 * dials, so any connection there came straight from the viewer. Screenshots: CONDUIT_E2E_SHOTS=<dir>.
 */
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { evaluateMain, finishScenario, phase, pollUntil, runCommand } from '../../harness.mjs';
import { showAgents } from '../../helpers/dashboard.mjs';
import { echo, listen } from '../../helpers/localhost-pages.mjs';
import { clickGuest, htmlPage } from '../../helpers/middle-click-fixture.mjs';
import { ECHO_AGENT } from '../../helpers/net-helpers.mjs';
import { observeTerminals, withSharedMachine } from '../../helpers/people.mjs';
import { visibleBox } from '../../helpers/visible-box.mjs';
import { patchMain } from '../../main-process-patch.mjs';

const title = 'Remote localhost';
const SHOTS = process.env.CONDUIT_E2E_SHOTS;

async function shot(page, name) {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: join(SHOTS, `${name}.png`) });
}

const block = 'position:absolute;left:0;width:200px;height:60px;';
const home = htmlPage(
  'Agent page',
  `<h1 style="position:absolute;top:160px">Agent page</h1>
   <a id="link" href="/linked" target="_blank" style="${block}top:0;display:block">link</a>
   <button style="${block}top:80px" onclick="window.open('http://127.0.0.1:' + location.port + '/popped')">pop</button>
   <script>
     const socket = new WebSocket('ws://localhost:' + location.port + '/echo');
     socket.onopen = () => socket.send('over the channel');
     socket.onmessage = (e) => { document.body.dataset.echo = e.data; };
   </script>`,
);

async function servers() {
  const headers = [];
  const sockets = new Set();
  const agent = createServer((req, res) => {
    headers.push(req.headers);
    const name = req.url.slice(1);
    res.setHeader('content-type', 'text/html');
    res.end(name ? htmlPage(name, `<h1>${name}</h1>`) : home);
  });
  agent.on('upgrade', (req, socket) => echo(req, socket, sockets));
  const port = await listen(agent, 0, '127.0.0.1');
  const viewer = createServer((_req, res) => res.end(htmlPage('Viewer', '<h1>Viewer</h1>')));
  const seen = { connections: 0 };
  viewer.on('connection', () => {
    seen.connections += 1;
  });
  await listen(viewer, port, '::1');
  return {
    port,
    headers,
    sockets,
    seen,
    close() {
      for (const socket of sockets) socket.destroy();
      for (const server of [agent, viewer]) {
        server.closeAllConnections();
        server.close();
      }
    },
  };
}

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

const webviews = (app) =>
  evaluateMain(app, ({ webContents }) =>
    webContents
      .getAllWebContents()
      .filter((w) => w.getType() === 'webview')
      .map((w) => w.getURL()),
  );

async function drive({ peer, remote, owner, page: ownerPage, guest }) {
  const web = await servers();
  const { app, page } = guest;
  const url = (path = '') => `http://localhost:${web.port}/${path}`;
  const bar = page.locator('.webview__address:visible');
  const text = (words) =>
    page.locator('.webview__error-title:visible').getByText(words, { exact: true });
  const shows = (path, words) =>
    pollUntil(
      async () =>
        (await inGuest(app, url(path), "document.querySelector('h1')?.textContent")) === words,
      30000,
    );
  const share = async (level) => {
    const answer = await ownerPage.evaluate(
      (body) =>
        window.agentDeck.network.invoke({ op: 'cloud', route: 'PUT grants', request: { body } }),
      {
        network: owner.network,
        to: guest.person.id,
        level,
        agentsToo: false,
        on: { kind: 'machine', id: remote },
      },
    );
    assert.equal(answer.ok, true, `share ${level}`);
  };
  const press = (name) => page.getByRole('button', { name, exact: true });

  try {
    // A link that got through to the operating system would open the viewer's own browser.
    await patchMain(app, ({ shell }) => {
      globalThis.__external = [];
      shell.openExternal = async (target) => {
        globalThis.__external.push(target);
      };
    });
    const { sessionId } = await peer.c2.call('sessions.create', {
      agentId: ECHO_AGENT,
      home: peer.work,
      name: title,
    });
    assert((await peer.c2.call('sessions.start', { sessionId })).ok);
    await observeTerminals(page);
    await showAgents(page);
    const row = page
      .getByRole('region', { name: 'Agents', exact: true })
      .getByRole('treeitem')
      .filter({ hasText: title });
    await row.click({ timeout: 30000 });
    await page.locator('.xterm:visible').waitFor();

    phase('with View the page is not opened and the reason is shown');
    await runCommand(page, 'Open web page…');
    await page.getByRole('dialog').locator('.modal__input').fill(url());
    await page.keyboard.press('Enter');
    await text('You need Control to open this page').waitFor();
    assert.deepEqual(await webviews(app), []);
    assert.equal(web.headers.length, 0);
    await shot(page, '1-view-only');

    phase('with Control the agent’s page loads at its real address, with a working WebSocket');
    await share('control');
    const retry = press('Try again');
    assert(
      await pollUntil(async () => {
        if (await retry.isVisible()) await retry.click();
        return (await webviews(app)).includes(url());
      }, 30000),
      'The page did not open with Control',
    );
    assert(await shows('', 'Agent page'), 'The agent’s page did not load');
    assert(
      await pollUntil(
        async () =>
          (await inGuest(app, url(), 'document.body.dataset.echo')) === 'over the channel',
        15000,
      ),
      'The WebSocket did not echo',
    );
    assert.equal(await bar.inputValue(), `localhost:${web.port}/`);
    await visibleBox(page, page.locator('.webview__machine:visible'), 'Machine name');
    assert.equal(await press('Open in system browser').count(), 0);
    await shot(page, '2-agent-page');

    phase('a link and a pop-up to loopback open in a tab of the same agent');
    const tab = (name) => page.getByRole('tab', { name });
    await clickGuest(app, url(), 'left', 20, 20);
    assert(await shows('linked', 'linked'), 'The link did not open a tab');
    await tab('Agent page').click();
    await clickGuest(app, url(), 'left', 20, 100);
    assert(await shows('popped', 'popped'), 'The pop-up did not open a tab');
    assert.equal(await bar.inputValue(), `localhost:${web.port}/popped`);
    await visibleBox(page, page.locator('.webview__machine:visible'), 'Machine name on a new tab');

    phase('a terminal link opens a tab of the same agent');
    await page.locator('button.tab[data-tabid="__terminal__"]').click();
    const terminal = page.locator('.xterm:visible');
    const take = press('Take control');
    if (await take.isVisible()) await take.click();
    await terminal.click();
    // In one piece: the echo agent answers each chunk on its own line.
    await page.keyboard.insertText(url('term'));
    await page.keyboard.press('Enter');
    const cell = await pollUntil(
      () =>
        page.evaluate((wanted) => {
          for (const term of Object.values(window.__terms ?? {})) {
            const buffer = term.buffer.active;
            for (let y = 0; y < term.rows; y++) {
              const line = buffer.getLine(buffer.viewportY + y)?.translateToString() ?? '';
              const x = line.indexOf(wanted);
              if (line.startsWith('ECHO:') && x >= 0)
                return { x: x + 3, y, cols: term.cols, rows: term.rows };
            }
          }
          return null;
        }, url('term')),
      15000,
    );
    assert(cell, 'The terminal did not echo the address');
    const screen = await visibleBox(page, terminal.locator('.xterm-screen'), 'Terminal screen');
    const at = {
      x: screen.x + ((cell.x + 0.5) * screen.width) / cell.cols,
      y: screen.y + ((cell.y + 0.5) * screen.height) / cell.rows,
    };
    await page.mouse.move(at.x, at.y);
    await page.mouse.click(at.x, at.y);
    assert(await shows('term', 'term'), 'The terminal link did not open a tab');

    phase('the address bar keeps loopback on that machine and refuses https');
    await bar.fill(`http://[::1]:${web.port}/typed`);
    await bar.press('Enter');
    assert(await shows('typed', 'typed'), 'A typed loopback address left the machine');
    await bar.fill(`https://localhost:${web.port}/`);
    await bar.press('Enter');
    await text('Pages on another machine open over http').waitFor();
    await shot(page, '3-https');
    await bar.fill(url());
    await bar.press('Enter');
    assert(await shows('', 'Agent page'), 'The page did not return from the https message');

    assert.equal(web.seen.connections, 0, 'The viewer’s own localhost was contacted');
    assert(web.headers.length > 0);
    assert(
      web.headers.every((sent) => !Object.keys(sent).some((name) => name.startsWith('sec-'))),
      'A request reached the agent’s page straight from a browser',
    );
    assert.deepEqual(await evaluateMain(app, () => globalThis.__external), []);

    phase('taking Control away closes the page within 5 s');
    assert(await pollUntil(() => web.sockets.size > 0, 15000), 'No socket is open to close');
    const taken = Date.now();
    await share('view');
    await text('You need Control to open this page').waitFor({ timeout: 5000 });
    assert(
      await pollUntil(
        async () => (await webviews(app)).length === 0 && web.sockets.size === 0,
        5000 - (Date.now() - taken),
      ),
      'The page or its socket outlived Control',
    );
    console.log(`Control was taken and the page closed after ${Date.now() - taken} ms.`);
    await shot(page, '4-control-taken');

    phase('getting Control back offers Try again');
    await share('control');
    assert.deepEqual(await webviews(app), []);
    assert(
      await pollUntil(async () => {
        if (await retry.isVisible()) await retry.click();
        return (await webviews(app)).includes(url());
      }, 30000),
      'Try again did not bring the page back',
    );
    assert(await shows('', 'Agent page'));
    assert.equal(web.seen.connections, 0, 'The viewer’s own localhost was contacted');

    phase('a private address the person types loads directly, with no link to click first');
    const lan = 'http://conduit-e2e.local/';
    await runCommand(page, 'Open web page…');
    await page.getByRole('dialog').locator('.modal__input').fill(lan);
    await page.keyboard.press('Enter');
    await page
      .locator(`webview[src="${lan}"], .webview__error-url:visible`)
      .first()
      .waitFor({ state: 'attached' });
    assert.equal(await page.locator('a.webview__link').count(), 0);

    phase('the tab comes back after a restart, still loaded from the agent’s machine');
    // By address: two tabs have been on the home page and share its title.
    await page.locator(`[role="tab"][data-tabid$=":${url()}"]`).click();
    // The saved tabs reach disk a moment after the last one opens.
    const saved = () => {
      try {
        return readFileSync(join(guest.userData, 'docs.json'), 'utf8').includes(lan);
      } catch {
        return false;
      }
    };
    assert(await pollUntil(saved, 10000), 'The tabs were not saved');
    const again = await guest.restart();
    await showAgents(again.page);
    await again.page
      .getByRole('region', { name: 'Agents', exact: true })
      .getByRole('treeitem')
      .filter({ hasText: title })
      .click({ timeout: 30000 });
    assert(
      await pollUntil(async () => (await webviews(again.app)).includes(url()), 30000),
      'The agent’s page did not come back after a restart',
    );
    assert(
      await pollUntil(
        async () =>
          (await inGuest(again.app, url(), "document.querySelector('h1')?.textContent")) ===
          'Agent page',
        30000,
      ),
      'The restored tab did not load',
    );
    assert.equal(
      await again.page.locator('.webview__address:visible').inputValue(),
      `localhost:${web.port}/`,
    );
    await visibleBox(
      again.page,
      again.page.locator('.webview__machine:visible'),
      'Machine name after a restart',
    );
    assert.equal(web.seen.connections, 0, 'The viewer’s own localhost was contacted');
    await shot(again.page, '5-after-restart');
  } finally {
    web.close();
  }
}

let code = 0;
try {
  await withSharedMachine('desktop-remote-localhost', drive);
} catch (error) {
  console.error(error);
  code = 1;
}
await finishScenario(code);
