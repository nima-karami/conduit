// C15: the shortcut registry and palette commands no other scenario drives, typed for real in
// Desktop. One walk for an agent on this computer and one for an agent on another machine, each in
// a scenario of its own: together they pass a scenario's time limit on a Windows runner.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  clearSpyCalls,
  evaluateMain,
  finishScenario,
  fixtureMkdtemp,
  getSpyCalls,
  phase,
  runCommand,
  spyMain,
} from '../harness.mjs';
import { revealCommands } from '../platform.mjs';
import {
  agentRow,
  button,
  eventually,
  LINE_AGENT,
  localEcho,
  makeRepo,
  remoteEcho,
} from './editor-controls.mjs';
import { systemMotion } from './still.mjs';
import { twoEngines } from './two-engines.mjs';

const slashed = (text) => text.replace(/\\+/g, '/');

const findings = [];
async function finding(page, what, check) {
  try {
    await check();
  } catch (error) {
    await page.screenshot({ path: `.autoloop/runs/c15-keys-${findings.length}.png` });
    console.log(`[phase] FAILED ${what}: ${error.message.split('\n').slice(0, 2).join(' ')}`);
    findings.push(`${what}: ${error.message.split('\n').slice(0, 3).join(' ')}`);
    if (await page.getByRole('dialog').count()) await page.keyboard.press('Escape');
  }
}

const lines = Array.from({ length: 60 }, (_, i) => `line ${i + 1}`);

