// C15: the Editor's shell and agent controls with real input in Desktop, for an agent on this
// computer and for one on another machine. Placement register: .autoloop/c15-controls.md.
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { evaluateMain, finishScenario, fixtureMkdtemp, phase, pollUntil } from '../../harness.mjs';
import {
  agentRow,
  button,
  eventually,
  item,
  LINE_AGENT,
  localEcho,
  logical,
  makeRepo,
  remoteEcho,
  visibleControl,
} from '../../helpers/editor-controls.mjs';
import { twoEngines } from '../../helpers/two-engines.mjs';

const clip = (app) => evaluateMain(app, ({ clipboard }) => clipboard.readText());
const setClip = (app, text) =>
  evaluateMain(app, ({ clipboard }, value) => clipboard.writeText(value), text);
const pressEscape = (page) => page.keyboard.press('Escape');

async function menuOn(page, target, label) {
  await target.click({ button: 'right' });
  await item(page, label).click();
}

async function closeAgent(page, row) {
  await menuOn(page, row, 'Close');
  const confirm = page.locator('.confirm');
  await eventually(
    async () => (await confirm.isVisible()) || (await row.count()) === 0,
    'Close neither asked nor removed the agent',
  );
  if (await confirm.isVisible()) await page.keyboard.press('Enter');
  await row.waitFor({ state: 'detached' });
}

async function appBar(page, local, remote) {
  phase('App bar views, history, search and palette');
  const view = page.getByRole('group', { name: 'View', exact: true });
  await visibleControl(page, button(view, 'Dashboard'), 'Dashboard switch');
  await button(view, 'Dashboard').click();
  await page.getByRole('navigation', { name: 'Dashboard', exact: true }).waitFor();
  await button(view, 'Editor').press('Enter');
  await page.locator('.sidebar:visible').waitFor();

  const active = (agent) =>
    eventually(
      async () =>
        (await agentRow(page, agent.id).getAttribute('class')).includes('session--active'),
      `${agent.tag} is not the selected agent`,
    );
  await agentRow(page, local.id).click();
  await active(local);
  await agentRow(page, remote.id).click();
  await active(remote);
  // Picking an agent is not a history stop on Desktop; switching the view is.
  const dashboard = page.getByRole('navigation', { name: 'Dashboard', exact: true });
  await button(view, 'Dashboard').click();
  await dashboard.waitFor();
  const back = page.locator('.topbar__nav button').nth(0);
  const forward = page.locator('.topbar__nav button').nth(1);
  await visibleControl(page, back, 'Back');
  await back.click();
  await page.locator('.sidebar:visible').waitFor();
  await active(remote);
  await visibleControl(page, forward, 'Forward');
  await forward.click();
  await dashboard.waitFor();
  await back.click();
  await page.locator('.sidebar:visible').waitFor();

  const location = page.locator('.topbar .location');
  await visibleControl(page, location, 'Location search');
  await location.click();
  const input = page.locator('.palette__input');
  await input.fill(local.name);
  await page.locator('.palette__row', { hasText: local.name }).first().click();
  await active(local);
  // With the terminal focused app combos go to the program; Ctrl+` leaves it first.
  await page.keyboard.press('Control+`');
  await page.keyboard.press('Control+Shift+P');
  await input.waitFor();
  await pressEscape(page);
  await input.waitFor({ state: 'hidden' });
}

async function agentList(page, local, remote) {
  phase('Agents heading: count, search, clear and New agent');
  const sidebar = page.locator('.sidebar');
  await eventually(
    async () =>
      (await sidebar.locator('button[data-space-id="all"] .space__count').innerText()) === '2',
    'the All count does not say 2',
  );
  const search = button(sidebar, 'Search agents');
  await visibleControl(page, search, 'Search agents');
  await search.click();
  const filter = sidebar.getByRole('textbox', { name: 'Filter sessions', exact: true });
  await filter.fill(remote.name);
  await agentRow(page, local.id).waitFor({ state: 'detached' });
  await agentRow(page, remote.id).waitFor();
  await button(sidebar, 'Clear filter').click();
  await agentRow(page, local.id).waitFor();
  await filter.press('Escape');
  await button(sidebar, 'New agent').click();
  const dialog = page.getByRole('dialog', { name: 'New agent', exact: true });
  await dialog.waitFor();
  await pressEscape(page);
  await dialog.waitFor({ state: 'hidden' });
}

