/**
 * CON-73 — Settings fits the minimum window (900×560, electron/main.ts):
 *   1. Settings pages and live search controls fit the available width.
 *   2. In the Permissions › Agents side panel and its editor, no two visible controls sit closer than the
 *      8px step of the spacing scale (dropdowns touching each other was the report).
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { assert, evaluateMain, openAccountSettings, runScenario } from '../../harness.mjs';
import {
  fakeAgentProfile,
  isolatedHome,
  mcpState,
  openFake,
  tapMcp,
  until,
} from '../../helpers/conduit-mcp-helpers.mjs';

const MIN_GAP = 8;
const userDataDir = fakeAgentProfile('settings-fit');
const { env } = isolatedHome(userDataDir);
const work = join(userDataDir, 'work');
mkdirSync(work);
writeFileSync(
  join(userDataDir, 'settings.json'),
  JSON.stringify({ version: 1, settings: { conduitMcp: true, logging: true } }),
);

/**
 * The page's width chain and its panes widening past their box, or any content ending past the
 * page's right edge. Inner code scrollers may hold wide content, and a decoration may
 * overhang its own box (a badge on its corner) as long as it stays on the page.
 */
const overflow = (page) =>
  page.evaluate(() => {
    const root = document.querySelector('.settings-page');
    if (!root) return ['no .settings-page'];
    const hits = [];
    const chain = root.querySelectorAll(
      '.settings__body, .settings__pane, .mcp-section, .mcp-section__panel, .permissions-roles > *, .permissions-drawer__body, .permission-role-columns',
    );
    for (const el of [root, ...chain]) {
      let width = el.clientWidth;
      // The agent drawer and the role editor extend to the pane edge through its padding.
      if (
        el.matches('.mcp-section, .mcp-section__panel') &&
        el.querySelector('.permissions-roles__side > .permissions-drawer, .permission-role-columns')
      ) {
        const pane = el.closest('.settings__pane');
        width += Number.parseFloat(getComputedStyle(pane).paddingInlineEnd);
      }
      if (el.scrollWidth <= width + 1) continue;
      hits.push(`${el.tagName.toLowerCase()}.${el.classList[0] ?? ''} ${el.scrollWidth}>${width}`);
    }
    const right = root.getBoundingClientRect().right;
    for (const el of root.querySelectorAll('button, a, select, input, p, span, pre')) {
      const r = el.getBoundingClientRect();
      if (r.width > 0 && r.right > right + 1)
        hits.push(
          `${el.tagName.toLowerCase()}.${el.classList[0] ?? ''} ends at ${Math.round(r.right)} > ${Math.round(right)}`,
        );
    }
    return hits;
  });

/** Pairs of visible controls in the editor closer than `min` px. */
const tightControls = (editor, min) =>
  editor.evaluate((body, min) => {
    const hits = [];
    const controls = [
      ...body.querySelectorAll('select, button, input:not([type="checkbox"]):not([type="radio"])'),
    ]
      .filter((el) => el.checkVisibility({ visibilityProperty: true, opacityProperty: true }))
      // Segmented controls are one control drawn as flush buttons.
      .filter((el) => !el.closest('.segmented'))
      .map((el) => ({ el, r: el.getBoundingClientRect() }));
    for (let i = 0; i < controls.length; i++)
      for (let j = i + 1; j < controls.length; j++) {
        const a = controls[i].r;
        const b = controls[j].r;
        const across = Math.min(a.right, b.right) - Math.max(a.left, b.left);
        const down = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
        let gap = null;
        if (across > 0) gap = Math.max(a.top, b.top) - Math.min(a.bottom, b.bottom);
        else if (down > 0) gap = Math.max(a.left, b.left) - Math.min(a.right, b.right);
        if (gap !== null && gap < min) {
          const name = (el) => (el.textContent || el.value || el.tagName).trim().slice(0, 24);
          hits.push(`${name(controls[i].el)} ↔ ${name(controls[j].el)}: ${Math.round(gap)}px`);
        }
      }
    return hits;
  }, min);

