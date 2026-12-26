import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { assert, fixtureMkdtemp, openSession, runScenario, tapBridge } from '../../harness.mjs';
import {
  killAll,
  nameOf,
  row,
  sessionOf,
  waitFact,
  waitRows,
} from '../../helpers/sidebar-tree-helpers.mjs';
import { defaultShellAgent } from '../../platform.mjs';

async function bounds(locator) {
  const box = await locator.boundingBox();
  assert(box && box.width > 0 && box.height > 0, 'expected a visible target');
  return box;
}

// Rows re-sort while the shells start, so a place measured once can belong to another row.
async function drag(page, origin, destination, { cue, inspect } = {}) {
  let last;
  await waitFact(
    async () => {
      const now = JSON.stringify(await bounds(origin));
      const same = now === last;
      last = now;
      return same;
    },
    Boolean,
    'the row stands still',
  );
  await origin.hover();
  const from = await bounds(origin);
  const start = { x: from.x + from.width / 2, y: from.y + from.height / 2 };
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  try {
    await page.mouse.move(start.x + 12, start.y, { steps: 4 });
    // A real drag repeats dragover while the pointer rests; a scripted one sends it only on a move.
    let side = 0;
    const over = async () => {
      const to = await bounds(destination);
      side = 1 - side;
      await page.mouse.move(to.x + to.width / 2 + side, to.y + to.height / 2, { steps: 4 });
      return cue ? cue.isVisible() : true;
    };
    await over();
    await waitFact(over, Boolean, 'the drop target is marked');
    await inspect?.();
  } finally {
    await page.mouse.up();
  }
}

await runScenario(
  'sidebar-reparent',
  async ({ page, userDataDir }) => {
    await tapBridge(page);
    const ids = [];
    for (const label of ['parent', 'first', 'second']) {
      const path = fixtureMkdtemp(`conduit-${label}-`);
      ids.push(await openSession(page, { path, agentId: defaultShellAgent() }));
    }
    const [parent, first, second] = ids;
    const parentRow = row(page, parent);
    const firstRow = row(page, first);
    const secondRow = row(page, second);
    await waitRows(page, ids, 'all three sessions are visible');
    await firstRow.locator('[data-agent-action="select"]').click();
    await secondRow.locator('[data-agent-action="select"]').click({ modifiers: ['Control'] });
    await drag(page, secondRow, parentRow, {
      cue: page.locator(`.agent-tree-drop--active[data-sessionid="${parent}"]`),
    });

    for (const id of [first, second]) {
      await waitFact(
        () => sessionOf(page, id),
        (s) => s?.treeParentId === parent,
        'both agents moved',
      );
      assert((await row(page, id).getAttribute('aria-level')) === '3', 'moved row indents');
    }

    await page.keyboard.press('Escape');
    await drag(page, parentRow, firstRow, {
      inspect: async () =>
        assert(
          !(await firstRow.getAttribute('class')).includes('agent-tree-drop--active'),
          'descendants are invalid drop targets',
        ),
    });
    const originalParent = await sessionOf(page, parent);
    assert(
      originalParent && originalParent.treeParentId === undefined,
      'parent stayed in this window without moving onto its descendant',
    );

    assert((await sessionOf(page, first))?.treeParentId === parent, 'descendant kept its parent');

    const sessionsFile = join(userDataDir, 'sessions.json');
    await waitFact(
      () =>
        existsSync(sessionsFile) ? JSON.parse(readFileSync(sessionsFile, 'utf8')).sessions : [],
      (records) =>
        [first, second].every((id) =>
          records.some((s) => s.id === id && s.treeParentId === parent),
        ),
      'both overrides reached sessions.json',
    );

    await page.keyboard.press('Escape');
    await firstRow.focus();
    await page.keyboard.press('Shift+F10');
    const move = page.getByRole('menuitem', { name: 'Move under…', exact: true });
    await move.waitFor({ timeout: 5000 });
    for (
      let i = 0;
      i < 20 && !(await move.getAttribute('class')).includes('ctxmenu__item--active');
      i++
    ) {
      await page.keyboard.press('ArrowDown');
    }
    assert(
      (await move.getAttribute('class')).includes('ctxmenu__item--active'),
      'keyboard reaches Move under',
    );
    await page.keyboard.press('ArrowRight');
    const top = page.getByRole('menuitem', { name: 'Top level', exact: true });
    await top.waitFor({ timeout: 5000 });
    const trigger = await bounds(move);
    const submenu = await bounds(page.getByRole('menu').last());
    assert(
      Math.min(
        Math.abs(submenu.x - trigger.x - trigger.width),
        Math.abs(submenu.x + submenu.width - trigger.x),
      ) < 24,
      'submenu opens beside its trigger',
    );
    await page.keyboard.press('Enter');
    await waitFact(
      () => sessionOf(page, first),
      (s) => s?.treeParentId === null,
      'menu detaches one agent',
    );
    await drag(page, secondRow, page.locator('[data-agent-root-drop]'), {
      cue: page.locator('[data-agent-root-drop].agent-tree-drop--active'),
    });
    await waitFact(
      () => sessionOf(page, second),
      (s) => s?.treeParentId === null,
      'top-level drop detaches the other agent',
    );

    await parentRow.click({ button: 'right' });
    await move.hover();
    const hover = await bounds(move);
    await page.mouse.move(hover.x + hover.width / 2 + 4, hover.y + hover.height / 2);
    const firstTarget = page.getByRole('menuitem', {
      name: await nameOf(page, first),
      exact: true,
    });
    await firstTarget.waitFor({ timeout: 5000 });
    await firstTarget.click();
    await waitFact(
      () => sessionOf(page, parent),
      (s) => s?.treeParentId === first,
      'pointer menu moves the former parent',
    );
    await killAll(page);
  },
  { openFolder: false },
);