async function rowMenu(page, app, agent) {
  phase(`${agent.tag}: agent row and its menu`);
  const row = agentRow(page, agent.id);
  await visibleControl(page, row, 'Agent row');
  await row.click();
  await eventually(
    async () => (await row.getAttribute('class')).includes('session--active'),
    'Clicking the row did not select the agent',
  );

  const renamed = `${agent.name} renamed`;
  const shows = async (text) => (await row.innerText()).includes(text);
  // The field must open on the row that was asked, never on another agent's.
  const input = row.locator('input.session__edit');
  await row.press('F2');
  await input.fill(renamed);
  await input.press('Enter');
  await eventually(() => shows(renamed), `${agent.tag} F2 rename`);
  await menuOn(page, row, 'Rename');
  await input.fill(agent.name);
  await input.press('Enter');
  await eventually(async () => !(await shows(renamed)), `${agent.tag} menu Rename`);

  await menuOn(page, row, 'Set icon…');
  const picker = page.getByRole('dialog', { name: 'Choose session icon', exact: true });
  await picker.getByRole('textbox', { name: 'Search icons', exact: true }).fill('rocket');
  const before = await row.innerHTML();
  await picker.locator('.iconpicker__cell[aria-label="rocket"]').click();
  await picker.waitFor({ state: 'hidden' });
  await eventually(
    async () => (await row.innerHTML()) !== before,
    `${agent.tag} Set icon changed nothing on the row`,
  );

  await setClip(app, 'nothing');
  await menuOn(page, row, 'Copy home path');
  await eventually(
    // Windows takes either separator, and a folder keeps the one it was opened with.
    async () =>
      (await clip(app)).replaceAll('\\', '/').includes(agent.folder.replaceAll('\\', '/')),
    `${agent.tag} Copy home path`,
  );
  await menuOn(page, row, 'Copy name');
  await eventually(async () => (await clip(app)) === agent.name, `${agent.tag} Copy name`);

  await menuOn(page, row, 'Pin to top');
  await menuOn(page, row, 'Unpin');
  await row.click({ button: 'right' });
  await item(page, 'Pin to top').waitFor();
  await pressEscape(page);

  const rows = page.locator('.sidebar .session[data-sessionid]');
  const ids = () => rows.evaluateAll((all) => all.map((el) => el.dataset.sessionid));
  const known = await ids();
  await menuOn(page, row, 'Duplicate agent');
  await eventually(
    async () => (await rows.count()) === known.length + 1,
    `${agent.tag} Duplicate added no agent`,
  );
  const added = (await ids()).find((id) => !known.includes(id));
  await closeAgent(page, agentRow(page, added));
  await row.click();
}

async function agentBar(page, agent) {
  phase(`${agent.tag}: agent bar, timed messages and bottom bar`);
  const bar = page.locator('.session-bar:visible');
  const session = bar.locator('.session-bar__session');
  await visibleControl(page, session, 'Session menu');
  await session.click();
  await item(page, 'Rename').waitFor();
  await pressEscape(page);

  const permissions = bar.getByRole('button', { name: /^Permissions for / });
  await visibleControl(page, permissions, 'Permissions');
  await permissions.click();
  const drawer = page.locator('.workspace-permissions__content aside.permissions-drawer');
  await drawer.waitFor();
  await pressEscape(page);
  await drawer.waitFor({ state: 'hidden' });

  const schedule = bar.locator('.session-bar__schedule');
  await visibleControl(page, schedule, 'Timed messages');
  await schedule.click();
  const dialog = page.locator('.tmdlg:visible');
  await dialog.locator('.tmdlg__input').fill(`later-${agent.tag}`);
  await dialog.getByRole('button', { name: 'Schedule', exact: true }).click();
  await eventually(
    async () => (await schedule.getAttribute('data-mode')) === 'armed',
    `${agent.tag} timed message did not arm the clock`,
  );
  if (await dialog.isVisible()) await pressEscape(page);
  await dialog.waitFor({ state: 'hidden' });
  await schedule.click();
  await item(page, 'Cancel this message').click();
  await eventually(
    async () => (await schedule.getAttribute('data-mode')) === 'idle',
    `${agent.tag} Cancel did not remove the timed message`,
  );

  const status = (zone) =>
    page.locator(`footer[data-status-bar] [data-status-item="${zone}"]:visible`);
  await eventually(
    async () => (await status('machine').innerText()).includes(agent.machine),
    `Bottom bar machine for ${agent.tag}`,
  );
  await eventually(
    async () => (await status('branch').innerText()).includes(agent.branch),
    `Bottom bar branch for ${agent.tag}`,
  );
}

