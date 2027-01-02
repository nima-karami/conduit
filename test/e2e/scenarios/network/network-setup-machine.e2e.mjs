import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { finishScenario, phase, pollUntil } from '../../harness.mjs';
import {
  fakeClaudeOnPath,
  installRow,
  pathWith,
  reviewCliSetup,
} from '../../helpers/conduit-mcp-helpers.mjs';
import { machineOption } from '../../helpers/machine-option.mjs';
import { ECHO_AGENT } from '../../helpers/net-helpers.mjs';
import { twoEngineDirectory } from '../../helpers/two-engines.mjs';
import { webAccount, webCloud } from '../../helpers/web-account.mjs';

const label = 'network-setup-machine';
async function setup({ cloud, peer, directory, bName, home }) {
  const name = 'Setup test';
  const { sessionId } = await peer.c2.call('sessions.create', {
    agentId: ECHO_AGENT,
    home: peer.work,
    name,
  });
  const started = await peer.c2.call('sessions.start', { sessionId });
  assert(started.ok);
  assert(
    await pollUntil(
      async () => (await directory()).sessions.some((s) => s.session === sessionId),
      30000,
    ),
  );
  await webAccount(
    label,
    async ({ page, login, newTab }) => {
      await login();
      phase('Browser settings stay in this browser after a reload');
      await page.keyboard.press('ControlOrMeta+,');
      const picker = page.getByRole('button', { name: 'Settings machine' });
      // A signed-in browser shows no machine's pages until one is picked.
      assert.equal(await picker.textContent(), 'Pick a machine');
      assert.equal(await page.getByText('Sessions come back', { exact: true }).count(), 0);
      await page.getByRole('button', { name: 'Appearance', exact: true }).click();
      const animations = page
        .locator('.set')
        .filter({ has: page.getByText('Animations', { exact: true }) })
        .getByRole('switch');
      const before = await animations.getAttribute('aria-checked');
      await animations.click();
      const next = before === 'true' ? 'false' : 'true';
      assert.equal(await animations.getAttribute('aria-checked'), next);
      phase('On a phone Settings fill the space below the app bar, one level at a time');
      await page.setViewportSize({ width: 390, height: 844 });
      const settings = page.getByRole('region', { name: 'Settings', exact: true });
      // The section that was open stays open.
      await settings.getByRole('button', { name: 'All settings', exact: true }).click();
      await settings.getByRole('button', { name: 'Appearance', exact: true }).waitFor();
      const settingsBar = page.locator('.topbar[data-settings-phone]');
      await settingsBar.getByText('Conduit', { exact: true }).waitFor();
      await settingsBar.locator('button.account').waitFor();
      await settingsBar.locator('.needs-bell').waitFor();
      assert.deepEqual(await settingsBar.boundingBox(), { x: 0, y: 0, width: 390, height: 44 });
      assert.deepEqual(await settings.boundingBox(), { x: 0, y: 44, width: 390, height: 800 });
      await settings.getByRole('button', { name: 'Appearance', exact: true }).click();
      await picker.waitFor({ state: 'hidden' });
      await settings.getByRole('button', { name: 'All settings', exact: true }).waitFor();
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.reload();
      await page.getByRole('radiogroup', { name: 'View', exact: true }).waitFor();
      assert.equal(
        await page.locator('html').getAttribute('data-motion'),
        next === 'true' ? 'full' : 'off',
      );
      const openSetup = async (tab) => {
        await tab.getByRole('radiogroup', { name: 'View', exact: true }).waitFor();
        await tab.keyboard.press('ControlOrMeta+,');
        await tab.getByRole('button', { name: 'Settings machine' }).click();
        await machineOption(tab, bName).click();
        await tab.getByRole('button', { name: 'Agents', exact: true }).click();
        const row = installRow(tab, 'Claude Code');
        await row.getByRole('button', { name: 'Set up Conduit for Claude Code' }).waitFor();
        return row;
      };

      const agent = (tab) =>
        tab
          .getByRole('region', { name: 'Agents', exact: true })
          .locator('.agent-row')
          .filter({ hasText: name });
      const check = async (tab) => {
        const picker = tab.getByRole('button', { name: 'Settings machine' });
        await picker.waitFor();
        assert.equal(await picker.textContent(), bName);
        await tab.waitForFunction(
          () =>
            document.activeElement?.matches('.agent-setup-details h3') &&
            document.activeElement.textContent === 'Claude Code',
        );
        return installRow(tab, 'Claude Code');
      };
      phase('The banner opens the second computer and focuses Claude Code');
      await agent(page).click();
      await page.locator('.xterm:visible').click();
      await page.keyboard.type('claude');
      await page.keyboard.press('Enter');
      await page.getByRole('button', { name: 'Set up Claude Code', exact: true }).click();
      await check(page);
      await page.keyboard.press('Escape');
      await page.getByRole('complementary', { name: 'Claude Code', exact: true }).waitFor({
        state: 'detached',
      });
      await page.keyboard.press('Escape');
      await page.getByRole('button', { name: 'Settings machine' }).waitFor({ state: 'detached' });
      phase('The session menu opens the same setup');
      await page
        .locator('.session[data-sessionid]')
        .filter({ hasText: name })
        .click({ button: 'right' });
      await page.getByRole('menuitem', { name: 'Set up Conduit MCP…' }).click();
      const one = await check(page);
      await one.getByRole('button', { name: 'Set up Conduit for Claude Code' }).waitFor();

      const other = await newTab();
      const two = await openSetup(other);
      phase('Setting up from the second tab updates the first without a reload');
      await reviewCliSetup(other, two, 'Claude Code');
      await one
        .getByRole('button', { name: 'Set up Conduit for Claude Code' })
        .waitFor({ state: 'detached' });
      await one.getByRole('button', { name: 'More actions for Claude Code' }).waitFor();

      phase('Review and remove an existing entry from a project on the second computer');
      const file = join(peer.work, '.mcp.json');
      const claude = JSON.parse(readFileSync(join(home, '.claude.json'), 'utf8')).mcpServers
        .conduit;
      writeFileSync(file, JSON.stringify({ mcpServers: { conduit: claude } }));
      await other.getByRole('button', { name: 'Machine', exact: true }).click();
      await other.getByRole('button', { name: 'Agents', exact: true }).click();
      const named = async (dialog) => {
        await dialog.waitFor();
        return dialog.locator('.named-path').evaluateAll((rows) => rows.map((row) => row.title));
      };
      const remove = other.getByRole('button', {
        name: /Remove the .* Conduit entry for Claude Code/,
      });
      await remove.click();
      const removal = other.getByRole('alertdialog', { name: 'Remove', exact: true });
      assert((await named(removal)).includes(file));
      await removal.getByRole('button', { name: 'Cancel' }).click();
      assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')).mcpServers.conduit, claude);
      await remove.click();
      await removal.getByRole('button', { name: 'Remove', exact: true }).click();
      await remove.waitFor({ state: 'detached' });
      assert(!JSON.parse(readFileSync(file, 'utf8')).mcpServers?.conduit);
    },
    cloud,
  );
}
let code = 0;
try {
  await twoEngineDirectory(label, setup, {
    createCloud: webCloud,
    prepareHome(home, env) {
      const bin = join(home, 'bin');
      fakeClaudeOnPath(bin, home, 'setup');
      writeFileSync(join(home, '.claude.json'), '{}');
      Object.assign(env, pathWith(bin), { CONDUIT_E2E_DETECT_GRACE_MS: '1500' });
    },
  });
} catch (error) {
  console.error(error);
  code = 1;
}
await finishScenario(code);
