import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { assert, fixtureMkdtemp, openSession, runScenario } from '../../harness.mjs';
import {
  changeRow,
  commitBase,
  installTabHelpers,
  openChangesPanel,
} from '../../helpers/changes-fixture.mjs';

runScenario(
  'diff-editor-dispose',
  async ({ page, log }) => {
    const dir = fixtureMkdtemp('conduit-diff-dispose-');
    const file = join(dir, 'note.txt');
    writeFileSync(file, 'before\n');
    commitBase(dir);
    writeFileSync(file, 'after\n');

    await openSession(page, { path: dir });
    await installTabHelpers(page);
    await openChangesPanel(page);
    await (await changeRow(page, 'Changes', 'note.txt')).click();
    await page.waitForFunction(
      () =>
        window.monaco?.editor.getDiffEditors().some((editor) => {
          const model = editor.getModel();
          return (
            model?.original.getValue() === 'before\n' && model.modified.getValue() === 'after\n'
          );
        }),
      null,
      { timeout: 20000 },
    );
    log('mounted diff editor with both text models');

    const errors = [];
    const record = (message) => {
      if (message.includes('TextModel got disposed before DiffEditorWidget model got reset')) {
        errors.push(message);
      }
    };
    page.on('pageerror', (error) => record(error.message));
    page.on('console', (message) => record(message.text()));

    await page.locator('.tabbar [role="tab"][aria-selected="true"] .tab__close').click();
    await page.waitForFunction(() => window.monaco.editor.getDiffEditors().length === 0, null, {
      timeout: 10000,
    });
    // Monaco reports unexpected errors in a queued timer.
    await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 0)));

    assert(errors.length === 0, errors.join('\n'));
    log('unmounted diff editor without a model disposal error');
  },
  { openFolder: false },
);
