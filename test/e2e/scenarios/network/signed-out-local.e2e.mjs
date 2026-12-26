import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  finishScenario,
  launchApp,
  logicalLines,
  openSession,
  phase,
  pollUntil,
  profileDir,
} from '../../harness.mjs';
import { isolatedHome } from '../../helpers/conduit-mcp-helpers.mjs';

const userDataDir = profileDir('signed-out-local');
const { env } = isolatedHome(userDataDir);
const home = join(userDataDir, 'local-work');
mkdirSync(home, { recursive: true });
const agentId = 'signed-out-echo';
writeFileSync(
  join(userDataDir, 'agents.json'),
  JSON.stringify([
    {
      id: agentId,
      label: 'Local echo',
      command: process.execPath,
      args: [
        '-e',
        "process.stdin.resume(); process.stdout.write('LOCAL-READY\\n'); process.stdin.on('data', chunk => process.stdout.write('LOCAL-ECHO:' + chunk.toString().trim() + '\\n'));",
      ],
      icon: 'terminal',
      color: 'green',
      cwdStrategy: 'workspaceFolder',
    },
  ]),
);

let launched;
let code = 0;
try {
  launched = await launchApp({
    userDataDir,
    env: { ...env, CONDUIT_E2E: '1', CONDUIT_CLOUD_ORIGIN: 'http://127.0.0.1:1' },
    openFolder: false,
  });
  const { page } = launched;
  const status = () => page.evaluate(() => window.agentDeck.network.invoke({ op: 'status' }));
  assert.equal((await status()).value.state, 'signed-out');
  phase('open and control a local terminal while signed out');
  await page.evaluate(() => {
    window.__terms = {};
  });
  const session = await openSession(page, { path: home, agentId });
  const terminal = page.locator('.termpane:visible .xterm');
  await terminal.click();
  await page.keyboard.insertText('offline desktop input');
  await page.keyboard.press('Enter');
  assert(
    await pollUntil(
      async () =>
        (await logicalLines(page, session))?.some((line) =>
          line.includes('LOCAL-ECHO:offline desktop input'),
        ),
      15000,
    ),
    'The local process did not receive the terminal input.',
  );
  assert.equal((await status()).value.state, 'signed-out');
} catch (error) {
  console.error(error);
  code = 1;
} finally {
  await launched?.cleanup();
}
await finishScenario(code);