async function terminal(page, app, agent) {
  phase(`${agent.tag}: terminal input and terminal menu`);
  const screen = page.locator('.termhost:visible .xterm-screen');
  const has = async (text) => (await logical(page, agent.id))?.some((line) => line.includes(text));
  const says = async (text) => {
    if (!(await pollUntil(() => has(text), 15000)))
      assert.fail(
        `${agent.tag} terminal never showed ${text}: ${JSON.stringify((await logical(page, agent.id))?.filter(Boolean).slice(-12))}`,
      );
  };
  const typed = `ECHO:typed-${agent.tag}`;
  await screen.click();
  await page.keyboard.type(`typed-${agent.tag}`);
  await page.keyboard.press('Enter');
  await says(typed);

  // The newline is in the pasted text: the menu reads the clipboard after it closes.
  await setClip(app, `pasted-${agent.tag}\n`);
  await menuOn(page, screen, 'Paste');
  await says(`ECHO:pasted-${agent.tag}`);

  // A double click on the printed word selects it, which is what enables Copy. The terminal
  // draws to a canvas, so the word is found by its cell.
  const cell = await page.evaluate(
    ([id, text]) => {
      const term = window.__terms[id];
      const buffer = term.buffer.active;
      for (let row = 0; row < term.rows; row += 1)
        if (
          buffer
            .getLine(buffer.viewportY + row)
            ?.translateToString(true)
            .startsWith(text)
        )
          return { row, rows: term.rows, cols: term.cols };
      return null;
    },
    [agent.id, typed],
  );
  const box = await screen.boundingBox();
  await setClip(app, 'nothing');
  await page.mouse.dblclick(
    box.x + (box.width / cell.cols) * 1.5,
    box.y + (box.height / cell.rows) * (cell.row + 0.5),
  );
  await menuOn(page, screen, 'Copy');
  await eventually(async () => (await clip(app)).includes('ECHO'), `${agent.tag} Copy`);

  await menuOn(page, screen, 'Find');
  const find = page.locator('.term-find:visible');
  await find.locator('input').fill('ECHO');
  await button(find, 'Next match').click();
  const selected = () => page.evaluate((id) => window.__terms[id].getSelection(), agent.id);
  await eventually(async () => (await selected()) === 'ECHO', `${agent.tag} Find selects nothing`);
  await find.locator('input').press('Escape');
  await find.waitFor({ state: 'hidden' });

  await menuOn(page, screen, 'Find in Files');
  await page.locator('#right-pane').getByPlaceholder('Search in files').waitFor();

  await menuOn(page, screen, 'Clear');
  await eventually(async () => !(await has(typed)), `${agent.tag} Clear kept the old output`);
}

async function newSpace(page, name) {
  const sidebar = page.locator('.sidebar');
  await button(sidebar, 'Add space').click();
  await page.keyboard.type(name);
  await page.keyboard.press('Enter');
  const space = sidebar.locator(`button[data-space-id][aria-label^="${name}, "]`);
  await space.waitFor();
  return space;
}

async function moveToSpace(page, row, name) {
  await menuOn(page, row, 'Move to space…');
  await page.locator('.projpicker__row', { hasText: name }).click();
}

async function spaces(page, local, directory, finding) {
  phase('Spaces: new, rename, menu, move this computer’s agent, delete');
  const sidebar = page.locator('.sidebar');
  const first = await newSpace(page, 'Space C15');
  await menuOn(page, first, 'Rename…');
  const rename = sidebar.locator('.spaces input.proj__rename');
  await rename.fill('Space Two');
  await rename.press('Enter');
  const made = sidebar.locator('button[data-space-id][aria-label^="Space Two, "]');
  await made.waitFor();

  const row = agentRow(page, local.id);
  await moveToSpace(page, row, 'Space Two');
  await made.click();
  await eventually(() => row.isVisible(), 'This computer’s agent is not listed in its new space');
  await sidebar.locator('button[data-space-id="all"]').click();

  await finding('New agent in a renamed space', async () => {
    await menuOn(page, made, 'New agent in space');
    const dialog = page.getByRole('dialog', { name: 'New agent', exact: true });
    await dialog.waitFor();
    const named = await pollUntil(
      async () => (await dialog.innerText()).includes('Space Two'),
      8000,
    );
    const shown = await dialog.innerText();
    await pressEscape(page);
    await dialog.waitFor({ state: 'hidden' });
    const cloud = (await directory()).spaces.map(({ name }) => name);
    assert(
      named,
      `the dialog does not offer “Space Two”. Cloud spaces: ${JSON.stringify(cloud)}. Dialog: ${JSON.stringify(shown)}`,
    );
  });
  await menuOn(page, made, 'Delete space…');
  await page.locator('.confirm').getByRole('button', { name: 'Delete space', exact: true }).click();
  await made.waitFor({ state: 'detached' });
}

