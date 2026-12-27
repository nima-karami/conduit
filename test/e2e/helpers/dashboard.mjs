import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { phase, pollUntil } from '../harness.mjs';
import { ECHO_AGENT } from './net-helpers.mjs';
import { visibleBox } from './visible-box.mjs';

async function showSection(page, name) {
  const dashboard = page
    .getByRole('radiogroup', { name: 'View', exact: true })
    .getByRole('radio', { name: 'Dashboard', exact: true });
  await visibleBox(page, dashboard, 'Dashboard switch');
  await dashboard.click();
  const nav = page.getByRole('navigation', { name: 'Dashboard', exact: true });
  const link = nav.getByRole('button', { name: new RegExp(`^${name}\\b`) });
  await visibleBox(page, link, `${name} navigation`);
  await link.click();
  const content = page.getByRole('region', { name, exact: true });
  await content.waitFor({ state: 'visible' });
  const left = await nav.boundingBox(),
    right = await content.boundingBox();
  assert(
    left && right && left.x + left.width <= right.x + 1,
    `${name} must be beside the Dashboard navigation`,
  );
  return { nav, link, content };
}
export async function showAgents(page) {
  const { nav, link, content } = await showSection(page, 'Agents');
  return { nav, agents: link, content };
}
export const showMachines = (page) => showSection(page, 'Machines');
/** By its name, or by `{ id }` where the machines of two people share one name. */
export const machineRow = (scope, machine) =>
  scope.locator(
    typeof machine === 'string'
      ? `.machine-row[data-name=${JSON.stringify(machine)}]`
      : `.machine-row[data-key=${JSON.stringify(machine.id)}]`,
  );
export const openMachine = (scope, machine) =>
  machineRow(scope, machine).locator('.machine-row__title').click();
/** An agent in the Running list of the machine's own page. */
export const runningAgent = (scope, title) =>
  scope.locator(`.machine__main .agent-row:has(.agent-row__title[title=${JSON.stringify(title)}])`);
export async function openAgentOnMachine(scope, machine, title) {
  await openMachine(scope, machine);
  await runningAgent(scope, title).click();
}
export const showLibrary = (page) => showSection(page, 'Library');

export async function seedAgents({ peer, remote, directory, publishHistory }) {
  phase('start the lead on the second Engine and publish worker history');
  const lead = 'Checkout lead',
    worker = 'Payment tests';
  const { sessionId } = await peer.c2.call('sessions.create', {
    agentId: ECHO_AGENT,
    home: peer.work,
    name: lead,
  });
  assert((await peer.c2.call('sessions.start', { sessionId })).ok);
  const reported = await pollUntil(
    async () =>
      (await directory()).sessions.find(
        (s) => s.machine === remote && s.session === sessionId && s.state !== 'ended',
      ),
    30000,
  );
  assert(reported, 'The running lead was missing from the directory');
  const at = Date.now();
  await publishHistory(
    Array.from({ length: 499 }, (_, i) => ({
      id: `history-${i}`,
      name: i === 0 ? worker : `Past run ${i}`,
      space: null,
      harness: 'other',
      state: 'ended',
      controller: null,
      lastActivity: at - i,
      openedBy: i === 0 ? { machine: remote, session: sessionId } : null,
    })),
  );
  return { lead, worker, sessionId };
}
export function shareSpace({ cloud, owner }) {
  const member = cloud.person('Sam');
  cloud.addMember(owner.network, member.id);
  const name = 'Checkout review';
  const id = randomUUID();
  cloud.setSpaces([
    {
      id,
      name,
      network: owner.network,
      owner: owner.id,
      people: [owner.id, member.id],
      sessions: [],
    },
  ]);
  return { id, name };
}
