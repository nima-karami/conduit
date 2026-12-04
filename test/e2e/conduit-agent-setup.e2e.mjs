import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  installRow,
  isolatedHome,
  openMcpSettings,
  pathWith,
  tapMcp,
} from './conduit-mcp-helpers.mjs';
import { assert, openSession, pollUntil, profileDir, runScenario, typeLine } from './harness.mjs';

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
const skill = join(codexDir, 'skills', 'conduit', 'SKILL.md');
const quote = (text) => `'${text.replaceAll("'", "'\\''")}'`;

mkdirSync(claudeDir, { recursive: true });
mkdirSync(codexDir);
mkdirSync(binDir);
mkdirSync(join(homeDir, '.cursor'));
mkdirSync(join(xdgDir, 'opencode'), { recursive: true });
writeFileSync(settings, JSON.stringify({ model: 'unchanged' }));

await runScenario(
  'conduit-agent-setup',
  async ({ page, log }) => {
    await tapMcp(page);
    await openMcpSettings(page);
    const group = page.getByRole('region', { name: 'Agent setup' });
    const setup = group.getByRole('button', { name: 'Set up all', exact: true });
    await setup.click();
    const dialog = page.getByRole('dialog', { name: 'Review agent setup' });
    const confirm = dialog.getByRole('button', { name: 'Set up', exact: true });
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
    for (const required of [mcp, skill, 'will add', 'Backup:', 'Claude Code', 'Codex', '/hooks'])
      assert(review.includes(required), `review contains ${required}`);
    assert(!existsSync(mcp) && !existsSync(skill), 'review writes no config');
    await page.waitForFunction(() => document.activeElement?.textContent === 'Set up');
    await page.keyboard.press('Enter');
    await dialog.getByText('Set up 4 agent CLIs. Start a new agent session to use it.').waitFor();
    await dialog.getByRole('button', { name: 'Close', exact: true }).click();
    for (const name of ['Claude Code', 'Codex', 'Cursor', 'OpenCode']) {
      await installRow(page, name)
        .locator('.mcp-install-row__head')
        .getByText('Up to date', { exact: false })
        .waitFor();
    }
    assert(
      readFileSync(skill, 'utf8').includes('mcp__conduit__read_guide'),
      'Codex skill points to guide',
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

    if (process.platform !== 'win32') {
      const hook = JSON.parse(readFileSync(settings, 'utf8')).hooks.SessionStart[0].hooks[0];
      assert(
        JSON.parse(readFileSync(codexHooks, 'utf8')).hooks.SessionStart.length === 1,
        'Codex hook installed',
      );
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
      await page.locator('.settings-page').waitFor({ state: 'detached' });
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