async function drive(page, app, agent, folder) {
  phase(`${agent.tag}: shortcuts and palette commands`);
  const local = agent.tag === 'local';
  const check = (what, run) => finding(page, `${agent.tag} ${what}`, run);
  const shown = (selector, what) =>
    eventually(() => page.locator(selector).first().isVisible(), what, 8000);
  const gone = (selector, what) =>
    eventually(async () => !(await page.locator(selector).first().isVisible()), what, 8000);
  const press = (combo) => page.keyboard.press(combo);
  // With a terminal focused app combos belong to the program.
  const blur = () => page.evaluate(() => document.activeElement?.blur());
  const key = async (combo) => {
    await blur();
    await press(combo);
  };
  const home = () => agentRow(page, agent.id).click();
  const tabs = page.locator('.tabbar:visible [role="tab"]');
  const selected = page.locator('.tabbar:visible [role="tab"][aria-selected="true"]');
  const current = async () => ((await selected.count()) ? selected.first().innerText() : 'agent');
  const becomes = (name, what) =>
    eventually(async () => (await current()).includes(name), what, 8000);
  const open = async (file) => {
    await key('Control+p');
    await page.locator('.palette__input').fill(file);
    await page.locator('.palette__row', { hasText: file }).first().click();
    // Quick Open shows a preview tab; a double click keeps it.
    await tabs.filter({ hasText: file }).first().dblclick();
  };

  await home();
  await check('Go back and Go forward', async () => {
    const view = page.getByRole('radiogroup', { name: 'View', exact: true });
    const radio = (name) => view.getByRole('radio', { name, exact: true });
    const inDashboard = (want, what) =>
      eventually(
        async () => (await radio('Dashboard').getAttribute('aria-checked')) === String(want),
        what,
        8000,
      );
    await radio('Dashboard').click();
    await inDashboard(true, 'Dashboard');
    await key('Alt+ArrowLeft');
    await inDashboard(false, 'Alt+Left');
    await key('Alt+ArrowRight');
    await inDashboard(true, 'Alt+Right');
    await runCommand(page, 'Go back');
    await inDashboard(false, 'palette Go back');
    await runCommand(page, 'Go forward');
    await inDashboard(true, 'palette Go forward');
    await runCommand(page, 'Open editor');
    await inDashboard(false, 'palette Open editor');
  });
  await home();
  await check('Review all changes', async () => {
    await key('Control+Shift+R');
    await shown('.review', 'Mod+Shift+R');
    await key('Control+w');
    await gone('.review', 'Mod+W did not close Review');
    await runCommand(page, 'Review all changes');
    await shown('.review', 'palette Review all changes');
    await key('Control+w');
  });
  await check('Commit history, Permissions Activity, timed message', async () => {
    await runCommand(page, 'View commit history');
    await shown('.gh__row', 'palette View commit history');
    await key('Control+w');
    await runCommand(page, 'Send timed message…');
    await shown('.tmdlg', 'palette Send timed message');
    await press('Escape');
    await runCommand(page, 'Open Permissions Activity');
    const settings = page.getByRole('region', { name: 'Settings', exact: true });
    await settings.getByRole('heading', { name: 'Permissions Activity' }).waitFor();
    await button(page.locator('.settings-page'), 'Back to Conduit').click();
    await settings.waitFor({ state: 'hidden' });
  });
  await home();
  await check('Panels and motion', async () => {
    await key('Control+Shift+E');
    await gone('#right-pane', 'Mod+Shift+E');
    await key('Control+Shift+E');
    await shown('#right-pane', 'Mod+Shift+E again');
    await runCommand(page, 'Collapse Sidebar');
    await gone('.sidebar', 'Collapse Sidebar');
    await runCommand(page, 'Expand Sidebar');
    await shown('.sidebar', 'Expand Sidebar');
    await runCommand(page, 'Hide Explorer');
    await gone('#right-pane', 'Hide Explorer');
    await runCommand(page, 'Show Explorer');
    await shown('#right-pane', 'Show Explorer');
    const look = () =>
      page.evaluate(() =>
        [document.documentElement, document.body]
          .flatMap((el) => [...el.attributes].map((a) => `${a.name}=${a.value}`))
          .join(';'),
      );
    // A system that asks for less would hide the setting's effect.
    await systemMotion(page, 'no-preference');
    for (const title of ['Reduce motion: on', 'Reduce motion: off']) {
      const was = await look();
      await runCommand(page, title);
      await eventually(async () => (await look()) !== was, `${title} changed nothing`, 8000);
    }
  });
  await home();
  await check('Editor tabs', async () => {
    await open('kept.txt');
    await open('notes.md');
    await key('Control+PageUp');
    await becomes('kept.txt', 'Ctrl+PageUp');
    await key('Control+PageDown');
    await becomes('notes.md', 'Ctrl+PageDown');
    await key('Control+Shift+Tab');
    await becomes('kept.txt', 'Ctrl+Shift+Tab');
    await key('Control+Tab');
    await becomes('notes.md', 'Ctrl+Tab');
    await key('Control+2');
    await becomes('notes.md', 'Ctrl+2');
    await key('Control+1');
    await becomes('kept.txt', 'Ctrl+1');
    await key('Control+w');
    await eventually(async () => (await tabs.count()) === 1, 'Mod+W', 8000);
    await key('Control+Shift+T');
    await eventually(async () => (await tabs.count()) === 2, 'Mod+Shift+T', 8000);
    await key('Control+w');
    await runCommand(page, 'Reopen closed tab');
    await eventually(async () => (await tabs.count()) === 2, 'palette Reopen closed tab', 8000);
    await tabs.filter({ hasText: 'kept.txt' }).first().click();
    await runCommand(page, 'Copy active file path');
    await eventually(
      async () =>
        (await evaluateMain(app, ({ clipboard }) => clipboard.readText())).includes('kept.txt'),
      'Copy active file path',
      8000,
    );
    await runCommand(page, 'Close other tabs');
    await eventually(async () => (await tabs.count()) === 1, 'Close other tabs', 8000);
  });
  await check('Save All and Revert File', async () => {
    await open('kept.txt');
    const line = page.locator('.monaco-editor:visible .view-line').first();
    await line.click();
    await page.keyboard.type('zz');
    await runCommand(page, 'Revert File');
    const confirm = page.locator('.confirm');
    if (await confirm.isVisible()) await confirm.locator('button').last().click();
    await eventually(async () => !(await line.innerText()).includes('zz'), 'Revert File', 8000);
    await line.click();
    await page.keyboard.type('qq');
    await runCommand(page, 'Save All');
    await eventually(
      async () => (await page.locator('.tab--dirty').count()) === 0,
      'Save All',
      8000,
    );
  });
  await check('Split editor and groups', async () => {
    const groups = page.locator('.tabbar:visible');
    const count = (n, what) => eventually(async () => (await groups.count()) === n, what, 8000);
    const inGroup = (i) => groups.nth(i).locator('[role="tab"]').count();
    await key('Control+\\');
    await count(2, 'Mod+\\');
    await key('Control+Alt+ArrowLeft');
    await count(1, 'Mod+Alt+Left did not move the only tab back');
    await runCommand(page, 'Split Editor Right');
    await count(2, 'palette Split Editor Right');
    const typingIn = (i) =>
      page
        .locator('.editor-group:visible')
        .nth(i)
        .evaluate((group) => group.contains(document.activeElement));
    await runCommand(page, 'Focus Left Editor Group');
    await eventually(() => typingIn(0), 'Focus Left Editor Group left focus where it was', 8000);
    await runCommand(page, 'Focus Right Editor Group');
    await eventually(() => typingIn(1), 'Focus Right Editor Group left focus where it was', 8000);
    await runCommand(page, 'Join Editor Groups');
    await count(1, 'Join Editor Groups');
    await open('notes.md');
    await key('Control+Alt+ArrowRight');
    await count(2, 'Mod+Alt+Right');
    await eventually(async () => (await inGroup(1)) >= 1, 'The tab did not move right', 8000);
    await runCommand(page, 'Move to Other Group');
    await count(1, 'Move to Other Group');
    await runCommand(page, 'Split Editor Right');
    await count(2, 'split before Close Editor Group');
    await runCommand(page, 'Close Editor Group');
    await count(1, 'Close Editor Group');
  });
  await check('Next and previous change', async () => {
    // Change markers against git in the file's own editor.
    await open('long.txt');
    const editor = page.locator('.monaco-editor:visible').first();
    await editor.locator('.line-numbers').first().waitFor();
    const at = () => editor.locator('.line-numbers.active-line-number').first().innerText();
    await editor.locator('.view-line').first().click();
    // The marks come from git after the text does, and there is no next change until they are in.
    await editor.locator('.cdec').first().waitFor();
    await press('Alt+F5');
    await eventually(async () => (await at()) !== '1', 'Alt+F5 did not move', 8000);
    const first = await at();
    await press('Alt+F5');
    await eventually(async () => (await at()) !== first, 'Alt+F5 twice', 8000);
    await press('Shift+Alt+F5');
    await eventually(async () => (await at()) === first, 'Shift+Alt+F5', 8000);
    await runCommand(page, 'Go to next change');
    await eventually(async () => (await at()) !== first, 'palette next change', 8000);
    await runCommand(page, 'Go to previous change');
    await eventually(async () => (await at()) === first, 'palette previous change', 8000);
  });
  await home();
  await check('HTML rendered and source view', async () => {
    await open('page.html');
    const frame = '.html-viewer iframe, .htmlview iframe, iframe:visible, webview:visible';
    const rendered = () => page.locator(frame).count();
    const source = () => page.locator('.monaco-editor:visible').count();
    const views = async () => `${await rendered()}/${await source()}`;
    for (const [what, act] of [
      ['Mod+Shift+H', () => key('Control+Shift+H')],
      ['Mod+Shift+H again', () => key('Control+Shift+H')],
      ['Toggle rendered view', () => runCommand(page, 'Toggle rendered view')],
      ['Toggle rendered view again', () => runCommand(page, 'Toggle rendered view')],
    ]) {
      const was = await views();
      await act();
      await eventually(async () => (await views()) !== was, `${what} changed nothing`, 8000);
    }
    await runCommand(page, 'Reload preview');
  });
  await home();
  await check('New session and New window', async () => {
    await runCommand(page, 'New session');
    const dialog = page.getByRole('dialog', { name: 'New agent', exact: true });
    await dialog.waitFor();
    await press('Escape');
    await dialog.waitFor({ state: 'hidden' });
    for (const act of [() => key('Control+Shift+N'), () => runCommand(page, 'New window')]) {
      const before = app.windows().length;
      const opened = app.waitForEvent('window', { timeout: 10000 });
      await act();
      const second = await opened;
      await second.close();
      await eventually(() => app.windows().length === before, 'The new window stayed', 8000);
    }
  });
  await check('Web page prompt', async () => {
    await runCommand(page, 'Open web page…');
    await page.getByRole('dialog').waitFor();
    await press('Escape');
  });
  await check('Desktop service commands', async () => {
    await key('Control+Shift+P');
    for (const title of ["Restart Conduit's background service", 'Quit and stop all agents']) {
      await page.locator('.palette__input').fill(title);
      await page.locator('.palette__title').getByText(title, { exact: true }).waitFor();
    }
    // The first Escape empties the field, the second closes.
    await press('Escape');
    await press('Escape');
  });
  if (local) {
    await check('Show project and file in the file manager', async () => {
      await open('kept.txt');
      for (const title of revealCommands()) {
        await clearSpyCalls(app);
        await runCommand(page, title);
        await eventually(
          async () => slashed(JSON.stringify(await getSpyCalls(app))).includes(slashed(folder)),
          `${title} asked the system for nothing`,
          8000,
        );
      }
    });
    await home();
    await check('Open a shell and reopen it', async () => {
      const rows = page.locator('.sidebar .session[data-sessionid]');
      const before = await rows.count();
      await key('Control+Shift+Backquote');
      await eventually(async () => (await rows.count()) === before + 1, 'Mod+Shift+`', 8000);
      await runCommand(page, 'Close active session');
      const confirm = page.locator('.confirm');
      await eventually(
        async () => (await confirm.isVisible()) || (await rows.count()) === before,
        'Close active session',
        8000,
      );
      if (await confirm.isVisible()) await press('Enter');
      await eventually(async () => (await rows.count()) === before, 'Close active session', 8000);
      await key('Control+Shift+O');
      await eventually(async () => (await rows.count()) === before + 1, 'Mod+Shift+O', 8000);
      await runCommand(page, 'Close active session');
      if (await confirm.isVisible()) await press('Enter');
    });
    await home();
    await check('Move to a new window', async () => {
      const before = app.windows().length;
      const opened = app.waitForEvent('window', { timeout: 10000 });
      await runCommand(page, 'Move session to new window');
      const second = await opened;
      assert(app.windows().length === before + 1);
      // A new window keeps its sidebar folded, so its bottom bar says which agent it shows.
      await second
        .getByRole('contentinfo', { name: 'Session status' })
        .getByText(agent.branch, { exact: true })
        .waitFor();
      // The window it was moved from no longer lists it.
      await eventually(
        async () => (await agentRow(page, agent.id).count()) === 0,
        'The window it was moved from still lists the agent',
        8000,
      );
    });
  }
}

