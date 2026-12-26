import { readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  assert,
  captureHiddenWindow,
  leaveTerminalFocus,
  openSession,
  runCommand,
  runScenario,
} from '../../harness.mjs';
import {
  activeSessionId,
  clickLine,
  cursorLine,
  lineVisible,
  makeNavFixture,
  openViaTree,
  selectSession,
  waitActive,
  waitCursor,
} from '../../helpers/nav-history-fixture.mjs';
import { assertMenuGroups, REVEAL } from '../../menu-groups.mjs';

runScenario('reopen-closed-tabs', async ({ app, page }) => {
  const root = makeNavFixture();
  const s1 = await openSession(page, { path: root });
  const secondRoot = makeNavFixture(['survivor.ts']);
  const s2 = await openSession(page, { path: secondRoot });
  // Returning here restores an open editor, so the global shortcut must work without terminal focus.
  await openViaTree(page, secondRoot, ['survivor.ts']);
  assert(await waitActive(page, 'survivor.ts'), 'the other session has an editor to restore');
  const tab = (title) => page.locator('.tabbar [role="tab"]').filter({ hasText: title }).first();
  const open = async (name) => {
    await openViaTree(page, root, [name]);
    assert(await waitActive(page, name), `expected active ${name}`);
  };
  const close = async (name) => {
    await tab(name).locator('.tab__close').click();
    await tab(name).waitFor({ state: 'detached' });
  };
  await selectSession(page, s1);
  await open('a.ts');
  await tab('a.ts').click({ button: 'middle' });
  await tab('a.ts').waitFor({ state: 'detached' });
  await page.keyboard.press('Control+Shift+t');
  assert(await waitActive(page, 'a.ts'), 'reopen restores a tab closed with the middle button');
  // The close target is 24px: a press just past the 16px box still closes.
  await tab('a.ts').hover();
  const glyph = await tab('a.ts').locator('.tab__close').boundingBox();
  await page.mouse.click(glyph.x + glyph.width + 3, glyph.y + glyph.height / 2);
  await tab('a.ts').waitFor({ state: 'detached' });
  await page.keyboard.press('Control+Shift+t');
  assert(await waitActive(page, 'a.ts'), 'reopen restores a tab closed at the target edge');
  await tab('a.ts').focus();
  await page.keyboard.press('Delete');
  await tab('a.ts').waitFor({ state: 'detached' });
  await page.keyboard.press('Control+Shift+t');
  assert(await waitActive(page, 'a.ts'), 'reopen restores a tab closed with Delete');
  await open('b.ts');
  await open('c.ts');
  // A close by key lands on the neighbouring tab, so the next Delete closes that one.
  const focusedTab = (name) =>
    page.waitForFunction(
      (want) =>
        document.activeElement?.matches('[role="tab"]') &&
        document.activeElement.querySelector('span')?.textContent === want,
      name,
      { timeout: 5000 },
    );
  await tab('a.ts').focus();
  await page.keyboard.press('Delete');
  await tab('a.ts').waitFor({ state: 'detached' });
  await focusedTab('b.ts');
  await page.keyboard.press('Delete');
  await tab('b.ts').waitFor({ state: 'detached' });
  await focusedTab('c.ts');
  for (const name of ['b.ts', 'a.ts']) {
    await page.keyboard.press('Control+Shift+t');
    assert(await waitActive(page, name), `reopen restores ${name} after two Deletes`);
  }
  await open('c.ts');
  await page.waitForFunction(() =>
    window.monaco?.editor
      .getEditors()
      .some((editor) => editor.getModel()?.uri.path.endsWith('/c.ts')),
  );
  await clickLine(page, 8);
  await page.keyboard.press('Control+End');
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('End');
  await page.keyboard.press('Shift+Home');
  const selection = () =>
    page.evaluate(() => {
      const editor = window.monaco?.editor.getEditors().find((item) => item.hasTextFocus());
      return editor?.getSelection()?.toString();
    });
  const selectedBefore = await selection();
  const lineBefore = await cursorLine(page);
  await close('c.ts');
  await close('b.ts');
  await close('a.ts');
  await selectSession(page, s2);
  assert(await waitActive(page, 'survivor.ts'), 'selecting the other session restores its editor');
  await clickLine(page, 1);
  await leaveTerminalFocus(page, { selected: s2 });
  for (const name of ['a.ts', 'b.ts', 'c.ts']) {
    await page.keyboard.press('Control+Shift+t');
    assert(await waitActive(page, name), `expected to reopen ${name}`);
    assert((await activeSessionId(page)) === s1, `expected original owner for ${name}`);
    assert(await tab(name).boundingBox(), `expected ${name} to have a visible tab`);
  }
  assert(await waitCursor(page, lineBefore), 'reopen restores the caret');
  assert(await lineVisible(page, lineBefore), 'reopen restores the visible editor location');
  assert(selectedBefore && (await selection()) === selectedBefore, 'reopen restores the selection');

  await close('b.ts');
  await page.locator('.tabbar > button.tab:not([role="tab"])').first().click({ button: 'right' });
  const reopen = page.getByRole('menuitem', { name: /Reopen closed tab/i });
  await reopen.waitFor({ state: 'visible' });
  assert(await reopen.boundingBox(), 'reopen is visible in the tab context menu');
  const captureMenu = async (file) => {
    const captures = process.env.CONDUIT_NAV_CAPTURES;
    if (!captures) return;
    await page.evaluate(async () => {
      for (const animation of document.getAnimations()) {
        if (Number.isFinite(animation.effect?.getComputedTiming().endTime)) animation.finish();
      }
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    });
    const image = await captureHiddenWindow(app);
    assert(image, 'capture tab context menu');
    writeFileSync(join(captures, file), Buffer.from(image, 'base64'));
  };
  await captureMenu('reopen-tab-menu.png');
  await reopen.click();
  assert(await waitActive(page, 'b.ts'), 'context-menu Reopen restores b.ts');
  const order = await page.locator('.tabbar [role="tab"] > span').allTextContents();
  assert(order.join(',') === 'a.ts,b.ts,c.ts', `restored tab index, got ${order.join(',')}`);

  await runCommand(page, 'Split Editor Right');
  const right = page.locator('.editor-group[data-group="2"] [role="tab"]', { hasText: 'b.ts' });
  await right.locator('.tab__close').click();
  await right.waitFor({ state: 'detached' });
  await page.keyboard.press('Control+Shift+t');
  await right.waitFor({ state: 'visible' });
  const left = page.locator('.editor-group[data-group="1"] [role="tab"]', { hasText: 'b.ts' });
  const rightBox = await right.boundingBox();
  const leftBox = await left.boundingBox();
  assert(
    rightBox && leftBox && rightBox.x > leftBox.x,
    'reopen recreates the right split and keeps the left copy',
  );
  await runCommand(page, 'Close Editor Group');
  await page.keyboard.press('Control+Shift+t');
  await right.waitFor({ state: 'visible' });
  await runCommand(page, 'Join Editor Groups');
  await right.waitFor({ state: 'detached' });

  await close('a.ts');
  await close('c.ts');
  unlinkSync(join(root, 'c.ts'));
  await page.keyboard.press('Control+Shift+t');
  assert(await waitActive(page, 'a.ts'), 'reopen skips a deleted top entry in a single press');

  await page.locator('.monaco-editor :focus').first().waitFor({ state: 'attached', timeout: 5000 });
  await page.keyboard.type('unsaved');
  const dirty = page.locator('.tabbar [role="tab"].tab--dirty', { hasText: 'a.ts' });
  await dirty.waitFor({ state: 'visible' });
  const askToClose = async () => {
    await dirty.click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Close', exact: true }).click();
  };
  const confirm = page.getByRole('alertdialog');
  await askToClose();
  await confirm.getByRole('button', { name: 'Cancel', exact: true }).click();
  assert(await dirty.isVisible(), 'cancel leaves the dirty tab open');
  await dirty.focus();
  await page.keyboard.press('Delete');
  await confirm.waitFor({ state: 'visible' });
  await page.keyboard.press('Escape');
  await confirm.waitFor({ state: 'detached' });
  await focusedTab('a.ts');
  await dirty.click({ button: 'right' });
  const unavailable = page.getByRole('menuitem', { name: /Reopen closed tab/i });
  await unavailable.waitFor({ state: 'visible' });
  await assertMenuGroups(page, 'editor tab', [
    [
      'Close',
      'Close others',
      'Close to the right',
      'Close to the left',
      'Close all',
      'Reopen closed tab',
    ],
    ['Copy path', 'Copy name', REVEAL],
    ['Split Right', 'Move to Other Group'],
  ]);
  assert(await unavailable.isDisabled(), 'Cancel does not add a reopen entry');
  await page.keyboard.press('Escape');
  const tabsBeforeCancelUndo = await page.locator('[data-tabid^="file:"]').count();
  await page.keyboard.press('Control+Shift+t');
  await page
    .getByRole('status')
    .filter({ hasText: 'No closed tab to reopen' })
    .waitFor({ state: 'attached' });
  assert(await dirty.isVisible(), 'reopen after Cancel leaves the original dirty tab alone');
  assert(
    (await page.locator('[data-tabid^="file:"]').count()) === tabsBeforeCancelUndo,
    'reopen after Cancel adds no tab',
  );
  await askToClose();
  await confirm.getByRole('button', { name: 'Discard', exact: true }).click();
  await tab('a.ts').waitFor({ state: 'detached' });
  await page.keyboard.press('Control+Shift+t');
  assert(await waitActive(page, 'a.ts'), 'Discard leaves a reopenable tab');
  await page.waitForFunction(
    (content) =>
      window.monaco?.editor.getEditors().some((editor) => {
        const model = editor.getModel();
        return model?.uri.path.endsWith('/a.ts') && model.getValue() === content;
      }),
    readFileSync(join(root, 'a.ts'), 'utf8'),
  );
  assert(!(await dirty.count()), 'reopening after Discard reads disk and stays clean');

  await open('x.ts');
  await tab('b.ts').click();
  await page.locator('.monaco-editor :focus').first().waitFor({ state: 'attached' });
  await page.keyboard.type('unsaved');
  const dirtyBulkTab = page.locator('.tabbar [role="tab"].tab--dirty', { hasText: 'b.ts' });
  await dirtyBulkTab.waitFor({ state: 'visible' });
  await tab('x.ts').click({ button: 'right' });
  const closeOthers = page.getByRole('menuitem', { name: 'Close others', exact: true });
  await closeOthers.waitFor({ state: 'visible' });
  await captureMenu('reopen-editor-tab-menu.png');
  await closeOthers.click();
  await confirm.getByRole('button', { name: 'Cancel', exact: true }).click();
  await tab('a.ts').waitFor({ state: 'detached', timeout: 5000 });
  assert(await dirtyBulkTab.isVisible(), 'bulk Cancel leaves the dirty tab open');
  assert(await tab('x.ts').isVisible(), 'Close others keeps the selected tab');
  await dirtyBulkTab.click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Close', exact: true }).click();
  await confirm.getByRole('button', { name: 'Discard', exact: true }).click();
  await dirtyBulkTab.waitFor({ state: 'detached' });
});
