import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fakeAgentProfile, openFake, records, tapMcp, until } from './conduit-mcp-helpers.mjs';
import { assert, defaultShellAgent, fixtureMkdtemp, runScenario } from './harness.mjs';

async function openDeferredTerminal(page) {
  const path = mkdtempSync(join(tmpdir(), 'conduit-start-focus-'));
  const name = path.split(/[\\/]/).at(-1);
  // The first fit waits for layout, so the test can release startup after the focus is set.
  const hold = await page.addStyleTag({ content: '.termpane { display: none; }' });
  await page.evaluate(
    ({ path, agentId }) => window.agentDeck.post({ type: 'openRepo', path, agentId }),
    { path: path.replaceAll('\\', '/'), agentId: defaultShellAgent() },
  );
  const terminal = await page.waitForFunction(
    (name) => {
      const session = window.__sessions.find((s) => s.home.split(/[\\/]/).at(-1) === name);
      return window.__terms[session?.id]?.textarea ? session.id : null;
    },
    name,
    { timeout: 20000 },
  );
  const id = await terminal.jsonValue();
  assert(
    await page.evaluate((id) => window.__terms[id].element.offsetWidth === 0, id),
    'The new terminal must have no layout before startup is released',
  );
  return { id, release: () => hold.evaluate((el) => el.remove()) };
}

async function waitForShell(page, id) {
  await page.waitForFunction((id) => window.__capBy[id]?.length > 0, id, { timeout: 20000 });
}

async function typeShellMarker(page, id, marker) {
  await page.keyboard.type(`echo ${marker}`);
  await page.keyboard.press('Enter');
  await page.waitForFunction(
    ({ id, marker }) => {
      const buffer = window.__terms[id]?.buffer.active;
      if (!buffer) return false;
      for (let i = buffer.length - 1; i >= 0; i--) {
        if (buffer.getLine(i)?.translateToString(true) === marker) return true;
      }
      return false;
    },
    { id, marker },
    { timeout: 10000 },
  );
}

async function startShellFromDialog(page) {
  const before = await page.evaluate(() => window.__sessions.map((session) => session.id));
  await page.locator('button[aria-label="New agent"]').first().click();
  const dialog = page.locator('.modal.ns');
  await dialog.getByRole('radio', { name: 'Shell', exact: true }).click();
  await dialog.getByRole('button', { name: 'Start session', exact: true }).click();
  await dialog.waitFor({ state: 'detached' });
  const started = await page.waitForFunction(
    (before) => window.__sessions.find((session) => !before.includes(session.id))?.id,
    before,
    { timeout: 20000 },
  );
  const id = await started.jsonValue();
  await waitForShell(page, id);
  return id;
}

async function checkSidebarRelaunchFocus(page) {
  // Exited shell sessions are closed automatically, so use an agent with a persistent row.
  const { sessionId: id } = await openFake(page, fixtureMkdtemp('conduit-relaunch-focus-'));
  const pid = records(id, 'READY').at(-1).pid;
  await page.keyboard.type('quit');
  await page.keyboard.press('Enter');
  await page.waitForFunction(
    (id) => window.__sessions.find((session) => session.id === id)?.status === 'exited',
    id,
    { timeout: 20000 },
  );
  const row = page.locator(`[data-agent-tree] .session[data-sessionid="${id}"]`);
  if (!(await row.isVisible())) {
    await page.locator('[data-agent-tree] button[data-agent-group="stopped"]').click();
  }
  await row.click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Relaunch', exact: true }).click();
  assert(
    await until(() => records(id, 'READY').some((entry) => entry.pid !== pid), 20000),
    'The relaunched agent must be ready',
  );
  await page.keyboard.type('relaunch-focus-ok');
  await page.keyboard.press('Enter');
  assert(
    await until(
      () => records(id, 'INPUT').some((entry) => entry.line === 'relaunch-focus-ok'),
      5000,
    ),
    'Typing after sidebar Relaunch must reach the relaunched agent',
  );
}

runScenario(
  'terminal-start-focus',
  async ({ page, log }) => {
    await tapMcp(page);
    await page.evaluate(() => {
      window.__terms = {};
    });

    const normal = await openDeferredTerminal(page);
    await page.evaluate(() => document.activeElement.blur());
    assert(await page.evaluate(() => document.activeElement === document.body), 'Body owns focus');
    await normal.release();
    await waitForShell(page, normal.id);
    assert(
      await page.evaluate(
        (id) => document.activeElement === window.__terms[id].textarea,
        normal.id,
      ),
      'Terminal should take focus when the body owns it',
    );
    log('Terminal acquired unclaimed focus');

    const started = await startShellFromDialog(page);
    await typeShellMarker(page, started, 'focus-ok');
    log('New session accepted typing after Start');

    await checkSidebarRelaunchFocus(page);
    log('Sidebar Relaunch accepted typing');

    const delayed = await openDeferredTerminal(page);
    await page.locator('.session-bar__schedule:visible').click();
    const input = page.locator('.tmdlg__input');
    await input.click();
    assert(await input.evaluate((el) => el === document.activeElement), 'Dialog input owns focus');
    await page.evaluate((id) => {
      window.__startFocusInput = [];
      window.__terms[id].onData((data) => window.__startFocusInput.push(data));
    }, delayed.id);
    await page.keyboard.press('End');
    const initial = await input.inputValue();
    await page.keyboard.type('a');

    assert((await input.inputValue()) === `${initial}a`, 'First key should reach the dialog');
    await delayed.release();
    await waitForShell(page, delayed.id);
    await page.keyboard.type('bcdef');

    const received = await page.evaluate(() => ({
      focus: document.activeElement?.className,
      terminalInput: window.__startFocusInput.join(''),
    }));
    const value = await input.inputValue();
    // xterm's _reportFocus answers DECSET 1004 with the terminal's current focus state.
    const reportedFocusIn = received.terminalInput.includes('\x1b[I');
    const remainingInput = received.terminalInput.replaceAll('\x1b[O', '');
    assert(
      received.focus === 'tmdlg__input' &&
        value === `${initial}abcdef` &&
        !reportedFocusIn &&
        remainingInput === '',
      `Expected dialog focus, full text, and zero terminal input. Observed ${JSON.stringify({
        ...received,
        value,
      })}`,
    );
    log('Dialog kept focus and received all keystrokes without sending input to the terminal');
  },
  { userDataDir: fakeAgentProfile('terminal-start-focus'), openFolder: false },
);
