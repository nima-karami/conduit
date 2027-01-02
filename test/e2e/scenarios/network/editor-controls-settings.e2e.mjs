// C15: the Editor's way into Settings, every switch and choice on its pages for this computer and
// another one, the launcher files over real IPC, Messages, Needs you and the New agent dialog.
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  finishScenario,
  fixtureMkdtemp,
  openAccountSettings,
  openNeedsYou,
  phase,
  pollUntil,
  showRightView,
} from '../../harness.mjs';
import {
  callTool,
  fakeAgentProfile,
  openFake,
  tapMcp,
} from '../../helpers/conduit-mcp-helpers.mjs';
import { button, eventually, item, visibleControl } from '../../helpers/editor-controls.mjs';
import { machineOption } from '../../helpers/machine-option.mjs';
import { openMessageFilter } from '../../helpers/messages-controls.mjs';
import { twoEngines } from '../../helpers/two-engines.mjs';

const findings = [];
async function finding(page, what, check) {
  try {
    await check();
  } catch (error) {
    await page.screenshot({ path: `.autoloop/runs/c15-settings-${findings.length}.png` });
    console.log(`[phase] FAILED ${what}`);
    // A dialog left open would cover the next control.
    if (await page.getByRole('dialog').count()) await page.keyboard.press('Escape');
    findings.push(`${what}: ${error.message}`);
  }
}
const pressEscape = (page) => page.keyboard.press('Escape');

async function openSection(page, panel, label) {
  const section = panel.locator('.settings__navitem').filter({ hasText: label });
  await visibleControl(page, section, `Settings ${label}`);
  await section.click();
  await panel.locator('.settings__navitem--active').filter({ hasText: label }).waitFor();
  if (label === 'Machine')
    await panel
      .getByRole('switch', { name: 'Remote access', exact: true })
      .and(panel.locator('button:enabled'))
      .waitFor();
}

/** Every switch and radio on the page changes when clicked, and is put back. */
async function flipAll(page, panel, where) {
  const switches = panel.getByRole('switch');
  const groups = panel.getByRole('radiogroup');
  let driven = 0;
  for (let i = 0; i < (await switches.count()); i += 1) {
    const control = switches.nth(i);
    if (!(await control.isEnabled())) continue;
    const name = await control.getAttribute('aria-label');
    const was = await control.getAttribute('aria-checked');
    const remoteAccess = control.and(
      panel.getByRole('switch', { name: 'Remote access', exact: true }),
    );
    if (await remoteAccess.count()) {
      assert.equal(was, 'true', `${where}: the fixture allows remote access`);
      await remoteAccess.click();
      const confirm = page.getByRole('alertdialog', {
        name: 'Turn off remote access?',
        exact: true,
      });
      await confirm.getByRole('button', { name: 'Cancel', exact: true }).click();
      await confirm.waitFor({ state: 'detached' });
      assert.equal(await remoteAccess.getAttribute('aria-checked'), 'true');
      driven += 1;
      continue;
    }
    for (const want of [was === 'true' ? 'false' : 'true', was]) {
      await control.click();
      await eventually(
        async () => (await control.getAttribute('aria-checked')) === want,
        `${where}: “${name}” did not turn ${want}`,
        8000,
      );
    }
    driven += 1;
  }
  for (let i = 0; i < (await groups.count()); i += 1) {
    const group = groups.nth(i);
    const name = await group.getAttribute('aria-label');
    const first = await group
      .locator('[role="radio"][aria-checked="true"]')
      .getAttribute('data-seg');
    const ids = await group
      .locator('[role="radio"]:not([disabled])')
      .evaluateAll((all) => all.map((el) => el.dataset.seg));
    for (const id of [...ids.filter((x) => x !== first), ...(first ? [first] : [])]) {
      const radio = group.locator(`[data-seg="${id}"]`);
      await radio.click();
      await eventually(
        async () => (await radio.getAttribute('aria-checked')) === 'true',
        `${where}: “${name}” did not take ${id}`,
        8000,
      );
    }
    driven += 1;
  }
  console.log(`[phase] ${where}: ${driven} switches and choices flipped`);
}

