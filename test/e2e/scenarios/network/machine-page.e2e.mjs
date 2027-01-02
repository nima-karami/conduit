import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  finishScenario,
  logicalLines,
  openAccountSettings,
  phase,
  pollUntil,
  showsText,
} from '../../harness.mjs';
import { machineRow, openMachine, showMachines } from '../../helpers/dashboard.mjs';
import { ECHO_AGENT } from '../../helpers/net-helpers.mjs';
import { pickOption } from '../../helpers/select-helpers.mjs';
import { twoEngines } from '../../helpers/two-engines.mjs';
import { visibleBox } from '../../helpers/visible-box.mjs';

let code = 0;
try {
  await twoEngines('machine-page', async ({ page, peer, remote, directory, bName }) => {
    phase('start an agent on the other machine');
    const title = 'Payment tests';
    const { sessionId } = await peer.c2.call('sessions.create', {
      agentId: ECHO_AGENT,
      home: peer.work,
      name: title,
    });
    assert((await peer.c2.call('sessions.start', { sessionId })).ok);

    // The page's region keeps its section's name; its heading says which machine it is.
    const machinePage = (title) =>
      page
        .getByRole('region', { name: 'Machines', exact: true })
        .filter({ has: page.getByRole('heading', { level: 1, name: title, exact: true }) });

    phase('open the machine by its row, away from its name');
    const { nav, content } = await showMachines(page);
    const row = machineRow(content, bName);
    const box = await visibleBox(page, row, 'machine row');
    await page.mouse.click(box.x + box.width / 2, box.y + box.height - 4);
    const main = machinePage(bName);
    const running = main.getByRole('region', { name: 'Running', exact: true });
    const access = main.getByRole('region', { name: 'Access', exact: true });
    await running.getByText(title, { exact: true }).waitFor();
    await access.getByText('You', { exact: true }).waitFor();
    const left = await visibleBox(page, running, 'Running');
    const right = await visibleBox(page, access, 'Access');
    assert(left.x + left.width <= right.x, 'Access belongs beside Running, not below it');

    phase('rename it from its menu, on the machine itself');
    const more = main.getByRole('button', { name: 'More', exact: true });
    await more.click();
    const menu = page.getByRole('menu');
    const under = await visibleBox(page, more, 'More');
    assert((await visibleBox(page, menu, 'machine menu')).y >= under.y + under.height - 1);
    await page.getByRole('menuitem', { name: 'Rename', exact: true }).click();
    const field = page.getByRole('textbox', { name: 'Name', exact: true });
    assert.equal(await field.inputValue(), bName);
    await field.press('ControlOrMeta+a');
    await page.keyboard.type('Build box');
    await page.keyboard.press('Enter');
    await page.getByRole('dialog').waitFor({ state: 'detached' });
    assert(
      await pollUntil(
        async () => (await directory()).machines.find((m) => m.id === remote)?.name === 'Build box',
        30000,
      ),
      'The Cloud never heard the new name',
    );
    let renamed = machinePage('Build box');
    await renamed.waitFor();

    phase('its settings come from the machine; turning remote access off asks first');
    await renamed.getByRole('button', { name: 'Settings', exact: true }).click();
    const settings = page.getByRole('dialog', { name: 'Build box settings' });
    const remoteAccess = settings.getByRole('switch', { name: 'Remote access' });
    await visibleBox(page, remoteAccess, 'Remote access');
    assert.equal(await remoteAccess.getAttribute('aria-checked'), 'true');
    await remoteAccess.click();
    const warning = page.getByRole('alertdialog');
    await visibleBox(page, warning, 'remote access warning');
    await page.keyboard.press('Escape');
    await warning.waitFor({ state: 'detached' });
    assert.equal(await remoteAccess.getAttribute('aria-checked'), 'true');
    await page.keyboard.press('Escape');
    await settings.waitFor({ state: 'detached' });

    phase('change its name in Settings, then lose and regain the connection');
    await openAccountSettings(page);
    const prefs = page.getByRole('region', { name: 'Settings', exact: true });
    await pickOption(page, prefs, 'Settings machine', 'Build box');
    const machineName = prefs.getByRole('textbox', { name: 'Name', exact: true });
    await machineName.and(prefs.locator('input:read-write:enabled')).waitFor();
    await machineName.fill('Build bench');
    await machineName.press('Escape');
    assert.equal(await machineName.inputValue(), 'Build box');
    await machineName.fill('Build bench');
    await machineName.press('Enter');
    await prefs.getByRole('heading', { name: 'Build bench', exact: true }).waitFor();
    const accessSwitch = prefs.getByRole('switch', { name: 'Remote access' });
    await accessSwitch.click();
    const question = page.getByRole('alertdialog', { name: 'Turn off remote access?' });
    await question.waitFor();
    await page.keyboard.press('Escape');
    await question.waitFor({ state: 'detached' });
    assert.equal(await accessSwitch.getAttribute('aria-checked'), 'true');
    await peer.restart(async () => {
      assert(
        await pollUntil(
          async () => (await directory()).machines.some((m) => m.id === remote && !m.online),
          60_000,
        ),
        'The Cloud never marked the stopped machine offline',
      );
      await prefs.locator('.machine-settings__body[inert]').waitFor();
      assert.equal(await machineName.inputValue(), 'Build bench');
    });
    await prefs.locator('.machine-settings__body:not([inert])').waitFor();
    await machineName.and(prefs.locator('input:read-write:enabled')).waitFor();
    assert.equal(await machineName.inputValue(), 'Build bench');
    await prefs.getByRole('button', { name: 'Back to Conduit', exact: true }).click();
    await prefs.waitFor({ state: 'hidden' });
    renamed = machinePage('Build bench');
    await renamed.waitFor();

    phase('set up an agent program: its terminal opens here, though the directory never lists it');
    const program = renamed
      .getByRole('listitem')
      .filter({ has: page.getByRole('button', { name: /^(Install|Sign in)$/ }) })
      .first();
    const [name] = (await program.innerText()).trim().toLowerCase().split(/\s/);
    await page.evaluate(() => {
      window.__terms = {};
    });
    await program.getByRole('button').click();
    const typed = async () => {
      for (const id of await page.evaluate(() => Object.keys(window.__terms))) {
        if (await showsText(page, id, name)) return id;
      }
      return null;
    };
    const session = await pollUntil(typed, 30000);
    // The other machine's ring holds what its terminal printed. It tells a line that never arrived
    // here from one the shell never printed.
    if (!session)
      for (const id of await page.evaluate(() => Object.keys(window.__terms))) {
        const ring = join(peer.userData, `scrollback-${id.slice(id.lastIndexOf(':') + 1)}.json`);
        console.error(`its ring: ${existsSync(ring) ? readFileSync(ring, 'utf8') : 'none'}`);
        console.error(`shown here: ${JSON.stringify(await logicalLines(page, id))}`);
      }
    assert(session, `The command for ${name} was never typed`);
    assert(session.includes(remote), `${session} isn't on the other machine`);
    const terminal = page.locator(`.termhost[data-sessionid="${session}"] .xterm`);
    await visibleBox(page, terminal, 'setup terminal');
    // It takes this window's colours and cell size, which its programs ask for.
    const peerLog = readFileSync(join(peer.userData, 'server.log'), 'utf8');
    // A record that is there, written the same way, so that the absence below means something.
    assert(peerLog.includes(`"sessionId":"${sessionId}"`), 'no record of the agent in its log');
    assert(!peerLog.includes('"type":"term:facts"'));
    assert(!(await directory()).sessions.some((entry) => session.endsWith(entry.session)));
    assert.deepEqual(await page.getByRole('dialog').allInnerTexts(), []);
    await showMachines(page);
    await machinePage('Machines').waitFor();
    await openMachine(page, 'Build bench');
    await renamed.waitFor();

    phase('remove it: it asks, then the machine is gone here and in the Cloud');
    await renamed.getByRole('button', { name: 'More', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Remove', exact: true }).click();
    const sure = page.getByRole('alertdialog');
    await visibleBox(page, sure, 'remove confirmation');
    assert.equal(await page.evaluate(() => document.activeElement?.textContent), 'Cancel');
    await sure.getByRole('button', { name: 'Remove', exact: true }).click();
    const list = machinePage('Machines');
    await list.waitFor();
    await machineRow(list, 'Build bench').waitFor({ state: 'detached' });
    assert(!(await directory()).machines.some((m) => m.id === remote));
    assert.equal(await nav.getByRole('button', { name: /^Machines\b.*1/ }).count(), 1);
  });
} catch (error) {
  console.error(error);
  code = 1;
}
await finishScenario(code);
