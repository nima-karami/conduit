import assert from 'node:assert/strict';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { finishScenario, phase, pollUntil, showRightView } from '../../harness.mjs';
import { showAgents } from '../../helpers/dashboard.mjs';
import { ECHO_AGENT } from '../../helpers/net-helpers.mjs';
import { drop, title } from '../../helpers/remote-terminal-drop.mjs';
import { twoEngineDirectory } from '../../helpers/two-engines.mjs';
import { webAccount, webCloud } from '../../helpers/web-account.mjs';

async function paste({ cloud, peer, directory, bName }) {
  const folder = 'folder for terminal';
  const file = 'notes for terminal.txt';
  mkdirSync(join(peer.work, folder));
  writeFileSync(join(peer.work, file), 'from the Files panel');
  writeFileSync(join(peer.work, 'go.mod'), 'module terminalpreview\n');
  writeFileSync(join(peer.work, 'main.go'), 'package terminalpreview\n');
  const { sessionId } = await peer.c2.call('sessions.create', {
    agentId: ECHO_AGENT,
    home: peer.work,
    name: title,
  });
  assert((await peer.c2.call('sessions.start', { sessionId })).ok);
  assert(
    await pollUntil(
      async () => (await directory()).sessions.some((row) => row.session === sessionId),
      30000,
    ),
  );
  let browser;
  await webAccount(
    'remote-image-paste-browser',
    async ({ page: web, login }) => {
      await login();
      await showAgents(web);
      browser = await drop(web, 'Browser');

      phase('Drag a file and folder from the second Engine Files panel');
      await showRightView(web, 'files');
      const pane = web.locator('.termpane:visible .xterm').first();
      for (const name of [file, folder]) {
        const source = web.locator('.filerow__name').filter({ hasText: name });
        await source.dragTo(pane);
        await web.waitForFunction(
          (expected) =>
            Object.values(window.__terms).some((term) => {
              const buffer = term.buffer.active;
              return Array.from(
                { length: buffer.length },
                (_, i) => buffer.getLine(i)?.translateToString(true) ?? '',
              )
                .join('')
                .includes(expected);
            }),
          // The terminal drop quotes a path with spaces as this computer's shells read it.
          process.platform === 'win32'
            ? `"${join(peer.work, name)}"`
            : `'${join(peer.work, name)}'`,
        );
      }

      phase('The owner’s palette names the second Engine');
      await web.getByRole('button', { name: /Search sessions, agents, files/i }).click();
      const palette = web.locator('.palette__input');
      await palette.fill('>Workspace Trust');
      await web.getByText('Manage Workspace Trust on ' + bName, { exact: true }).waitFor();
      // The first Escape empties the field, the second closes.
      await web.keyboard.press('Escape');
      await web.keyboard.press('Escape');
      await web.locator('.filerow__name').filter({ hasText: 'main.go' }).click();
      await web
        .locator('.monaco-editor .view-lines')
        .getByText('package terminalpreview')
        .waitFor();
      const restart = web.getByText('Restart Go language server on ' + bName, { exact: true });
      assert(
        await pollUntil(async () => {
          await web.getByRole('button', { name: /Search sessions, agents, files/i }).click();
          await palette.fill('>Restart Go language server');
          const shown = await restart.waitFor({ timeout: 2000 }).then(
            () => true,
            () => false,
          );
          // The first Escape empties the field, the second closes.
          await web.keyboard.press('Escape');
          await web.keyboard.press('Escape');
          await palette.waitFor({ state: 'hidden' });
          return shown;
        }, 15000),
        'Restart did not name the remote machine in the palette',
      );
    },
    cloud,
  );
  await peer.c2.call('sessions.remove', { sessionId });
  assert(
    await pollUntil(() => browser?.every((path) => !existsSync(path)), 15000),
    'Staged files survived session removal',
  );
}

let code = 0;
try {
  await twoEngineDirectory('remote-image-paste-browser', paste, { createCloud: webCloud });
} catch (error) {
  console.error(error);
  code = 1;
}
await finishScenario(code);