async function settingsPages(page, bName) {
  phase('Settings sections, machine picker, switches and choices');
  await openAccountSettings(page);
  const panel = page.getByRole('region', { name: 'Settings', exact: true });
  for (const title of [
    'Account',
    'Network',
    'General',
    'Appearance',
    'Shortcuts',
    'About',
    'Machine',
    'Agents',
    'Permissions',
  ]) {
    await finding(page, `This computer, Settings ${title}`, async () => {
      await openSection(page, panel, title);
      if (['General', 'Appearance', 'Machine'].includes(title))
        await flipAll(page, panel, `This computer ${title}`);
    });
  }
  await finding(page, 'A live result in Settings search', async () => {
    const search = panel.getByRole('combobox', { name: 'Search settings' });
    await search.fill('auto save');
    const result = panel.getByRole('grid', { name: 'Search results' });
    const choice = result.getByRole('button', { name: 'Auto save', exact: true });
    await visibleControl(page, choice, 'Auto save in search');
    await search.press('Enter');
    await panel.getByRole('heading', { name: 'General', exact: true }).waitFor();
    await eventually(
      async () =>
        panel
          .getByRole('button', { name: 'Auto save', exact: true })
          .evaluate((element) => document.activeElement === element),
      'Auto save takes focus',
    );
  });
  await finding(page, 'Permissions tabs', async () => {
    await openSection(page, panel, 'Permissions');
    for (const label of ['Agents', 'Grants', 'Activity', 'Roles']) {
      const tab = panel.getByRole('tab', { name: new RegExp(`^${label}`) });
      await tab.click();
      await eventually(
        async () => (await tab.getAttribute('aria-selected')) === 'true',
        `Permissions ${label}`,
      );
    }
  });
  const machine = panel.getByRole('button', { name: 'Settings machine', exact: true });
  await visibleControl(page, machine, 'Settings machine picker');
  await machine.click();
  await machineOption(page, bName).click();
  for (const title of ['Machine', 'Agents', 'Permissions']) {
    await finding(page, `The other computer, Settings ${title}`, async () => {
      await openSection(page, panel, title);
      if (title === 'Machine') await flipAll(page, panel, 'The other computer Machine');
    });
  }
  await machine.click();
  await machineOption(page, 'This computer').click();

  await finding(page, 'Shortcuts record, use and reset', async () => {
    await openSection(page, panel, 'Shortcuts');
    const record = button(panel, 'Record shortcut for Toggle sidebar');
    await record.scrollIntoViewIfNeeded();
    await record.click();
    await page.keyboard.press('Alt+F8');
    const row = panel.locator('.shortcuts__row').filter({
      has: page.getByRole('button', { name: 'Record shortcut for Toggle sidebar', exact: true }),
    });
    await row.locator('kbd').filter({ hasText: 'F8' }).waitFor();
    await button(page.locator('.settings-page'), 'Back to Conduit').click();
    await panel.waitFor({ state: 'hidden' });
    await page.locator('.sidebar:visible').waitFor();
    await page.keyboard.press('Alt+F8');
    await page.locator('.sidebar:visible').waitFor({ state: 'detached' });
    await page.keyboard.press('Alt+F8');
    await page.locator('.sidebar:visible').waitFor();
    await openAccountSettings(page);
    await openSection(page, panel, 'Shortcuts');
    await panel.getByRole('button', { name: /^Reset Toggle sidebar to / }).click();
    await eventually(
      async () => (await row.locator('kbd').filter({ hasText: 'F8' }).count()) === 0,
      'Reset left the recorded shortcut',
    );
  });
}

// T1.2: this computer's own launcher file, edited through Desktop's real IPC.
async function launcherFile(page, userData) {
  phase('agents.json: edit, save, read back, and a stale save');
  const panel = page.getByRole('region', { name: 'Settings', exact: true });
  await openSection(page, panel, 'Agents');
  const path = join(userData, 'agents.json');
  const onDisk = () => JSON.parse(readFileSync(path, 'utf8'));
  const labelled = (list, label) =>
    JSON.stringify(
      list.map((agent, i) => (i === 0 ? { ...agent, label } : agent)),
      null,
      2,
    );
  await panel.getByRole('button', { name: 'agents.json', exact: true }).click();
  const editor = panel.locator('.config-file-editor[data-setting="agents.json"]');
  const text = editor.locator('#config-file-agents');
  const save = editor.locator('.config-file-editor__actions').getByRole('button', { name: /^Sav/ });
  const conflict = editor.locator('.settings-conflict');
  await eventually(
    async () => (await text.inputValue()).includes('"id"'),
    'agents.json not loaded',
  );
  const original = onDisk();

  await text.fill(labelled(original, 'Edited here'));
  await save.click();
  await eventually(
    () => onDisk()[0].label === 'Edited here',
    'Save did not write the profile file',
  );

  for (const [button_, expected] of [
    ['Use theirs', 'Theirs one'],
    ['Apply mine', 'Mine two'],
  ]) {
    const theirs = button_ === 'Use theirs' ? 'Theirs one' : 'Theirs two';
    const mine = button_ === 'Use theirs' ? 'Mine one' : 'Mine two';
    await text.fill(labelled(original, mine));
    writeFileSync(path, labelled(original, theirs));
    await save.click();
    await conflict.waitFor();
    assert.equal(onDisk()[0].label, theirs, 'A stale save wrote over the file');
    await conflict.getByRole('button', { name: button_, exact: true }).click();
    await conflict.waitFor({ state: 'detached' });
    await eventually(
      async () => (await text.inputValue()).includes(expected) && onDisk()[0].label === expected,
      `${button_} did not end at “${expected}”`,
    );
  }
  // The last save may still be ending: leaving then needs no answer.
  writeFileSync(path, JSON.stringify(original, null, 2));
  await button(page.locator('.settings-page'), 'Back to Conduit').click();
  await panel.waitFor({ state: 'hidden' });
}

