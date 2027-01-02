import { chmodSync, existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import {
  assert,
  captureHiddenWindow,
  openSession,
  pollUntil,
  profileDir,
  runScenario,
  settingsGone,
  typeLine,
} from '../../harness.mjs';
import {
  installRow,
  isolatedHome,
  openMcpSettings,
  pathWith,
  tapMcp,
} from '../../helpers/conduit-mcp-helpers.mjs';

const SHOTS = process.env.CONDUIT_E2E_SHOTS;

async function capture(app, page, name) {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  await page.evaluate(async () => {
    const animations = [
      ...document.querySelectorAll('.agent-setup-review, .modal__backdrop'),
    ].flatMap((element) => element.getAnimations());
    await Promise.allSettled(animations.map((animation) => animation.finished));
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
  const png = await captureHiddenWindow(app);
  assert(png, `captured ${name} from the hidden window`);
  writeFileSync(join(SHOTS, `${name}.png`), Buffer.from(png, 'base64'));
}

const focused = (locator) => locator.evaluate((node) => node === document.activeElement);

async function assertFocus(locator, description) {
  assert(await pollUntil(() => focused(locator), 5_000), description);
}

async function assertRowMenu(page, menu, row) {
  await menu.waitFor();
  const menuBox = await menu.boundingBox();
  const rowBox = await row.boundingBox();
  const viewport = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }));
  assert(
    menuBox &&
      rowBox &&
      menuBox.x >= 0 &&
      menuBox.x + menuBox.width <= viewport.width &&
      menuBox.y >= 0 &&
      menuBox.y + menuBox.height <= viewport.height,
    'row menu fits in the viewport',
  );
  assert(
    menuBox.x < rowBox.x + rowBox.width &&
      menuBox.x + menuBox.width > rowBox.x &&
      menuBox.y <= rowBox.y + rowBox.height + 16 &&
      menuBox.y + menuBox.height >= rowBox.y - 16,
    'menu opens beside its row',
  );
}

const userDataDir = profileDir('conduit-agent-setup');
const { homeDir, env } = isolatedHome(userDataDir);
const claudeDir = join(homeDir, 'claude-config');
const codexDir = join(homeDir, 'codex-config');
const binDir = join(homeDir, 'bin');
const xdgDir = join(homeDir, 'xdg-config');
const cursor = join(homeDir, '.cursor', 'mcp.json');
const opencode = join(xdgDir, 'opencode', 'opencode.json');
const settings = join(claudeDir, 'settings.json');
const codexHooks = join(codexDir, 'hooks.json');
const output = join(homeDir, 'hook-output');
const mcp = join(claudeDir, '.claude.json');
const codexMcp = join(codexDir, 'config.toml');
const legacySkill = join(xdgDir, 'opencode', 'skills', 'conduit', 'SKILL.md');
const legacySkillText = '---\nname: conduit\n---\nPersonal skill.\n';
const supportsHooks = process.platform !== 'win32';
const homePrefix = process.platform === 'win32' ? '%USERPROFILE%' : '~';
const short = (file) => homePrefix + file.slice(homeDir.length);
const quote = (text) => `'${text.replaceAll("'", "'\\''")}'`;

mkdirSync(claudeDir, { recursive: true });
mkdirSync(codexDir);
mkdirSync(binDir);
mkdirSync(join(homeDir, '.cursor'));
mkdirSync(dirname(legacySkill), { recursive: true });
writeFileSync(legacySkill, legacySkillText);
writeFileSync(settings, JSON.stringify({ model: 'unchanged' }));

