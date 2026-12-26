import assert from 'node:assert/strict';
import { finishScenario, openNeedsYou, phase, pollUntil } from '../../harness.mjs';
import { showAgents, showMachines } from '../../helpers/dashboard.mjs';
import { withSharedMachine } from '../../helpers/people.mjs';
import { visibleBox } from '../../helpers/visible-box.mjs';
import { checkRemoteAgent, checkStartedTerminal, chooseRemoteAgent } from './remote-start.mjs';

async function guestStart({ page, guest, person, bName, remote, peer, owner, directory }) {
  phase('cancel the warning and verify the Guest still has only View');
  await person.press('Enter');
  const sam = page.getByRole('article', { name: 'Sam' });
  const grant = sam.getByRole('button', { name: `Sam’s access to ${bName}` });
  const access = async () =>
    (await guest.directory()).machines.find((m) => m.id === remote)?.access;
  const warning = page.getByRole('alertdialog', { name: 'Give Sam control?' });
  const ask = async () => {
    await grant.click();
    await page.getByRole('menuitem', { name: 'Start', exact: true }).click();
    const body = await visibleBox(
      page,
      warning.getByText(
        `Sam can do anything you can on ${bName}, and reach your other machines through its agents.`,
      ),
      'Control consequences',
    );
    const confirm = warning.getByRole('button', { name: 'Give control' });
    const button = await visibleBox(page, confirm, 'Consent');
    assert(body.y + body.height <= button.y);
    assert.equal(await access(), 'view');
    return confirm;
  };
  await ask();
  await warning.getByRole('button', { name: 'Back' }).click();
  await warning.waitFor({ state: 'hidden' });
  assert.equal(await access(), 'view');
  assert.equal((await peer.c2.call('events.subscribe')).sessions.length, 0);
  phase('grant Start with explicit consent, then start as Sam');
  await (await ask()).press('Enter');
  await warning.waitFor({ state: 'hidden' });
  assert(await pollUntil(async () => (await access()) === 'control-start', 15000));
  const dialog = await chooseRemoteAgent(guest.page, bName);
  const startButton = dialog.getByRole('button', { name: 'Start', exact: true });
  assert(
    await pollUntil(() => startButton.isEnabled(), 15000),
    'Start works while the Engine is online',
  );

  phase('keep the guest’s New agent dialog open while its machine goes offline');
  await peer.restart(async () => {
    assert(
      await pollUntil(async () => {
        const machine = (await guest.directory()).machines.find(({ id }) => id === remote);
        return machine?.online === false;
      }, 65000),
      'The signed-in guest never saw the stopped Engine go offline',
    );
    await dialog.getByText(`${bName} is offline`, { exact: true }).waitFor();
    assert(await startButton.isDisabled(), 'Start must be disabled while this machine is offline');
  });
  assert(
    await pollUntil(() => startButton.isEnabled(), 20000),
    'Start did not become available when the same machine returned',
  );
  assert.equal((await peer.c2.call('events.subscribe')).sessions.length, 0);

  phase('start from the same dialog after the Engine returns');
  await startButton.click();
  await dialog.waitFor({ state: 'hidden' });
  const entry = await checkRemoteAgent(peer, remote, directory);
  phase('verify who started the session and what Activity recorded');
  const activity = async () => {
    const result = await page.evaluate(
      (network) =>
        window.agentDeck.network.invoke({
          op: 'cloud',
          route: 'GET networks/:id/activity',
          request: { params: { id: network } },
        }),
      owner.network,
    );
    assert(result.ok, 'Owner should be able to read Activity');
    return result.value;
  };
  const result = await pollUntil(
    async () => {
      const entries = await activity();
      return entries.some((e) => e.what === 'session-started') && entries;
    },
    20000,
    500,
  );
  assert(result, 'The Cloud never recorded the guest start');
  const starts = result.filter((e) => e.what === 'session-started');
  assert.equal(starts.length, 1);
  const [start] = starts;
  assert.equal(start.who, guest.person.id);
  assert.deepEqual(start.on, { kind: 'session', machine: remote, session: entry.session });
  assert.deepEqual(Object.keys(start).sort(), ['at', 'id', 'on', 'what', 'who']);
  assert(Number.isFinite(start.at));
  const grants = result.filter(
    (e) => e.what === 'shared' && e.level === 'control-start' && e.person === guest.person.id,
  );
  assert.equal(grants.length, 1);
  assert.equal(grants[0].who, owner.id);
  assert(grants[0].at <= start.at);
  await page
    .getByRole('navigation', { name: 'Dashboard' })
    .getByRole('button', { name: 'Activity', exact: true })
    .click();
  const row = page.locator('.activity li').filter({ hasText: /Sam started / });
  await visibleBox(page, row, 'Guest start in Activity');
  assert.equal(
    await row.locator('time').getAttribute('datetime'),
    new Date(start.at).toISOString(),
  );
  await checkStartedTerminal(guest.page, entry);

  phase('a Member leaves after starting an agent on the owner’s machine');
  const params = { id: owner.network };
  const roles = await guest.call('GET networks/:id/roles', { params });
  const member = roles.find(({ name }) => name === 'Member');
  assert(member);
  const changed = await page.evaluate(
    ({ network, role, person }) =>
      window.agentDeck.network.invoke({
        op: 'cloud',
        route: 'PATCH networks/:id/people/:person',
        request: { params: { id: network, person }, body: { role } },
      }),
    { network: owner.network, role: member.id, person: guest.person.id },
  );
  assert(changed.ok);
  await guest.call('POST networks/:id/machines', {
    params,
    body: { machines: [guest.local] },
  });
  const machine = (await guest.directory()).machines.find(({ id }) => id === guest.local);
  assert(machine?.name);
  const machines = await showMachines(page);
  await machines.content
    .getByRole('article', { name: machine.name, exact: true })
    .filter({ has: page.locator('svg.lucide-lock') })
    .waitFor();
  const { content } = await showAgents(page);
  await content.getByRole('treeitem').filter({ hasText: entry.title }).click();
  await page.locator('.xterm:visible').waitFor();
  await guest.call('POST networks/:id/leave', { params });
  assert(
    await pollUntil(async () => {
      const theirs = await guest.directory();
      return (
        !theirs.networks.some(({ id }) => id === owner.network) &&
        !theirs.sessions.some(({ session }) => session === entry.session) &&
        !(await directory()).machines.some(({ id }) => id === guest.local)
      );
    }, 15000),
  );
  await guest.page.locator('.xterm').waitFor({ state: 'detached' });

  phase('the owner can keep or stop the departed member’s running agent');
  await page.getByRole('button', { name: /Needs you, [1-9]/ }).waitFor();
  await openNeedsYou(page);
  const question = page.locator('.needs-list [role="option"]').filter({
    hasText: 'Sam left the network',
  });
  await question.click();
  const popup = page.locator('.reqtpl-popup');
  const keep = popup.getByText('Keep', { exact: true });
  await popup.getByText('Stop', { exact: true }).waitFor();
  assert.doesNotMatch(
    (await popup.textContent()) ?? '',
    /\bmachine:/,
    'The departure prompt must show a name instead of the requester ID',
  );
  await keep.click();
  const send = popup.locator('.reqtpl-send__btn');
  assert(await pollUntil(async () => (await send.getAttribute('aria-disabled')) !== 'true', 5000));
  await send.click();
  await popup.waitFor({ state: 'hidden' });
  assert(
    (await peer.c2.call('events.subscribe')).sessions.some(
      ({ id, status }) => id === entry.session && status === 'running',
    ),
  );
}
let code = 0;
try {
  await withSharedMachine('remote-start-guest', guestStart);
} catch (error) {
  console.error(error);
  code = 1;
}
await finishScenario(code);
