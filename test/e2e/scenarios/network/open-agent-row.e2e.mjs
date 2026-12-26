import assert from 'node:assert/strict';
import { finishScenario, logicalLines, phase, pollUntil } from '../../harness.mjs';
import { publishedAgent, twoEngineDirectory } from '../../helpers/two-engines.mjs';
import { webAccount, webCloud } from '../../helpers/web-account.mjs';

const AGENT = 'Release notes';

/** Every notice this page shows, so that a false one can't pass by unseen. */
const listen = (page) =>
  page.addInitScript(() => {
    window.__said = [];
    new MutationObserver(() => {
      for (const toast of document.querySelectorAll('.toast'))
        if (window.__said.at(-1) !== toast.textContent) window.__said.push(toast.textContent);
    }).observe(document, { subtree: true, childList: true, characterData: true });
  });

async function shows(page, id) {
  const opened = await pollUntil(
    async () =>
      (await logicalLines(page, id))?.some((line) => line.includes('E2E-READY')) &&
      page.evaluate((key) => window.__terms[key].element.checkVisibility(), id),
    20000,
  );
  const said = await page.evaluate(() => window.__said);
  assert(opened, `The agent did not open; the page said ${JSON.stringify(said)}`);
  // Loading may be said, by the agent's name. A refusal may not.
  assert.deepEqual(
    said.filter((text) => !text.includes(AGENT)),
    [],
  );
}
const rowOf = (page) =>
  page
    .getByRole('region', { name: 'Agents', exact: true })
    .getByRole('treeitem')
    .filter({ hasText: AGENT });
const byClick = (page) => rowOf(page).click();
async function byMenu(page) {
  await rowOf(page).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Open', exact: true }).click();
}

async function openRows({ cloud, peer, remote, owner, directory }) {
  const sessionId = await publishedAgent({ peer, directory }, { name: AGENT });
  const id = `machine:${remote}:${sessionId}`;
  const as = (person) => async (method, path, body) => {
    const reply = await fetch(`${cloud.origin}/v2/${path}`, {
      method,
      headers: {
        cookie: cloud.signIn(person.id),
        origin: cloud.origin,
        'content-type': 'application/json',
      },
      body: body && JSON.stringify(body),
      signal: AbortSignal.timeout(10000),
    });
    const answer = await reply.json();
    assert(answer.ok, `${method} ${path}: ${answer.error}`);
    return answer.value;
  };
  const network = `networks/${owner.network}`;
  const guest = (await as(owner)('GET', `${network}/roles`)).find((role) => role.name === 'Guest');
  // As on a busy machine: the person has heard of the access before the machine has.
  cloud.delayHeartbeats(2000);
  for (const [name, open, reload] of [
    ['Sam', byClick, false],
    ['Ana', byMenu, false],
    ['Kim', byClick, true],
    ['Lee', byMenu, true],
  ]) {
    phase(`${name} is given View and opens the agent at once${reload ? ', after a reload' : ''}`);
    const person = await cloud.person(name);
    const { url } = await as(owner)('POST', `${network}/invites`, {
      role: guest.id,
      email: null,
      shares: [{ on: { kind: 'machine', id: remote }, level: 'view', agentsToo: false }],
    });
    const token = new URL(url).pathname.split('/').at(-1);
    await webAccount(
      `open-agent-row-${name.toLowerCase()}`,
      async ({ page, login }) => {
        await listen(page);
        await login();
        await as(person)('POST', `invites/${token}/answer`, { accept: true });
        if (reload) await page.reload();
        await open(page);
        await shows(page, id);
        const seen = (await as(person)('GET', 'directory')).machines.find((m) => m.id === remote);
        assert.equal(seen?.access, 'view');
      },
      cloud,
      name,
    );
  }
  cloud.delayHeartbeats(0);
  phase('the owner clicks the row right after loading the page');
  await webAccount(
    'open-agent-row-owner',
    async ({ page, login }) => {
      await listen(page);
      await login();
      await page.reload();
      await byClick(page);
      await shows(page, id);
    },
    cloud,
  );
}
let code = 0;
try {
  await twoEngineDirectory('open-agent-row', openRows, { createCloud: webCloud });
} catch (error) {
  console.error(error);
  code = 1;
}
await finishScenario(code);