await runScenario(
  'settings-fit',
  async ({ app, page, log }) => {
    await tapMcp(page);
    const session = await openFake(page, work);
    assert(
      await until(
        async () => (await mcpState(page))?.policy.sessions[session.sessionId] !== undefined,
        10_000,
      ),
      'session has no permission projection',
    );
    await evaluateMain(app, (electron) =>
      electron.BrowserWindow.getAllWindows()[0].setContentSize(900, 560),
    );
    await page.waitForFunction(() => window.innerWidth === 900);

    await openAccountSettings(page);
    const nav = page.locator('.settings__navitem');
    await nav.first().waitFor();
    const labels = (await nav.allTextContents()).map((t) => t.trim());
    assert(labels.includes('About'), `no About page in ${labels.join(', ')}`);
    for (const label of labels) {
      await nav.filter({ hasText: label }).first().click();
      if (label === 'About') await page.getByRole('button', { name: 'Release notes' }).waitFor();
      const hits = await overflow(page);
      assert(hits.length === 0, `${label} overflows at 900px: ${hits.join('; ')}`);
      log(`${label}: fits`);
    }

    const search = page.getByRole('combobox', { name: 'Search settings' });
    await search.fill('mo');
    const results = page.getByRole('grid', { name: 'Search results' });
    await results.getByRole('button', { name: 'Monospace font', exact: true }).waitFor();
    const searchOverflow = await overflow(page);
    assert(
      searchOverflow.length === 0,
      `search controls overflow at 900px: ${searchOverflow.join(', ')}`,
    );
    await search.press('Escape');

    await nav.filter({ hasText: 'Permissions' }).first().click();
    await page.getByRole('tab', { name: 'Agents', exact: true }).click();
    await page.locator('.permissions-agents-list__title').first().click();
    const drawer = page.locator('aside.permissions-drawer');
    await drawer.waitFor();
    const drawerBody = drawer.locator('.permissions-drawer__body');
    await drawer
      .locator('summary')
      .filter({ hasText: /^Check a request$/ })
      .click();
    await drawer.getByRole('button', { name: 'Check', exact: true }).waitFor();
    let tight = await tightControls(drawerBody, MIN_GAP);
    assert(tight.length === 0, `agent drawer controls touch: ${tight.join('; ')}`);
    let hits = await overflow(page);
    assert(hits.length === 0, `the agent drawer overflows at 900px: ${hits.join('; ')}`);

    await drawer.getByText('Advanced settings', { exact: true }).click();
    await drawer.getByRole('button', { name: 'Edit assignment', exact: true }).click();
    await drawer.getByRole('heading', { name: /^Edit assignment/ }).waitFor();
    tight = await tightControls(drawerBody, MIN_GAP);
    assert(tight.length === 0, `assignment editor controls touch: ${tight.join('; ')}`);
    await drawer.getByRole('button', { name: 'Close', exact: true }).click();

    // The role editor's launch-mode pairs (Claude / Codex selects) share the same rhythm.
    await page.getByRole('tab', { name: 'Roles', exact: true }).click();
    await page.locator('.permissions-role-list__name', { hasText: 'Worker' }).click();
    const role = page.locator('.permission-role-page');
    await role.getByRole('button', { name: 'Duplicate role' }).click();
    await page
      .getByRole('dialog', { name: 'New role' })
      .getByRole('button', { name: 'Create' })
      .click();
    await role.getByRole('heading', { name: 'Worker copy', exact: true }).waitFor();
    await role
      .locator('summary')
      .filter({ hasText: /^More options$/ })
      .click();
    await role.getByRole('button', { name: 'Claude mode at launch' }).waitFor();
    await role.getByRole('button', { name: 'Codex mode at launch' }).waitFor();
    tight = await tightControls(role.locator('.permission-role-columns'), MIN_GAP);
    assert(tight.length === 0, `role editor controls touch: ${tight.join('; ')}`);
    hits = await overflow(page);
    assert(hits.length === 0, `the role editor overflows at 900px: ${hits.join('; ')}`);
    log('side panel keeps the spacing step');
  },
  { env, userDataDir },
);
