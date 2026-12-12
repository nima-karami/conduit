import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { assert, runScenario } from './harness.mjs';

async function click(page, locator) {
  await locator.waitFor({ state: 'visible' });
  await locator.scrollIntoViewIfNeeded();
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
    'Click lands on the control',
  );
  await page.mouse.click(x, y);
}

async function assertSwitchPosition(toggle, checked) {
  const rendered = await toggle.evaluate(async (element) => {
    const knob = element.querySelector('.toggle__knob');
    if (!knob) throw new Error('Settings switch knob not found');
    element.getBoundingClientRect();
    await Promise.allSettled(
      element.getAnimations({ subtree: true }).map((animation) => animation.finished),
    );
    const track = element.getBoundingClientRect();
    const thumb = knob.getBoundingClientRect();
    return {
      checked: element.getAttribute('aria-checked'),
      knobOnRight: thumb.left + thumb.width / 2 > track.left + track.width / 2,
    };
  });
  assert(
    rendered.checked === String(checked),
    `Show excluded is ${checked ? 'checked' : 'unchecked'}`,
  );
  assert(
    rendered.knobOnRight === checked,
    'Show excluded knob is on the side indicated by its checked state',
  );
}

await runScenario(
  'settings-library',
  async ({ app, page, log }) => {
    const temp = mkdtempSync(join(tmpdir(), 'conduit-settings-library-'));
    try {
      const folder = join(temp, 'Notes');
      mkdirSync(folder);
      writeFileSync(join(folder, 'guide.md'), '# Guide');
      writeFileSync(join(folder, '.env.example'), 'EXAMPLE=sample');
      await click(page, page.locator('.footbtn[title^="Settings"]'));
      const settings = page.getByRole('region', { name: 'Settings', exact: true });
      await click(page, settings.getByRole('button', { name: 'Library', exact: true }));
      const library = settings.getByRole('region', { name: 'Library', exact: true });
      const button = (name) => library.getByRole('button', { name, exact: true });
      await click(page, button('New collection'));
      const name = library.getByRole('textbox', { name: 'Collection name' });
      await click(page, name);
      await page.keyboard.type('Writing');
      await click(page, button('Save'));
      const collection = () => library.getByRole('option', { name: /^Writing/ });
      await collection().waitFor({ state: 'visible' });

      const refused = join(temp, '.ssh');
      mkdirSync(refused);
      await app.evaluate((_electron, path) => globalThis.__pickDirHook.queue([path]), refused);
      await click(page, button('Add folder…'));
      await library
        .getByRole('alert')
        .getByText('Conduit never shares credential folders.')
        .waitFor({ state: 'visible' });
      await collection().filter({ hasText: '0 sources' }).waitFor({ state: 'visible' });

      await app.evaluate((_electron, path) => globalThis.__pickDirHook.queue([path]), folder);
      await click(page, button('Add folder…'));
      await collection().filter({ hasText: '1 file' }).waitFor({ state: 'visible' });
      await click(page, button('Preview'));
      const tree = library.getByRole('tree', { name: 'What agents can read' });
      await tree.getByRole('treeitem', { name: 'guide.md' }).waitFor({ state: 'visible' });
      assert(
        (await tree.getByText('.env.example', { exact: true }).count()) === 0,
        'Excluded entry starts hidden',
      );
      const showExcluded = library.getByRole('switch', { name: 'Show excluded' });
      await assertSwitchPosition(showExcluded, false);
      await click(page, showExcluded);
      await tree
        .getByRole('treeitem', { name: /\.env\.example Never shared/ })
        .waitFor({ state: 'visible' });
      await assertSwitchPosition(showExcluded, true);
      await click(page, showExcluded);
      await tree.getByText('.env.example', { exact: true }).waitFor({ state: 'detached' });
      await assertSwitchPosition(showExcluded, false);
      await click(page, button('Preview'));

      await library
        .getByText('No role can read this yet', { exact: true })
        .waitFor({ state: 'visible' });
      await collection().filter({ hasText: '0 roles' }).waitFor({ state: 'visible' });
      const settingsBefore = await settings.elementHandle();
      await click(page, button('Manage access in MCP ›'));
      const rolesTab = settings.getByRole('tab', { name: 'Roles', exact: true });
      const rolesPanel = settings.getByRole('tabpanel', { name: 'Roles', exact: true });
      await rolesPanel.waitFor({ state: 'visible' });
      assert(
        (await rolesTab.getAttribute('aria-selected')) === 'true',
        'Manage access selects Roles',
      );
      assert(
        await settings.evaluate((element, previous) => element === previous, settingsBefore),
        'Manage access stays in the mounted Settings page',
      );
      await settingsBefore.dispose();
      const tabBox = await rolesTab.boundingBox();
      const panelBox = await rolesPanel.boundingBox();
      const settingsBox = await settings.boundingBox();
      assert(
        tabBox &&
          panelBox &&
          settingsBox &&
          panelBox.y >= tabBox.y + tabBox.height &&
          panelBox.x >= settingsBox.x &&
          panelBox.x + panelBox.width <= settingsBox.x + settingsBox.width,
        'Roles panel is positioned below its tab within Settings',
      );

      for (const role of ['Lead', 'Worker']) {
        await click(page, rolesPanel.getByRole('row', { name: new RegExp(`^${role}`) }));
        const drawer = rolesPanel.getByRole('complementary', { name: role, exact: true });
        const access = drawer.getByRole('region', { name: 'Library collections', exact: true });
        const picker = access.getByRole('combobox', { name: `Add a collection for ${role}` });
        await click(page, picker);
        await click(page, access.getByRole('option', { name: 'Writing', exact: true }));
        await access
          .getByRole('button', { name: 'Remove Writing', exact: true })
          .waitFor({ state: 'visible' });
        await picker
          .and(access.locator('input:not([aria-disabled="true"])'))
          .waitFor({ state: 'visible' });
      }
      await click(page, settings.getByRole('button', { name: 'Library', exact: true }));
      await library
        .getByText('Readable by Lead, Worker', { exact: true })
        .waitFor({ state: 'visible' });
      await collection().filter({ hasText: '2 roles' }).waitFor({ state: 'visible' });

      await click(page, collection());
      await page.keyboard.press('F2');
      await name.waitFor({ state: 'visible' });
      await page.keyboard.press('ControlOrMeta+a');
      await page.keyboard.type('Field notes');
      await page.keyboard.press('Enter');
      const renamed = library.getByRole('option', { name: /^Field notes/ });
      await renamed.waitFor({ state: 'visible' });
      await click(page, renamed);
      await page.keyboard.press('Delete');
      const dialog = page.getByRole('alertdialog', { name: 'Delete collection?' });
      await dialog
        .getByText('Delete “Field notes”? Lead and Worker lose access now.', { exact: true })
        .waitFor({ state: 'visible' });
      await click(page, dialog.getByRole('button', { name: 'Delete', exact: true }));
      await renamed.waitFor({ state: 'detached' });
      await library
        .getByRole('status')
        .getByText('Collection deleted.', { exact: true })
        .waitFor({ state: 'attached' });
      assert(
        await button('New collection').evaluate((element) => document.activeElement === element),
        'Focus returns to New collection',
      );
      log(
        'Created and previewed a collection, managed role access in place, then renamed and deleted it',
      );
    } finally {
      rmSync(temp, { recursive: true, force: true });
    }
  },
  { openFolder: false },
);
