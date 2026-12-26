/**
 * The open context menu as its groups of labels, for the menus App assembles inline: no lower layer
 * can build those, so the scenario that already opens one pins its order. Menus with a builder or a
 * mountable component are pinned by colocated tests (session-menu, explorer-menu, sidebar-project-menus).
 * NOT a scenario. Order rules: docs/specs/archive/2026-06-23-context-menu-consistency.md §4.
 */
import { assert } from './harness.mjs';

/** What the running platform calls its file manager (packages/client/workbench/platform-words.ts). */
export const REVEAL =
  { win32: 'Reveal in Explorer', darwin: 'Reveal in Finder' }[process.platform] ?? 'Show in Files';

/** Asserts the open menu's groups, and that `danger` names exactly its destructive rows. */
export async function assertMenuGroups(page, name, want, danger = []) {
  await page.locator('.ctxmenu .ctxmenu__scroll .ctxmenu__item').first().waitFor({ timeout: 8000 });
  const got = await page.evaluate(() => {
    const groups = [[]];
    const dangerous = [];
    for (const row of document.querySelector('.ctxmenu .ctxmenu__scroll').children) {
      const item = row.querySelector('.ctxmenu__item');
      const label = item?.querySelector('.ctxmenu__label')?.textContent?.trim() ?? '';
      if (row.querySelector('.ctxmenu__sep')) groups.push([]);
      groups.at(-1).push(label);
      if (item?.classList.contains('ctxmenu__item--danger')) dangerous.push(label);
    }
    return { groups, danger: dangerous };
  });
  const expected = { groups: want, danger };
  assert(
    JSON.stringify(got) === JSON.stringify(expected),
    `${name} menu: expected ${JSON.stringify(expected)}, got ${JSON.stringify(got)}`,
  );
}
