import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  assert,
  captureHiddenWindow,
  openAccountSettings,
  openSession,
  runCommand,
  runScenario,
} from '../../harness.mjs';
import {
  activeSessionId,
  makeNavFixture,
  openViaTree,
  selectSession,
  waitActive,
} from '../../helpers/nav-history-fixture.mjs';

runScenario(
  'workspace-navigation',
  async ({ app, page }) => {
    const root = makeNavFixture();
    const first = await openSession(page, { path: root });
    const second = await openSession(page, { path: makeNavFixture() });
    const capture = async (file) => {
      const captures = process.env.CONDUIT_NAV_CAPTURES;
      if (!captures) return;
      await page.evaluate(async () => {
        for (const animation of document.getAnimations()) {
          if (Number.isFinite(animation.effect?.getComputedTiming().endTime)) animation.finish();
        }
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      });
      const image = await captureHiddenWindow(app);
      assert(image, `capture ${file}`);
      writeFileSync(join(captures, file), Buffer.from(image, 'base64'));
    };

    await selectSession(page, first);
    for (const name of ['a.ts', 'b.ts']) {
      await openViaTree(page, root, [name]);
      assert(await waitActive(page, name), `open ${name}`);
    }
    await page.keyboard.press('Control+p');
    const selection = page.locator('.palette__row[data-active="true"]');
    await selection.getByText('b.ts', { exact: true }).waitFor({ state: 'visible' });
    await page.keyboard.press('Control+p');
    await selection.getByText('a.ts', { exact: true }).waitFor({ state: 'visible' });
    assert(await selection.boundingBox(), 'selected recent is on screen');
    await page.keyboard.press('Enter');
    assert(await waitActive(page, 'a.ts'), 'Quick Open opens the selected recent');
    await page.keyboard.press('Control+2');
    assert(await waitActive(page, 'b.ts'), 'Go to tab 2 activates the second editor');
    await page.keyboard.press('Control+Shift+Tab');
    assert(await waitActive(page, 'a.ts'), 'Previous tab selects the prior editor');

    await selectSession(page, second);
    await selectSession(page, first);
    await page.keyboard.press('Control+Shift+p');
    await page.keyboard.type('session');
    for (const label of [
      'Next session',
      'Previous session',
      'Switch to last session',
      'Focus sessions',
    ]) {
      const row = page.locator('.palette__title').getByText(label, { exact: true });
      assert(await row.isVisible(), `${label} appears in the command palette`);
      assert(await row.boundingBox(), `${label} has a rendered row`);
    }
    await capture('workspace-navigation-palette.png');
    await page.keyboard.press('Control+a');
    await page.keyboard.type('>focus');
    for (const label of ['Focus editor', 'Focus sessions', 'Toggle terminal focus']) {
      await page
        .locator('.palette__title')
        .getByText(label, { exact: true })
        .waitFor({ state: 'visible' });
    }
    await capture('workspace-focus-palette.png');
    await page.keyboard.press('Escape');

    await runCommand(page, 'Next session');
    assert(
      (await activeSessionId(page)) === second,
      'Next session selects the other fixture session',
    );
    await runCommand(page, 'Previous session');
    assert(
      (await activeSessionId(page)) === first,
      'Previous session returns to the first fixture',
    );
    await runCommand(page, 'Switch to last session');
    assert(
      (await activeSessionId(page)) === second,
      'Switch to last session selects the recent session',
    );
    await runCommand(page, 'Switch to last session');
    assert((await activeSessionId(page)) === first, 'Switch to last session toggles back');

    await page.keyboard.press('Control+b');
    await page.locator('.sidebar').waitFor({ state: 'detached' });
    await runCommand(page, 'Focus sessions');
    await page.locator('.sessbar__filter:focus').first().waitFor({ timeout: 5000 });
    await runCommand(page, 'Focus editor');
    await page
      .locator('.monaco-editor :focus')
      .first()
      .waitFor({ state: 'attached', timeout: 5000 });
    await runCommand(page, 'Toggle terminal focus');
    await page
      .locator('.xterm textarea:focus')
      .first()
      .waitFor({ state: 'attached', timeout: 5000 });
    // With the Terminal tab covering the editor, the exit lands on that tab button (CON-118);
    // Focus editor is the route back into the editor.
    await page.keyboard.press('Control+Backquote');
    await page
      .locator('button[data-tabid="__terminal__"]:focus')
      .first()
      .waitFor({ timeout: 5000 });
    await runCommand(page, 'Focus editor');
    await page
      .locator('.monaco-editor :focus')
      .first()
      .waitFor({ state: 'attached', timeout: 5000 });

    await openAccountSettings(page);
    await page.locator('.settings__navitem', { hasText: 'Shortcuts' }).click();
    const row = page.locator('.shortcuts__row', {
      has: page.getByText('Next session', { exact: true }),
    });
    await row.scrollIntoViewIfNeeded();
    assert(
      await row.getByText('Unassigned', { exact: true }).isVisible(),
      'Next session is initially unassigned',
    );
    await capture('workspace-navigation-shortcuts.png');
    const focusRow = page.locator('.shortcuts__row', {
      has: page.getByText('Focus editor', { exact: true }),
    });
    await focusRow.scrollIntoViewIfNeeded();
    assert(
      await focusRow.getByText('Unassigned', { exact: true }).isVisible(),
      'Focus editor is initially unassigned',
    );
    await capture('workspace-focus-shortcuts.png');
    await row.getByRole('button', { name: 'Record shortcut for Next session' }).click();
    await page.keyboard.press('Alt+F8');
    await row.locator('kbd').filter({ hasText: 'F8' }).waitFor({ state: 'visible' });
    await page.keyboard.press('Escape');
    await page.locator('.settings-page').first().waitFor({ state: 'detached' });
    await page.keyboard.press('Alt+F8');
    assert((await activeSessionId(page)) === second, 'recorded shortcut activates Next session');
    await runCommand(page, 'Close active session');
    await page.locator(`.session[data-sessionid="${second}"]`).waitFor({ state: 'detached' });
    await runCommand(page, 'Switch to last session');
    assert((await activeSessionId(page)) === first, 'session recall skips the closed session');
  },
  { openFolder: false },
);
