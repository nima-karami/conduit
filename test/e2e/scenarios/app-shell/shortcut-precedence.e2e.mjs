/**
 * shortcut-precedence — app shortcuts are a FALLBACK of the terminal, not a hijack.
 * With the terminal focused, a registered app combo must reach the shell/TUI (NOT fire the app
 * action); only Ctrl+` still works, to move focus out of the terminal. With the terminal not
 * focused, the same combo fires normally. Real-app because it hinges on actual DOM focus + the
 * window key handlers, which the mock shell can't exercise.
 *
 * Uses the command palette (Mod+Shift+P) as the representative app combo — it renders `.palette`
 * and has no browser-default collision (unlike Ctrl+P → print). The precedence path is identical
 * for every app shortcut.
 */
import { openViaTree } from '../../goto-matrix.mjs';
import {
  assert,
  closeApp,
  e2ePlatformSupported,
  finishScenario,
  launchApp,
  makeLog,
  openSession,
} from '../../harness.mjs';
import { sampleProject } from '../../helpers/sample-project.mjs';

const project = sampleProject();

if (!e2ePlatformSupported()) {
  console.log('[shortcut-precedence] SKIP — suite does not run on this platform (macOS)');
  await finishScenario(0);
}

delete process.env.CONDUIT_E2E; // real, focusable window

const log = makeLog('shortcut-precedence');