async function messages(page, subject) {
  phase('Needs you and the Messages pane');
  await openNeedsYou(page);
  const bell = page.locator('.needs-dialog');
  const history = bell.getByRole('button', { name: 'History', exact: true });
  await history.click();
  assert.equal(await history.getAttribute('aria-pressed'), 'true');
  await pressEscape(page);
  await bell.waitFor({ state: 'hidden' });

  await showRightView(page, 'messages');
  const pane = page.locator('#right-pane');
  const thread = pane.locator('.attention-row__open').filter({ hasText: subject });
  for (const label of ['Unread', 'This agent']) {
    const toggle = await openMessageFilter(page, label);
    await visibleControl(page, toggle, label);
    const was = await toggle.getAttribute('aria-checked');
    await toggle.click();
    await openMessageFilter(page, label);
    await eventually(async () => (await toggle.getAttribute('aria-checked')) !== was, label);
    await thread.first().waitFor();
    await toggle.click();
  }
  await thread.click();
  await pane.getByRole('log').waitFor();
  await button(pane, 'Reply').click();
  const box = pane.getByRole('textbox', { name: 'Message', exact: true });
  await box.fill('a reply from here');
  await button(pane, 'Send').click();
  await eventually(
    async () => (await pane.getByRole('log').innerText()).includes('a reply from here'),
    'The reply is not in the thread',
  );
  await button(pane, 'Back to threads').click();
  await button(pane, 'New message').click();
  const search = pane.getByRole('searchbox', { name: 'Search recipients', exact: true });
  // Recipients are found by name, computer or group.
  await search.fill('editor-controls');
  await pane.locator('.mcpmsg-compose__recipient', { hasText: 'editor-controls' }).first().click();
  await visibleControl(page, button(pane, 'Attach files'), 'Attach file');
  await box.fill('a new message from here');
  await button(pane, 'Send').click();
  await eventually(
    async () => (await pane.innerText()).includes('a new message from here'),
    'The new message is nowhere in the pane',
  );
}

async function launchPicker(page, { bName, directory, remote, local }, folder) {
  phase('New agent: machine, agent, custom command and launch on the other computer');
  await button(page, 'New agent').click();
  const dialog = page.getByRole('dialog', { name: 'New agent', exact: true });
  await button(dialog, 'Machine').click();
  await machineOption(page, bName).click();
  await button(dialog, 'Agent').click();
  await item(page, 'Custom command…').click();
  await dialog.getByRole('textbox', { name: 'Command', exact: true }).fill('node');
  await dialog.getByRole('textbox', { name: 'Label', exact: true }).fill('C15 Node');
  await button(dialog, 'Add').click();
  const launchId = 'custom:c15-node';
  const machineOf = async (id) => (await directory()).machines.find((m) => m.id === id);
  assert(
    await pollUntil(
      async () => (await machineOf(remote))?.agents.some(({ cli }) => cli === launchId),
      15000,
    ),
    'The selected computer did not publish the saved launcher',
  );
  assert(
    !(await machineOf(local))?.agents.some(({ cli }) => cli === launchId),
    'This computer received the custom launcher',
  );
  // Browse, a typed path and Enter: folder-browser covers the rest of the browser.
  await button(dialog, 'Browse').click();
  const browser = page.getByRole('dialog', { name: 'Choose a folder' });
  await browser.getByRole('listbox').press('ControlOrMeta+l');
  const field = browser.getByRole('textbox', { name: 'Folder path' });
  await field.fill(folder);
  await field.press('Enter');
  await button(browser, 'Choose').click();
  await browser.waitFor({ state: 'hidden' });
  const start = button(dialog, 'Start');
  await eventually(() => start.isEnabled(), 'Start stays disabled after a folder was typed');
  await start.click();
  await dialog.waitFor({ state: 'hidden' });
  await page.locator(`.sidebar .session[data-sessionid^="machine:${remote}:"]`).waitFor();
}

let code = 0;
try {
  const profile = fakeAgentProfile('editor-controls-settings');
  let userData;
  await twoEngines(
    'editor-controls-settings',
    async (fixture) => {
      const { page } = fixture;
      await page.setViewportSize({ width: 1440, height: 900 });
      await tapMcp(page);
      const home = fixtureMkdtemp('editor-controls-settings');
      const agent = await openFake(page, home);
      const subject = 'Editor control fixture';
      const sent = await callTool(page, agent.sessionId, 'send_message', {
        to: ['you'],
        subject,
        body: subject,
      });
      assert.equal(sent.recipients?.[0]?.status, 'queued', JSON.stringify(sent));
      await page
        .getByRole('radiogroup', { name: 'View', exact: true })
        .getByRole('radio', { name: 'Editor', exact: true })
        .click();
      await finding(page, 'Messages', () => messages(page, subject));
      await finding(page, 'New agent', () => launchPicker(page, fixture, fixture.peer.work));
      await settingsPages(page, fixture.bName);
      await finding(page, 'agents.json', () => launcherFile(page, userData));
      assert.equal(findings.length, 0, findings.join('\n'));
    },
    {
      prepareDesktop: (dir) => {
        userData = dir;
        writeFileSync(join(dir, 'agents.json'), readFileSync(join(profile, 'agents.json')));
      },
    },
  );
} catch (error) {
  console.error(error);
  code = 1;
}
await finishScenario(code);
