import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { finishScenario, phase, pollUntil } from '../../harness.mjs';
import { showAgents } from '../../helpers/dashboard.mjs';
import { ECHO_AGENT } from '../../helpers/net-helpers.mjs';
import { twoEngines } from '../../helpers/two-engines.mjs';
import { visibleBox } from '../../helpers/visible-box.mjs';

const WAIT = 40000;
const SPACE = 'Checkout review';
const SENTENCE = `Everyone in ${SPACE} can view this`;

/** The one sentence, and the people behind it by mouse and by keyboard. */
async function checkViewers(page, inside) {
  const line = inside.getByRole('button', { name: SENTENCE, exact: true });
  await visibleBox(page, line, 'Who will see it');
  const people = inside.getByRole('tooltip');
  assert(!(await people.isVisible()), 'The people stay behind the sentence');
  await line.hover();
  const names = await visibleBox(page, people.getByText('Sam', { exact: true }), 'Who, on hover');
  assert(names.width > 0);
  await page.mouse.move(1, 1);
  await people.waitFor({ state: 'hidden' });
  await page.keyboard.press('Tab');
  for (let i = 0; i < 12 && !(await line.evaluate((e) => e === document.activeElement)); i++)
    await page.keyboard.press('Tab');
  await visibleBox(page, people.getByText('Sam', { exact: true }), 'Who, on focus');
}

async function consent({ page, openGuest, peer, local, remote, cloud, owner, directory }) {
  phase('sign in Sam, who shares a space with the owner');
  const guest = await openGuest();
  cloud.addMember(owner.network, guest.person.id);
  const space = randomUUID();
  cloud.setSpaces([
    {
      id: space,
      name: SPACE,
      network: owner.network,
      owner: owner.id,
      people: [guest.person.id],
      sessions: [],
    },
  ]);
  const seen = async () => (await guest.directory()).sessions.map((s) => s.session).sort();
  const sees = async (label, ...sessions) =>
    assert(
      await pollUntil(async () => `${await seen()}` === `${[...sessions].sort()}`, WAIT, 200),
      `${label}: Sam sees ${await seen()}, expected ${sessions}`,
    );

  phase('move an agent of the second computer on the Dashboard: its engine asks');
  const { sessionId: far } = await peer.c2.call('sessions.create', {
    agentId: ECHO_AGENT,
    home: peer.work,
    name: 'Payment tests',
  });
  assert((await peer.c2.call('sessions.start', { sessionId: far })).ok);
  const listed = (session) =>
    pollUntil(async () => (await directory()).sessions.some((s) => s.session === session), WAIT);
  assert(await listed(far));
  const { content } = await showAgents(page);
  const question = page.getByRole('alertdialog');
  const move = async (name) => {
    const row = content.locator('.agent-row').filter({ hasText: name }).first();
    await row.click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Move to' }).hover();
    await page.getByRole('menuitem', { name: SPACE, exact: true }).click();
    await question.waitFor({ state: 'visible' });
  };
  await move('Payment tests');
  await checkViewers(page, question);
  await page.keyboard.press('Escape');
  await question.waitFor({ state: 'hidden' });
  const farSession = async () =>
    (await peer.c2.call('events.subscribe')).sessions.find(({ id }) => id === far);
  assert(!(await farSession()).projectId, 'Cancel must move nothing');
  assert.deepEqual(await seen(), []);
  await move('Payment tests');
  await question.getByRole('button', { name: 'Move', exact: true }).click();
  await question.waitFor({ state: 'hidden' });
  await sees('after the move', far);
  assert((await farSession()).projectId, 'The second engine has it in its own copy of the space');

  phase('a new agent in the space says it at the space field and asks no second time');
  await page
    .getByRole('radiogroup', { name: 'View', exact: true })
    .getByRole('radio', { name: 'Editor', exact: true })
    .click();
  const mine = async () =>
    (await directory()).sessions.filter((s) => s.machine === local).map((s) => s.session);
  const start = async (inSpace) => {
    const before = await mine();
    await page.getByRole('button', { name: 'New agent', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'New agent', exact: true });
    await dialog.getByRole('button', { name: /^Space: / }).click();
    await page
      .getByRole('menuitemradio', { name: inSpace ? SPACE : 'No space', exact: true })
      .click();
    if (inSpace) await checkViewers(page, dialog);
    else assert.equal(await dialog.getByText(SENTENCE).count(), 0);
    if (!(await dialog.locator('.ns-folder--home').isVisible())) {
      await dialog.getByRole('button', { name: 'Browse', exact: true }).click();
      await page
        .getByRole('dialog', { name: 'Choose a folder' })
        .getByRole('button', { name: 'Choose', exact: true })
        .click();
    }
    await dialog.getByRole('button', { name: 'Start', exact: true }).click();
    await dialog.waitFor({ state: 'hidden' });
    assert.equal(await question.count(), 0, 'The line at the field is the question');
    return pollUntil(async () => (await mine()).find((id) => !before.includes(id)), WAIT);
  };
  const near = await start(true);
  assert(near, 'The agent did not start');
  await sees('after a start in the space', far, near);

  phase('move two agents while the Cloud is away: work goes on and nobody else sees them');
  const held = [await start(false), await start(false)];
  assert(held.every(Boolean));
  for (const route of ['GET directory', 'POST heartbeat']) cloud.fail(route, 'cloud_unreachable');
  cloud.goOffline(local);
  const row = (id) => page.locator(`[role="treeitem"][data-sessionid="${id}"]`);
  const sign = (id) => row(id).getByRole('button', { name: 'Not shared yet', exact: true });
  await page.locator('[data-space-id="all"]').click();
  for (const id of held) {
    await row(id).click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Move to space…', exact: true }).click();
    await page.getByRole('option', { name: SPACE, exact: true }).click();
    await visibleBox(page, sign(id), 'Not shared yet');
    assert.equal(await sign(id).innerText(), '', 'The sign is an icon');
    assert.equal(await question.count(), 0, 'Nothing is asked while the Cloud is away');
  }

  phase('the Cloud is back: one question for both');
  for (const route of ['GET directory', 'POST heartbeat']) cloud.fail(route, null);
  cloud.goOnline(local);
  await question.waitFor({ state: 'visible', timeout: WAIT });
  await question.getByText(`Share 2 agents in “${SPACE}”?`, { exact: true }).waitFor();
  await checkViewers(page, question);
  await page.keyboard.press('Escape');
  await question.waitFor({ state: 'hidden' });
  assert.deepEqual(await seen(), [far, near].sort(), 'Nobody agreed, so nothing is shared');
  phase('the sign asks again, and Share shares both');
  await sign(held[0]).click();
  await question.getByRole('button', { name: 'Share', exact: true }).click();
  await question.waitFor({ state: 'hidden' });
  await sees('after sharing', far, near, ...held);
  for (const id of held) await sign(id).waitFor({ state: 'detached' });
  assert.equal(remote, (await directory()).sessions.find((s) => s.session === far)?.machine);
}

let code = 0;
try {
  await twoEngines('shared-space-consent', consent);
} catch (error) {
  console.error(error);
  code = 1;
}
await finishScenario(code);