// Last, so that what it finds does not hide any other control.
async function remoteSpace(page, remote, directory) {
  phase('Spaces: move the other computer’s agent');
  const made = await newSpace(page, 'Space Far');
  const row = agentRow(page, remote.id);
  await moveToSpace(page, row, 'Space Far');
  await made.click();
  if (!(await pollUntil(() => row.isVisible(), 15000))) {
    const kept = (await directory()).sessions.map(({ title, space }) => [title, space]);
    const projects = await page.evaluate(() => window.__projects);
    assert.fail(
      `The other computer’s agent is not listed in the space it was moved to. Cloud: ${JSON.stringify(kept)}. Spaces here: ${JSON.stringify(projects)}`,
    );
  }
  await page.locator('.sidebar button[data-space-id="all"]').click();
}

async function accountMenu(page) {
  phase('Picture menu: Away and return');
  const account = page.locator('button.account');
  await visibleControl(page, account, 'Picture menu');
  await account.click();
  await page.locator('.ctxmenu__item', { hasText: 'Away' }).click();
  await page
    .locator('.ctxmenu')
    .last()
    .getByRole('menuitem')
    .filter({ hasText: /hour|Until/i })
    .first()
    .click();
  const away = account.locator('.account__moon');
  await away.waitFor();
  await account.click();
  await page.locator('.ctxmenu__item', { hasText: 'back' }).click();
  await away.waitFor({ state: 'hidden' });
}

async function windowControls(page, app) {
  phase('Window controls');
  const flag = (method) =>
    evaluateMain(
      app,
      ({ BrowserWindow }, name) => BrowserWindow.getAllWindows()[0][name](),
      method,
    );
  const control = (label) => button(page.locator('.winctl'), label);
  await visibleControl(page, control('Maximize'), 'Maximize');
  await control('Maximize').click();
  await eventually(() => flag('isMaximized'), 'Maximize did not maximize the window');
  await control('Restore').click();
  await eventually(async () => !(await flag('isMaximized')), 'Restore left the window maximized');
  await visibleControl(page, control('Minimize'), 'Minimize');
  await visibleControl(page, control('Close'), 'Close window');
  await control('Minimize').click();
  await eventually(() => flag('isMinimized'), 'Minimize did not minimize the window');
  await evaluateMain(app, ({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].restore());
}

async function close(page, agent) {
  phase(`${agent.tag}: close from the row menu`);
  await page.locator('.sidebar button[data-space-id="all"]').click();
  await agentRow(page, agent.id).click();
  await closeAgent(page, agentRow(page, agent.id));
}

// A product fault is recorded and the walk goes on, so one does not hide the next.
const findings = [];
async function finding(what, check) {
  try {
    await check();
  } catch (error) {
    console.log(`[phase] FAILED ${what}`);
    findings.push(`${what}: ${error.message}`);
  }
}

let code = 0;
try {
  await twoEngines(
    'editor-controls',
    async (fixture) => {
      const { page, app } = fixture;
      await page.setViewportSize({ width: 1440, height: 900 });
      const home = join(fixtureMkdtemp('editor-controls'), 'near');
      makeRepo(home, 'local-branch');
      writeFileSync(join(home, 'notes.txt'), 'one\n');
      const farHome = join(fixture.peer.work, 'far');
      makeRepo(farHome, 'far-branch');
      const local = await localEcho(page, home);
      const remote = await remoteEcho(page, fixture, farHome);
      await appBar(page, local, remote);
      await agentList(page, local, remote);
      for (const agent of [local, remote]) {
        await rowMenu(page, app, agent);
        await agentBar(page, agent);
        await terminal(page, app, agent);
      }
      await spaces(page, local, fixture.directory, finding);
      await accountMenu(page);
      await windowControls(page, app);
      await close(page, local);
      await finding('the other computer’s agent in a space', () =>
        remoteSpace(page, remote, fixture.directory),
      );
      await close(page, remote);
      assert.equal(findings.length, 0, findings.join('\n'));
    },
    {
      prepareDesktop: (dir) =>
        writeFileSync(join(dir, 'agents.json'), JSON.stringify([LINE_AGENT])),
      peerAgents: [LINE_AGENT],
    },
  );
} catch (error) {
  console.error(error);
  code = 1;
}
await finishScenario(code);
