import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { assert, defaultShellAgent, runScenario, tapBridge } from './harness.mjs';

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

runScenario(
  'terminal-start-focus',
  async ({ page, log }) => {
    await tapBridge(page);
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
  { openFolder: false },
);
