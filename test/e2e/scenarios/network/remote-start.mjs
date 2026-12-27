import assert from 'node:assert/strict';
import { logicalLines, phase, pollUntil } from '../../harness.mjs';
import { machineOption } from '../../helpers/machine-option.mjs';
import { observeTerminals } from '../../helpers/people.mjs';
import { visibleBox } from '../../helpers/visible-box.mjs';

export async function chooseRemoteAgent(page, bName) {
  await observeTerminals(page);
  phase('choose a folder on the other computer');
  await page
    .getByRole('radiogroup', { name: 'View', exact: true })
    .getByRole('radio', { name: 'Editor', exact: true })
    .click();
  await page.getByRole('button', { name: 'New agent', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'New agent' });
  await dialog.getByRole('button', { name: 'Machine', exact: true }).click();
  await machineOption(page, bName).press('Enter');
  await dialog.getByRole('button', { name: 'Agent', exact: true }).click();
  await page.getByRole('menuitem', { name: /^(Echo|e2e-echo)$/ }).click();
  await dialog.getByRole('button', { name: 'Browse', exact: true }).click();
  const browser = page.getByRole('dialog', { name: 'Choose a folder' });
  await browser.getByRole('button', { name: 'Choose', exact: true }).click();

  return dialog;
}

export async function checkRemoteAgent(peer, remote, directory) {
  const sessions = (await peer.c2.call('events.subscribe')).sessions;
  assert.equal(sessions.length, 1, 'One Start must create exactly one agent');
  const [agent] = sessions;
  assert.equal(agent.status, 'running');
  assert.equal(agent.runtime.spawn, 'live');
  const entry = await pollUntil(async () => {
    const rows = (await directory()).sessions.filter((s) => s.machine === remote);
    assert(rows.length <= 1, 'Duplicate directory entry');
    return rows.find(
      (s) => s.session === agent.id && ['idle', 'working', 'needs_you'].includes(s.state),
    );
  }, 20000);
  assert(entry, 'The directory should show the same live session');
  return entry;
}

export async function checkStartedTerminal(page, entry) {
  phase('verify that the new terminal opened in Editor');
  const id = `machine:${entry.machine}:${entry.session}`;
  await visibleBox(
    page,
    page.locator('.terminal-grid-scroll:visible').filter({ has: page.locator('.xterm') }),
    'Started agent',
  );
  assert(
    await pollUntil(
      async () => (await logicalLines(page, id))?.some((line) => line.includes('E2E-READY')),
      20000,
    ),
    'Missing output from the requested agent',
  );
  assert(
    await page.evaluate((key) => window.__terms[key].element.checkVisibility(), id),
    'The new agent should be selected',
  );
}