function makeKeysRepo(folder, branch) {
  makeRepo(folder, branch);
  writeFileSync(join(folder, 'long.txt'), `${lines.join('\n')}\n`);
  writeFileSync(join(folder, 'notes.md'), '# notes\n');
  writeFileSync(join(folder, 'page.html'), '<h1>page</h1>\n');
  const git = (...args) => execFileSync('git', args, { cwd: folder });
  git('add', 'long.txt');
  git('-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-qm', 'long');
  writeFileSync(
    join(folder, 'long.txt'),
    `${lines.map((l, i) => (i === 9 || i === 39 ? `${l} changed` : l)).join('\n')}\n`,
  );
}

/** Walks the agent on this computer, or with `remote` the one on the other machine. */
export async function shortcutsScenario(name, { remote }) {
  let code = 0;
  try {
    await twoEngines(
      name,
      async (fixture) => {
        const { page, app } = fixture;
        await page.setViewportSize({ width: 1440, height: 900 });
        await spyMain(app, [{ api: 'openPath' }, { api: 'showItemInFolder' }]);
        const near = join(fixtureMkdtemp(name), 'near');
        makeKeysRepo(near, 'local-branch');
        // The other machine's walk keeps the local agent listed beside it.
        let agent = await localEcho(page, near);
        let folder = near;
        if (remote) {
          folder = join(fixture.peer.work, 'far');
          makeKeysRepo(folder, 'far-branch');
          agent = await remoteEcho(page, fixture, folder);
          await agentRow(page, agent.id).click();
        }
        await drive(page, app, agent, folder);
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
}