await runScenario(
  'conduit-agent-setup',
  async ({ app, page, log }) => {
    await tapMcp(page);
    await openMcpSettings(page);
    const group = page.getByRole('region', { name: 'Agent setup' });
    const setup = group.getByRole('button', { name: 'Set up all', exact: true });
    const dialog = page.getByRole('dialog', { name: 'Set up' });
    const confirm = dialog.getByRole('button', { name: 'Apply', exact: true });
    assert(await pollUntil(() => setup.isEnabled(), 10_000), 'detected CLIs are ready for setup');
    for (let i = 0; i < 20 && !(await focused(setup)); i++) await page.keyboard.press('Tab');
    await assertFocus(setup, 'Tab reaches Set up all');
    await page.keyboard.press('Enter');
    await confirm.waitFor();
    await assertFocus(confirm, 'Set up starts focused');
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'detached' });
    await assertFocus(setup, 'Escape returns focus to Set up all');
    await setup.click();
    await confirm.waitFor();
    assert(await dialog.isVisible(), 'setup review is visible');
    const box = await dialog.boundingBox();
    const viewport = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }));
    assert(
      box &&
        box.x >= 0 &&
        box.y >= 0 &&
        box.x + box.width <= viewport.width &&
        box.y + box.height <= viewport.height,
      'review fits in the viewport',
    );
    const review = await dialog.innerText();
    for (const required of ['This Conduit', 'Backup:', 'MCP entry'])
      assert(review.includes(required), `review contains ${required}`);
    if (supportsHooks) {
      assert(review.includes('/hooks'), 'review explains Codex hook trust');
      assert(review.includes('Session-start hook'), 'review includes the session-start hook');
    }
    assert(!review.includes('Skill'), 'review omits the retired skill');
    const actionBox = await confirm.boundingBox();
    assert(
      actionBox && actionBox.y + actionBox.height <= viewport.height,
      'the setup action remains visible beyond the scrollable file list',
    );
    for (const name of ['Claude Code', 'Codex', 'Cursor', 'OpenCode'])
      assert(
        await dialog.getByRole('heading', { name, exact: true }).isVisible(),
        `review groups ${name}`,
      );
    const shownPaths = await dialog
      .locator('.agent-setup-path [aria-hidden="true"]')
      .allTextContents();
    const settingsBackup = `Backup: ${short(settings)}.conduit-backup`;
    assert(
      shownPaths.filter((line) => line === settingsBackup).length === 1,
      'the shared settings file has one backup line',
    );
    const screenReaderPaths = await dialog.locator('.agent-setup-path .sr-only').allTextContents();
    for (const file of [mcp, codexMcp]) {
      assert(shownPaths.includes(short(file)), `review shows the shortened path for ${file}`);
      assert(screenReaderPaths.includes(file), `review exposes the absolute path for ${file}`);
    }
    assert(!existsSync(mcp) && !existsSync(codexMcp), 'review writes no config');
    await assertFocus(confirm, 'Set up is focused after pointer activation');
    await capture(app, page, '03-review');
    await page.keyboard.press('Enter');
    await dialog.getByText('Set up 4 agent CLIs. Start a new agent session to use it.').waitFor();
    await capture(app, page, '04-done');
    await dialog.getByRole('button', { name: 'Close', exact: true }).click();
    for (const name of ['Claude Code', 'Codex', 'Cursor', 'OpenCode']) {
      await installRow(page, name)
        .getByRole('button', { name: `More actions for ${name}` })
        .waitFor();
    }
    for (const dir of [claudeDir, codexDir]) {
      assert(!existsSync(join(dir, 'skills')), 'setup does not create a skill directory');
    }
    assert(readFileSync(legacySkill, 'utf8') === legacySkillText, 'existing skill is preserved');
    assert(
      readFileSync(codexMcp, 'utf8').includes('[mcp_servers.conduit]'),
      'Codex MCP entry was written',
    );
    assert(
      JSON.parse(readFileSync(mcp, 'utf8')).mcpServers.conduit,
      'Claude MCP entry was written',
    );
    assert(
      JSON.parse(readFileSync(settings, 'utf8')).model === 'unchanged',
      'Claude setting preserved',
    );

    assert(
      JSON.parse(readFileSync(cursor, 'utf8')).mcpServers.conduit,
      'Cursor MCP entry was written',
    );
    assert(
      JSON.parse(readFileSync(opencode, 'utf8')).mcp.conduit,
      'OpenCode MCP entry was written',
    );

    unlinkSync(cursor);
    if (supportsHooks) {
      const codexConfig = JSON.parse(readFileSync(codexHooks, 'utf8'));
      assert(codexConfig.hooks.SessionStart.length === 1, 'Codex hook installed');
      codexConfig.hooks.SessionStart[0].hooks[0].timeout = 7;
      writeFileSync(codexHooks, JSON.stringify(codexConfig));
    }
    writeFileSync(
      opencode,
      JSON.stringify({ mcp: { conduit: { type: 'local', command: ['custom-mcp-server'] } } }),
    );
    await page.getByRole('button', { name: 'More agent setup actions' }).click();
    await page.getByRole('menuitem', { name: 'Check again' }).click();
    const codexRow = installRow(page, 'Codex');
    const cursorRow = installRow(page, 'Cursor');
    const openCodeRow = installRow(page, 'OpenCode');
    await codexRow
      .getByRole('button', {
        name: supportsHooks ? 'Update Conduit for Codex' : 'More actions for Codex',
      })
      .waitFor();
    await cursorRow.getByRole('button', { name: 'Set up Conduit for Cursor' }).waitFor();
    await openCodeRow.locator('[aria-label="needs attention"]').waitFor();
    await capture(app, page, '01-mixed-states');

    const codexExpander = codexRow.locator('.item-row__what');
    await codexExpander.click();
    const details = page.getByRole('complementary', { name: 'Codex', exact: true });
    await details.waitFor();
    assert(
      (await details.locator('.agent-setup-path [aria-hidden="true"]').allTextContents()).includes(
        short(codexMcp),
      ),
      'the side panel shows the shortened path',
    );
    assert(
      (await details.locator('.agent-setup-path .sr-only').allTextContents()).includes(codexMcp),
      'the side panel exposes the absolute path',
    );
    await capture(app, page, '02-open-panel');
    await page.keyboard.press('Escape');
    await details.waitFor({ state: 'detached' });
    await assertFocus(codexExpander, 'closing details returns focus to Codex');
    const menu = page.getByRole('menu');
    await codexExpander.click({ button: 'right' });
    await assertRowMenu(page, menu, codexRow);
    await page.keyboard.press('Escape');
    await menu.waitFor({ state: 'detached' });
    await codexExpander.press('Shift+F10');
    await assertRowMenu(page, menu, codexRow);
    await page.keyboard.press('Enter');
    const removeDialog = page.getByRole('alertdialog', { name: 'Remove', exact: true });
    await removeDialog.waitFor();
    await assertFocus(
      removeDialog.getByRole('button', { name: 'Cancel' }),
      'Remove starts on Cancel',
    );
    await page.keyboard.press('Escape');
    await removeDialog.waitFor({ state: 'detached' });

    await openCodeRow.locator('.item-row__what').click();
    const replace = page
      .getByRole('complementary', { name: 'OpenCode', exact: true })
      .getByRole('button', { name: 'Replace… — OpenCode MCP entry' });
    await replace.click();
    const replaceDialog = page.getByRole('alertdialog', { name: 'Replace', exact: true });
    await replaceDialog.waitFor();
    await assertFocus(
      replaceDialog.getByRole('button', { name: 'Cancel' }),
      'Replace starts on Cancel',
    );
    await page.keyboard.press('Escape');
    await replaceDialog.waitFor({ state: 'detached' });
    await assertFocus(replace, 'Escape returns focus to Replace');
    await page.keyboard.press('Escape');

    if (supportsHooks) {
      const hook = JSON.parse(readFileSync(settings, 'utf8')).hooks.SessionStart[0].hooks[0];
      const payload = JSON.stringify({
        hook_event_name: 'SessionStart',
        source: 'startup',
        session_id: 'conduit-e2e-agent-setup',
      });
      const stub = join(binDir, 'claude');
      writeFileSync(
        stub,
        `#!/bin/sh\nprintf '%s\\n' ${quote(payload)} | ( ${hook.command} ) > ${quote(output)}\n`,
      );
      chmodSync(stub, 0o755);
      await page.keyboard.press('Escape');
      await settingsGone(page);
      const session = await openSession(page, { path: homeDir });
      await typeLine(page, session, 'claude');
      const stdout = await pollUntil(
        () => existsSync(output) && readFileSync(output, 'utf8'),
        15_000,
      );
      assert(stdout, 'the installed hook printed context');
      const lines = stdout.trim().split('\n');
      assert(lines.length === 1, 'the installed hook printed exactly one block');
      const context = JSON.parse(lines[0]).hookSpecificOutput.additionalContext;
      assert(context.includes(`id ${session}`), 'the context identifies the actual session');
      log('Installed SessionStart hook printed exactly one block with a live terminal token');
    }
  },
  {
    userDataDir,
    env: {
      ...env,
      ...pathWith(binDir),
      CLAUDE_CONFIG_DIR: claudeDir,
      CODEX_HOME: codexDir,
      XDG_CONFIG_HOME: xdgDir,
      // The parent may itself be a Conduit pane with XDG already captured.
      CONDUIT_USER_XDG_CONFIG_HOME: xdgDir,
    },
  },
);
