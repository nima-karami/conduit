import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { finishScenario, logicalLines, phase, pollUntil } from '../../harness.mjs';
import { pathWith } from '../../helpers/conduit-mcp-helpers.mjs';
import { openMachine, runningAgent } from '../../helpers/dashboard.mjs';
import { ECHO_AGENT } from '../../helpers/net-helpers.mjs';
import { observeTerminals, withSharedMachine } from '../../helpers/people.mjs';
import { visibleBox } from '../../helpers/visible-box.mjs';

let standIn;
function prepareHome(home, env) {
  const bin = join(home, '.local', 'bin');
  mkdirSync(bin, { recursive: true });
  standIn = join(bin, process.platform === 'win32' ? 'codex.cmd' : 'codex');
  if (process.platform === 'win32')
    writeFileSync(
      standIn,
      [
        '@echo off',
        'if "%*"=="--version" (echo codex 0.94.17& exit /b 0)',
        'if "%*"=="login status" (echo Not logged in& exit /b 0)',
        'if "%*"=="login --device-auth" (echo stand-in signed in& exit /b 0)',
        'exit /b 1',
        '',
      ].join('\r\n'),
    );
  else
    writeFileSync(
      standIn,
      `#!/bin/sh
case "$*" in
  "--version") echo 'codex 0.94.17' ;;
  "login status") echo 'Not logged in' ;;
  *) exit 1 ;;
esac
`,
      { mode: 0o700 },
    );
  // On Windows this folder stays off PATH, as after an install the running engine never heard of:
  // the engine has to search it, and the setup terminal has to find the program by name.
  if (process.platform !== 'win32') Object.assign(env, pathWith(bin));
}
// The second computer says what it searched and why it gave up; only its own log has that.
function printProgramLog(peer) {
  const log = readFileSync(join(peer.userData, 'server.log'), 'utf8').split('\n');
  console.error(log.filter((line) => line.includes('agent programs')).join('\n'));
}
async function privacy({ guest, card, peer, remote, bName, page }) {
  await observeTerminals(page, guest.page);
  const expected = [];
  await card.locator('.machine-row__title').click();
  const theirs = guest.page.locator('.machine-page');
  await theirs.waitFor();
  async function shared(name) {
    const { sessionId } = await peer.c2.call('sessions.create', {
      agentId: ECHO_AGENT,
      home: peer.work,
      name,
    });
    assert((await peer.c2.call('sessions.start', { sessionId })).ok);
    expected.push(sessionId);
    await visibleBox(guest.page, runningAgent(guest.page, name), name);
  }
  async function checkGuest() {
    const data = await guest.directory();
    assert(data.machines.some((m) => m.id === remote && m.access === 'view'));
    assert.deepEqual(
      new Set(data.sessions.filter((s) => s.machine === remote).map((s) => s.session)),
      new Set(expected),
    );
    assert.equal(await theirs.locator('.agent-row').count(), expected.length);
  }
  phase('verify the guest can see a normal terminal before setup');
  await shared('Before setup');
  await checkGuest();
  const observed = await theirs.evaluateHandle((element) => {
    const titles = new Set();
    const scan = () => {
      for (const title of element.querySelectorAll('.agent-row__title'))
        titles.add(title.getAttribute('title'));
    };
    scan();
    const observer = new MutationObserver(scan);
    observer.observe(element, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['title'],
    });
    return { observer, titles, element };
  });
  await page
    .getByRole('navigation', { name: 'Dashboard' })
    .getByRole('button', { name: /^Machines\b/ })
    .click();
  await openMachine(page, bName);
  const program = page.locator('.machine__program').filter({ hasText: 'Codex' });
  await visibleBox(
    page,
    program.getByText('0.94.17', { exact: true }),
    'Isolated signed-out program',
  ).catch((error) => {
    printProgramLog(peer);
    console.error(`stand-in present: ${existsSync(standIn)}`);
    throw error;
  });
  phase('open Sign in on the owner side and leave the command unsubmitted');
  await program.getByRole('button', { name: 'Sign in', exact: true }).click();
  // A refusal's toast is gone before the wait for the terminal ends, so it is watched for too.
  const toast = page.locator('.toast--error').first();
  const refusal = toast.waitFor().then(
    async () => {
      throw Error(`Sign in was refused: ${await toast.innerText()}`);
    },
    () => new Promise(() => {}),
  );
  const terminal = visibleBox(
    page,
    page.locator('.terminal-grid-scroll:visible').filter({ has: page.locator('.xterm') }),
    'Owner setup terminal',
  );
  await Promise.race([terminal, refusal]).catch((error) => {
    printProgramLog(peer);
    throw error;
  });
  const id = await pollUntil(async () => {
    const keys = await page.evaluate(() => Object.keys(window.__terms ?? {}));
    return keys.find(
      (key) =>
        key.startsWith(`machine:${remote}:`) &&
        !expected.includes(key.slice(key.lastIndexOf(':') + 1)),
    );
  }, 15000);
  assert(id, 'Setup should open on the second machine');
  const command = process.platform === 'win32' ? 'codex.cmd login' : 'codex login';
  const shows = async (text) => (await logicalLines(page, id))?.some((line) => line.includes(text));
  const hasCommand = () => shows(command);
  assert(await pollUntil(hasCommand, 15000), 'Missing sign-in command');
  await checkGuest();
  phase('verify a later session reaches the guest while setup stays private');
  await shared('After setup');
  await checkGuest();
  const shown = await observed.evaluate(({ observer, titles, element }) => {
    observer.disconnect();
    return { connected: element.isConnected, titles: [...titles].sort() };
  });
  await observed.dispose();
  assert.deepEqual(shown, { connected: true, titles: ['After setup', 'Before setup'] });
  assert.equal(await logicalLines(guest.page, id), null);
  assert(await hasCommand(), 'Setup terminal should still be open');
  assert(
    !(await page.getByText('Something went wrong', { exact: true }).isVisible()),
    'Owner setup showed an error dialog',
  );
  // Only here: elsewhere a login shell can reorder PATH and run a real Codex.
  if (process.platform !== 'win32') return;
  phase('the setup terminal runs the program the install would have left');
  await page.locator('.terminal-grid-scroll:visible .xterm').click();
  await page.keyboard.press('Enter');
  assert(
    await pollUntil(() => shows('stand-in signed in'), 15000),
    'The setup terminal did not find the program',
  );
}
let code = 0;
try {
  await withSharedMachine('setup-terminal-private', privacy, { prepareHome });
} catch (error) {
  console.error(error);
  code = 1;
}
await finishScenario(code);