let launched;
try {
  launched = await launchApp();
  const { app, page } = launched;

  const sid = await openSession(page, { path: project });
  log(`session ${sid}`);

  // Focus the ACTIVE terminal's key sink deterministically. The app starts with a second session
  // whose pane stays mounted but hidden, and focusing that textarea silently does nothing — which
  // once let Alt+Left pass here only because it navigated to the other session's terminal.
  const activeTerminal = page.locator('.termhost:visible .xterm-helper-textarea').first();
  await activeTerminal.waitFor({ state: 'attached', timeout: 20000 });
  await page.locator('.termhost:visible .termpane').first().click();
  assert(
    (await activeTerminal.getAttribute('aria-description')) ===
      'Press Ctrl + ` to leave the terminal.',
    'the focused terminal should announce the configured exit shortcut',
  );
  const inTerm = await page.evaluate(() =>
    document.activeElement?.classList.contains('xterm-helper-textarea'),
  );
  assert(inTerm, 'the terminal textarea should be focused');
  log('terminal focused ✓');

  // 1) An app combo while the terminal is focused must NOT fire (the key goes to the shell/TUI).
  await page.keyboard.press('Control+Shift+P');
  await page.waitForTimeout(400);
  const openedWhileTerm = await page.locator('.palette').count();
  assert(
    openedWhileTerm === 0,
    'app shortcut must NOT hijack the terminal — the palette should stay closed',
  );
  log('PASS: Mod+Shift+P did not fire while the terminal was focused ✓');

  // 2) Ctrl+` is the reserved escape — focus leaves the terminal.
  await page.keyboard.press('Control+Backquote');
  const terminalTab = page.locator('.tabbar > button.tab[aria-pressed="true"]:visible');
  const bounds = await terminalTab.boundingBox();
  const viewport =
    page.viewportSize() ??
    (await page.evaluate(() => ({
      width: window.innerWidth,
      height: window.innerHeight,
    })));
  assert(
    bounds &&
      bounds.width > 0 &&
      bounds.height > 0 &&
      bounds.x >= 0 &&
      bounds.y >= 0 &&
      bounds.x < viewport.width &&
      bounds.y < viewport.height,
    'the terminal tab button should be visible on screen',
  );
  assert(
    await terminalTab.evaluate(
      (el) => document.activeElement === el && el.matches(':focus-visible'),
    ),
    'Ctrl+Backquote must visibly focus the active terminal tab button',
  );
  await page.keyboard.press('Tab');
  assert(
    await terminalTab.evaluate(
      (el) =>
        document.activeElement !== el &&
        document.activeElement !== document.body &&
        !document.activeElement?.classList.contains('xterm-helper-textarea'),
    ),
    'Tab from the terminal tab button should continue through the app',
  );
  await page.keyboard.press('Control+Backquote');
  assert(
    await activeTerminal.evaluate((el) => document.activeElement === el),
    'Ctrl+Backquote should return focus to the terminal',
  );
  await terminalTab.evaluate((el) => {
    el.disabled = true;
  });
  await page.keyboard.press('Control+Backquote');
  assert(
    await page.evaluate(() => document.activeElement === document.body),
    'Ctrl+Backquote must release the terminal when no app target accepts focus',
  );
  await terminalTab.evaluate((el) => {
    el.disabled = false;
  });
  log('PASS: Ctrl+Backquote lands on a visible app control and returns to the terminal');

  // 3) With the terminal no longer focused, the same combo fires normally.
  await page.keyboard.press('Control+Shift+P');
  await page.locator('.palette').first().waitFor({ state: 'visible', timeout: 5000 });
  log('PASS: the same combo opens the palette when the terminal is not focused ✓');
  await page.keyboard.press('Escape');

  // 4) Alt+Arrow (navBack/navForward) must NOT hijack the terminal either — they take the same
  // fallback path as any registry shortcut. History has to exist first, or a fired navBack would
  // have nowhere to go and the check could not fail: open two files, return to the Terminal tab,
  // and confirm Back is live before pressing. A fired navBack would land on a doc tab and blur
  // the terminal; a stray browser-back would blank the app.
  await openViaTree(page, project, ['README.md']);
  await openViaTree(page, project, ['package.json']);
  await page.locator('.tabbar > button.tab:not([role="tab"])').first().click();
  await page.waitForFunction(
    () => !document.querySelector('.tabbar [role="tab"].tab--active'),
    null,
    {
      timeout: 5000,
    },
  );
  const backEnabled = await page.evaluate(
    () => document.querySelector('button[title="Back"]')?.disabled === false,
  );
  assert(backEnabled, 'Back should be enabled once two files were opened');
  await activeTerminal.focus();
  assert(
    await page.evaluate(() => document.activeElement?.classList.contains('xterm-helper-textarea')),
    'the terminal textarea should be focused again before Alt+Arrow',
  );
  await page.keyboard.press('Alt+ArrowLeft');
  await page.keyboard.press('Alt+ArrowRight');
  await page.waitForTimeout(500);
  const stillInTerm = await page.evaluate(() =>
    document.activeElement?.classList.contains('xterm-helper-textarea'),
  );
  assert(stillInTerm, 'Alt+Arrow must not hijack the terminal — focus should stay in it');
  const docActivated = await page.evaluate(
    () => !!document.querySelector('.tabbar [role="tab"].tab--active'),
  );
  assert(!docActivated, 'Alt+Arrow in the terminal must not navigate to a doc tab');
  const sessionAlive = await page.evaluate(
    (id) => (window.__sessions || []).some((s) => s.id === id),
    sid,
  );
  assert(
    sessionAlive,
    'the app should be intact after Alt+Arrow in the terminal (no browser-back)',
  );
  log('PASS: Alt+Arrow passed through the terminal without hijacking ✓');

  await page.getByRole('tab', { name: /package\.json/ }).click();
  await page.locator('.editor-group[data-group="1"] .tabbar__split').click();
  const otherEditor = page.locator('.editor-group[data-group="2"] .monaco-editor');
  await otherEditor.waitFor({ state: 'visible' });
  await page.locator('.tabbar > button.tab[data-tabid="__terminal__"]').click();
  await page.locator('.termhost:visible .termpane').first().click();
  await page.keyboard.press('Control+Backquote');
  assert(
    await otherEditor.evaluate((el) => el.contains(document.activeElement)),
    'Ctrl+Backquote should prefer the visible editor in the other group',
  );

  log('all assertions passed ✓');
  await closeApp(app, page);
} catch (err) {
  console.error('[shortcut-precedence] FAIL', err);
  if (launched) await closeApp(launched.app, launched.page).catch(() => {});
  await finishScenario(1);
}
