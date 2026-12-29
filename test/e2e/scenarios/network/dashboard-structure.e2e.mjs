import assert from 'node:assert/strict';
import { finishScenario, phase, pollUntil, showRightView } from '../../harness.mjs';
import { ECHO_AGENT } from '../../helpers/net-helpers.mjs';
import { twoEngines } from '../../helpers/two-engines.mjs';
import { visibleBox } from '../../helpers/visible-box.mjs';
import { webAccount, webCloud } from '../../helpers/web-account.mjs';

const AGENT = 'Dashboard structure probe';
const SECTIONS = ['Agents', 'Machines', 'People', 'Library'];
const wide = { width: 1440, height: 900 };
const narrow = { width: 920, height: 900 };
const phone = { width: 390, height: 844 };

// The agent bar, the bottom bar, and the right panel with its rail.
const chrome = (page) => ({
  'agent bar': page.getByRole('group', { name: /^Session controls for / }),
  'bottom bar': page.locator('[data-status-bar]'),
  'right panel': page.locator('#right-pane'),
  'right rail': page.getByRole('group', { name: 'Agent views', exact: true }),
});

async function oneSwitch(page) {
  for (const name of ['Dashboard', 'Editor'])
    assert.equal(
      await page.getByRole('radio', { name, exact: true }).filter({ visible: true }).count(),
      1,
      `one ${name} switch`,
    );
}

async function dashboardOnly(page) {
  await oneSwitch(page);
  await noEditorChrome(page);
}

async function noEditorChrome(page) {
  for (const [name, locator] of Object.entries(chrome(page)))
    assert.equal(await locator.filter({ visible: true }).count(), 0, `${name} in Dashboard`);
}

/** Real Tab presses only, so a control left out of the tab order fails here. */
async function tabTo(page, locator, name, key = 'Tab') {
  await locator.waitFor({ state: 'visible' });
  for (let i = 0; i < 150; i++) {
    if (await locator.evaluate((element) => element === document.activeElement)) return;
    // A focused terminal keeps Tab for the agent.
    const inTerminal = await page.evaluate(() =>
      document.activeElement?.classList.contains('xterm-helper-textarea'),
    );
    await page.keyboard.press(inTerminal ? 'Control+`' : key);
  }
  assert.fail(`Tab never reached ${name}`);
}

async function onTop(page, locator, name) {
  const box = await visibleBox(page, locator, name);
  assert(
    await locator.evaluate(
      (element, { x, y }) => element.contains(document.elementFromPoint(x, y)),
      { x: box.x + box.width / 2, y: box.y + box.height / 2 },
    ),
    `${name} is covered`,
  );
  return box;
}

/** The navigation is one tab stop; the arrow keys move inside it. */
async function arrowTo(page, nav, section) {
  const current = nav.locator('[aria-current="page"]');
  if (!(await nav.evaluate((element) => element.contains(document.activeElement))))
    await tabTo(page, current, 'the Dashboard navigation');
  const target = nav.getByRole('button', { name: new RegExp(`^${section}\\b`) }).first();
  await page.keyboard.press('Home');
  for (let i = 0; i < 40; i++) {
    if (await target.evaluate((element) => element === document.activeElement)) break;
    await page.keyboard.press('ArrowDown');
  }
  assert(
    await target.evaluate((element) => element === document.activeElement),
    `arrows never reached ${section}`,
  );
  await onTop(page, target, `${section} navigation`);
  await page.keyboard.press('Enter');
}

async function content(page, section) {
  const region = page.getByRole('region', { name: section, exact: true });
  await region.waitFor();
  return region;
}

/**
 * Searching leaves the one machine with that agent, first in the table and so under the open
 * navigation: the page's own controls must not paint over it.
 */
async function coversThePage(page, nav, sections) {
  const openNavigation = async () => {
    await tabTo(page, sections.filter({ visible: true }), 'Sections');
    await page.keyboard.press('Enter');
    await nav.waitFor();
  };
  await openNavigation();
  await arrowTo(page, nav, 'Machines');
  const machines = await content(page, 'Machines');
  await tabTo(page, machines.getByRole('button', { name: 'Search', exact: true }), 'Search');
  await page.keyboard.press('Enter');
  const field = machines.getByRole('textbox', { name: 'Search Machines', exact: true });
  await field.waitFor();
  assert(
    await field.evaluate((element) => element === document.activeElement),
    'the opened search has the keyboard',
  );
  await page.keyboard.type(AGENT);
  await machines.locator('.machine-row').nth(1).waitFor({ state: 'detached' });
  await openNavigation();
  for (const section of SECTIONS)
    await onTop(
      page,
      nav.getByRole('button', { name: new RegExp(`^${section}\\b`) }).first(),
      `${section} navigation`,
    );
  await page.keyboard.press('Escape');
  await nav.waitFor({ state: 'hidden' });
  await tabTo(page, field, 'the Machines search', 'Shift+Tab');
  await page.keyboard.press('Escape');
}

