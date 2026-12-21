import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { assert, evaluateMain, runScenario } from './harness.mjs';

async function click(page, locator) {
  await locator.waitFor({ state: 'visible' });
  await locator.click({ trial: true });
  const rect = await locator.boundingBox();
  const viewport = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }));
  assert(rect && rect.width > 0 && rect.height > 0, 'Visible control has a bounding box');
  const x = rect.x + rect.width / 2;
  const y = rect.y + rect.height / 2;
  assert(
    x > 0 && x < viewport.width && y > 0 && y < viewport.height,
    'Control center is inside the window',
  );
  assert(
    await locator.evaluate(
      (element, point) => element.contains(document.elementFromPoint(point.x, point.y)),
      { x, y },
    ),
    `Click lands on ${locator}`,
  );
  await page.mouse.click(x, y);
}

await runScenario(
  'settings-library',
  async ({ app, page, log }) => {
    const temp = mkdtempSync(join(tmpdir(), 'conduit-settings-library-'));
    try {
      const folder = join(temp, 'Notes');
      const rounds = join(folder, 'rounds');
      mkdirSync(rounds, { recursive: true });
      writeFileSync(join(folder, 'guide.md'), '# Guide');
      writeFileSync(join(folder, '.env.example'), 'EXAMPLE=sample');
      writeFileSync(join(rounds, 'outline.md'), '# Outline');
      await click(page, page.locator('.footbtn[title^="Settings"]'));
      const settings = page.getByRole('region', { name: 'Settings', exact: true });
      await click(page, settings.getByRole('button', { name: 'Library', exact: true }));
      const library = settings.getByRole('region', { name: 'Library', exact: true });
      const button = (name) => library.getByRole('button', { name, exact: true });
      await click(page, button('+ New collection'));
      const name = library.getByRole('textbox', { name: 'Collection name' });
      await name.waitFor({ state: 'visible' });
      assert(
        await name.evaluate((element) => document.activeElement === element),
        'New collection focuses its name',
      );
      await page.keyboard.press('Escape');
      await name.waitFor({ state: 'hidden' });
      await click(page, button('+ New collection'));
      await name.waitFor({ state: 'visible' });
      await page.keyboard.type('Writing');
      await page.keyboard.press('Enter');
      const collection = library.getByRole('option', { name: /^Writing/ });
      await name.waitFor({ state: 'hidden' });
      await collection.waitFor({ state: 'visible' });

      const refused = join(temp, '.ssh');
      mkdirSync(refused);
      await evaluateMain(app, (_electron, path) => globalThis.__pickDirHook.queue([path]), refused);
      await click(page, button('Add folder…'));
      await library
        .getByRole('alert')
        .getByText('Conduit never shares credential folders.')
        .waitFor({ state: 'visible' });
      await collection.filter({ hasText: '0 files' }).waitFor({ state: 'visible' });

      await evaluateMain(app, (_electron, path) => globalThis.__pickDirHook.queue([path]), folder);
      await click(page, button('Add folder…'));
      await collection.filter({ hasText: '2 files' }).waitFor({ state: 'visible' });
      const tree = library.getByRole('treegrid', { name: 'Library files' });
      await tree.getByText('Writing/Notes/guide.md', { exact: true }).waitFor({ state: 'visible' });
      await tree
        .getByRole('row', { name: /\.env\.example.*Never shared/ })
        .waitFor({ state: 'visible' });
      const listBox = await library.getByRole('listbox', { name: 'Collections' }).boundingBox();
      const treeBox = await tree.boundingBox();
      assert(
        listBox && treeBox && treeBox.x >= listBox.x + listBox.width,
        'The tree sits to the right of the collections',
      );

      const rowActions = button('Actions for rounds');
      await tree.getByRole('button', { name: 'rounds', exact: true }).press('Shift+F10');
      assert(
        (await rowActions.getAttribute('aria-expanded')) === 'true',
        'Keyboard opens the row actions',
      );
      await click(page, page.getByRole('menuitem', { name: /Exclude this folder/ }));
      const excluded = tree.getByRole('row', { name: /rounds.*Excluded/ });
      await excluded.waitFor({ state: 'visible' });
      assert(
        (await excluded.getAttribute('data-excluded')) === 'true',
        'The excluded folder is greyed',
      );
      await click(
        page,
        page
          .locator('.toast')
          .filter({ hasText: 'Excluded /rounds/**.' })
          .getByRole('button', { name: 'Undo' }),
      );
      await tree.getByText('Writing/Notes/rounds', { exact: true }).waitFor({ state: 'visible' });

      await click(page, button('View as ▾'));
      await click(page, page.getByRole('menuitemradio', { name: 'Worker' }));
      const unreadable = tree.getByRole('row', { name: /Writing.*not readable by Worker/ });
      await unreadable.waitFor({ state: 'visible' });
      assert(
        (await unreadable.getAttribute('data-excluded')) === 'true',
        'Unreadable collections are greyed',
      );
      await tree.getByText('Writing/Notes/guide.md', { exact: true }).waitFor({ state: 'hidden' });
      await click(page, button('Exit view'));
      await click(page, collection);
      await page.keyboard.press('F2');
      await name.waitFor({ state: 'visible' });
      await page.keyboard.type('Field notes');
      await page.keyboard.press('Enter');
      const renamed = library.getByRole('option', { name: /^Field notes/ });
      await click(page, renamed);
      await page.keyboard.press('Delete');
      const dialog = page.getByRole('alertdialog', { name: 'Delete collection?' });
      await click(page, dialog.getByRole('button', { name: 'Delete', exact: true }));
      await renamed.waitFor({ state: 'detached' });
      await click(
        page,
        page
          .locator('.toast')
          .filter({ hasText: 'Collection deleted.' })
          .getByRole('button', { name: 'Undo' }),
      );
      await renamed.waitFor({ state: 'visible' });
      log(
        'Created a collection, checked source refusal, excluded and restored a folder, switched roles, renamed and restored the collection',
      );
    } finally {
      rmSync(temp, { recursive: true, force: true });
    }
  },
  { openFolder: false },
);
