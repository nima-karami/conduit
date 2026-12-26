import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { assert, finishScenario, openSession, runScenario } from '../../harness.mjs';
import {
  clickLine,
  makeNavFixture,
  openViaTree,
  waitActive,
} from '../../helpers/nav-history-fixture.mjs';

if (process.platform !== 'linux') {
  console.log('[primary-selection-close] SKIP — Linux primary selection');
  await finishScenario(0);
}

runScenario(
  'primary-selection-close',
  async ({ page }) => {
    const root = makeNavFixture();
    const pristine = readFileSync(join(root, 'b.ts'), 'utf8');
    await openSession(page, { path: root });
    for (const name of ['b.ts', 'c.ts']) {
      await openViaTree(page, root, [name]);
      assert(await waitActive(page, name), `opened ${name}`);
    }
    await page.waitForFunction(() =>
      window.monaco?.editor
        .getEditors()
        .some((editor) => editor.getModel()?.uri.path.endsWith('/c.ts')),
    );
    await clickLine(page, 10);
    await page.keyboard.press('End');
    await page.keyboard.press('Shift+Home');
    const selected = await page.evaluate(() => {
      const editor = window.monaco.editor.getEditors().find((entry) => entry.hasTextFocus());
      const selection = editor?.getSelection();
      return selection && editor.getModel().getValueInRange(selection);
    });
    assert(selected?.includes('cf10'), `selected a distinctive line from c.ts: ${selected}`);
    await page.evaluate((fixtureText) => {
      window.__pasteProbe = [];
      window.addEventListener(
        'paste',
        (event) =>
          window.__pasteProbe.push({
            textMatchesFixture: event.clipboardData?.getData('text/plain') === fixtureText,
            insideEditor: !!event.target.closest('.monaco-editor'),
            insideTerminal: !!event.target.closest('.xterm'),
            selectedTab: document.querySelector('.tab--active')?.getAttribute('data-tabid'),
          }),
        true,
      );
    }, selected);
    const closing = page.locator('.tabbar [role="tab"]', { hasText: 'c.ts' });
    await closing.click({ button: 'middle' });
    await closing.waitFor({ state: 'detached', timeout: 5000 });
    assert(await waitActive(page, 'b.ts'), 'middle-click closed c.ts and activated b.ts');
    const editorValue = () =>
      page.evaluate(() =>
        window.monaco.editor
          .getModels()
          .find((model) => model.uri.path.endsWith('/b.ts'))
          ?.getValue(),
      );
    const pasteEvents = () => page.evaluate(() => window.__pasteProbe);
    await page.waitForFunction(() =>
      window.monaco.editor
        .getEditors()
        .some((editor) => editor.getModel()?.uri.path.endsWith('/b.ts')),
    );
    assert(
      (await editorValue()) === pristine,
      'middle-clicking the tab must leave its neighbor unchanged',
    );
    assert(!(await page.locator('.tab--active.tab--dirty').count()), 'neighbor stays clean');
    assert((await pasteEvents()).length === 0, 'middle-clicking the tab must not dispatch paste');

    const terminalTab = page.locator('.tabbar > button.tab:not([role="tab"])').first();
    await terminalTab.click({ button: 'middle' });
    assert(
      await waitActive(page, 'b.ts'),
      'middle-clicking the Terminal tab leaves the editor active',
    );
    assert((await pasteEvents()).length === 0, 'the Terminal tab must not dispatch paste');

    await page.locator('.monaco-editor .view-line').first().click({ button: 'middle' });
    await page.waitForFunction(
      (text) =>
        window.monaco.editor
          .getModels()
          .find((model) => model.uri.path.endsWith('/b.ts'))
          ?.getValue()
          .includes(text),
      selected,
    );
    const afterEditor = await pasteEvents();
    assert(
      afterEditor.length === 1 && afterEditor[0].insideEditor && afterEditor[0].textMatchesFixture,
      'middle-click inside the editor still pastes the primary selection exactly once',
    );

    await terminalTab.click();
    await page.locator('.xterm-screen').first().click({ button: 'middle' });
    await page.waitForFunction(() =>
      window.__pasteProbe.some((event) => event.insideTerminal && event.textMatchesFixture),
    );
  },
  { openFolder: false },
);