async function structure(page, shell) {
  const nav = page.getByRole('navigation', { name: 'Dashboard', exact: true });
  const sections = page.getByRole('button', { name: 'Sections', exact: true });
  const views = page.getByRole('radiogroup', { name: 'View', exact: true });

  phase(`${shell}: the Editor has the surfaces the Dashboard must not have`);
  await page.setViewportSize(wide);
  await page.locator('.termhost:visible .xterm-screen').waitFor();
  await showRightView(page, 'files');
  for (const [name, locator] of Object.entries(chrome(page)))
    assert.equal(await locator.filter({ visible: true }).count(), 1, `${name} in the Editor`);
  await oneSwitch(page);

  phase(`${shell}: wide Dashboard has a side navigation and every section by keyboard`);
  await tabToSwitch(page, views, 'Dashboard');
  await page.keyboard.press('Enter');
  await nav.waitFor();
  assert.equal(await nav.count(), 1);
  assert.equal(await sections.count(), 0);
  for (const section of SECTIONS) {
    await arrowTo(page, nav, section);
    const region = await content(page, section);
    const left = await nav.boundingBox();
    const right = await region.boundingBox();
    assert(left.x + left.width <= right.x + 1, `${section} is beside the navigation`);
    await dashboardOnly(page);
  }

  phase(`${shell}: narrow Dashboard opens the side navigation from Sections`);
  await page.setViewportSize(narrow);
  await nav.waitFor({ state: 'hidden' });
  await coversThePage(page, nav, sections);
  for (const section of SECTIONS) {
    await tabTo(page, sections.filter({ visible: true }), 'Sections');
    await onTop(page, sections.filter({ visible: true }), 'Sections');
    await page.keyboard.press('Enter');
    await nav.waitFor();
    assert.equal(await nav.count(), 1);
    await arrowTo(page, nav, section);
    await nav.waitFor({ state: 'hidden' });
    await content(page, section);
    await dashboardOnly(page);
  }

  phase(`${shell}: phone Dashboard has one section navigation`);
  await page.setViewportSize(phone);
  await page.locator('.dash[data-size="phone"]:visible').waitFor();
  // The phone Dashboard covers the app bar (NT6), switch included.
  const switches = page.getByRole('radio', { name: /^(Dashboard|Editor)$/ });
  assert.equal(await switches.filter({ visible: true }).count(), 0);
  assert.equal(await nav.count(), 1);
  assert.equal(await sections.count(), 0);
  for (const section of SECTIONS) {
    const tab = nav.getByRole('button', { name: section, exact: true });
    await tabTo(page, tab, `${section} tab`);
    await onTop(page, tab, `${section} tab`);
    await page.keyboard.press('Enter');
    await content(page, section);
    await noEditorChrome(page);
  }

  phase(`${shell}: the Editor comes back by keyboard`);
  await page.setViewportSize(wide);
  await tabToSwitch(page, views, 'Editor');
  await page.keyboard.press('Enter');
  await page.locator('.termhost:visible .xterm-screen').waitFor();
  await nav.waitFor({ state: 'hidden' });
  await oneSwitch(page);
}

async function tabToSwitch(page, views, name) {
  const button = views.getByRole('radio', { name, exact: true });
  // The switch is in the top bar: backwards, so the way there never enters the terminal again.
  // It is one tab stop, on the view shown; an arrow reaches the other.
  await tabTo(page, views.getByRole('radio', { checked: true }), 'the view switch', 'Shift+Tab');
  await page.keyboard.press(name === 'Dashboard' ? 'ArrowLeft' : 'ArrowRight');
  await onTop(page, button, `${name} switch`);
}

async function run({ page, cloud, peer, remote, directory }) {
  const { sessionId } = await peer.c2.call('sessions.create', {
    agentId: ECHO_AGENT,
    home: peer.work,
    name: AGENT,
  });
  assert((await peer.c2.call('sessions.start', { sessionId })).ok);
  assert(
    await pollUntil(
      async () =>
        (await directory()).sessions.some(
          (row) => row.machine === remote && row.session === sessionId,
        ),
      30000,
    ),
    'The second Engine did not publish the agent',
  );
  const open = (at) =>
    at
      .getByRole('region', { name: 'Agents', exact: true })
      .locator('.agent-row')
      .filter({ hasText: AGENT })
      .click();

  const dashboardSwitch = (at) =>
    at
      .getByRole('radiogroup', { name: 'View', exact: true })
      .getByRole('radio', { name: 'Dashboard', exact: true });

  await dashboardSwitch(page).click();
  await open(page);
  await structure(page, 'Desktop');

  await webAccount(
    'dashboard-structure',
    async ({ page: web, login }) => {
      await login();
      // The account's last view follows the person here, and Desktop left it in Editor.
      await dashboardSwitch(web).click();
      await open(web);
      await structure(web, 'Browser');
    },
    cloud,
  );
}

let code = 0;
try {
  await twoEngines('dashboard-structure', run, { createCloud: webCloud });
} catch (error) {
  console.error(error);
  code = 1;
}
await finishScenario(code);
