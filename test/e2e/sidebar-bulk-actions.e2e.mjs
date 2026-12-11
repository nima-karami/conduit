import { join } from 'node:path';
import { fakeAgentProfile, openFake, records, tapMcp } from './conduit-mcp-helpers.mjs';
import { assert, fixtureMkdtemp, runScenario, typeLine } from './harness.mjs';
import {
  groupHeader,
  killAll,
  row,
  sessionOf,
  waitFact,
  waitRows,
} from './sidebar-tree-helpers.mjs';

await runScenario(
  'sidebar-bulk-actions',
  async ({ page }) => {
    await tapMcp(page);
    const ids = [];
    for (const label of ['running', 'exited-one', 'exited-two']) {
      ids.push((await openFake(page, fixtureMkdtemp(`conduit-${label}-`))).sessionId);
    }
    const [running, ...stopped] = ids;
    const originalPid = new Map(ids.map((id) => [id, records(id, 'READY').at(-1)?.pid]));
    for (const id of stopped) {
      await typeLine(page, id, 'quit');
      await waitFact(
        () => sessionOf(page, id),
        (s) => s?.status === 'exited',
        'agent exits',
      );
    }
    await groupHeader(page, 'stopped').click();
    await waitRows(page, ids, 'running and exited sessions are shown');

    await row(page, running).focus();
    await page.keyboard.press('Escape');
    await page.keyboard.press('Space');
    await page.keyboard.press('Shift+ArrowDown');
    assert(
      (await page.locator('[data-agent-tree] .session[aria-selected="true"]').count()) === 2,
      'Space selects the focused row and Shift+ArrowDown extends one row',
    );
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+a' : 'Control+a');
    for (const id of ids) {
      assert(
        (await row(page, id).getAttribute('aria-selected')) === 'true',
        'Mod+A selects visible agents',
      );
    }
    await row(page, running).focus();
    const anchor = await row(page, running).boundingBox();
    await page.keyboard.press('Shift+F10');
    const relaunch = page.getByRole('menuitem', { name: 'Relaunch 2 sessions', exact: true });
    await relaunch.waitFor();
    const menu = await page.getByRole('menu').boundingBox();
    assert(
      anchor &&
        menu &&
        Math.max(anchor.x, menu.x) < Math.min(anchor.x + anchor.width, menu.x + menu.width) &&
        Math.min(
          Math.abs(menu.y - anchor.y - anchor.height),
          Math.abs(menu.y + menu.height - anchor.y),
        ) <= 16,
      'keyboard menu sits beside its row',
    );
    if (process.env.CONDUIT_TREE_CAPTURES)
      await page.screenshot({ path: join(process.env.CONDUIT_TREE_CAPTURES, 'bulk-menu.png') });
    assert(
      await page.getByRole('menuitem', { name: 'Close 3 sessions', exact: true }).isVisible(),
      'Close covers the whole selection',
    );
    await relaunch.click();
    for (const id of stopped) {
      await waitFact(
        () => sessionOf(page, id),
        (s) => s?.status === 'running',
        'selected agent relaunched',
      );
      await waitFact(
        () => records(id, 'READY'),
        (events) => events.some((entry) => entry.pid !== originalPid.get(id)),
        'a new agent process completed its handshake',
        30_000,
      );
    }

    assert(
      records(running, 'READY').every((entry) => entry.pid === originalPid.get(running)),
      'the running session was not restarted',
    );
    await row(page, stopped[0]).locator('[data-agent-action="select"]').click();
    await row(page, stopped[1])
      .locator('[data-agent-action="select"]')
      .click({ modifiers: ['Control'] });
    await row(page, stopped[1]).click({ button: 'right' });
    assert(
      await page.getByRole('menuitem', { name: 'Close 2 sessions', exact: true }).isVisible(),
      'pointer selection has its own count',
    );
    assert(
      !(await page.getByRole('menuitem', { name: /^Relaunch / }).count()),
      'running rows have no Relaunch action',
    );
    await page.getByRole('menuitem', { name: 'Close 2 sessions', exact: true }).click();
    await page
      .getByRole('alertdialog')
      .getByRole('button', { name: 'Close 2 sessions', exact: true })
      .click();
    await waitRows(page, [running], 'Close removes only the selected sessions');
    await killAll(page);
  },
  { userDataDir: fakeAgentProfile('sidebar-bulk-actions'), openFolder: false },
);
