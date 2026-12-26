import assert from 'node:assert/strict';

/**
 * The signed-in app under a real mouse and keyboard, against the made-up network: Electron cannot
 * start signed in, so no scenario in test/e2e reaches these screens.
 */
const frame = 'components-shell-dashboardframe--';
const dashboard = 'screens-dashboard--';

export async function open(page, origin, story, width = 1440) {
  await page.setViewportSize({ width, height: 900 });
  await page.goto(`${origin}/iframe.html?id=${story}&viewMode=story&globals=theme:liquid-night`);
  await page.waitForFunction(() => {
    const { storyReady, storyError } = document.documentElement.dataset;
    return storyReady === 'true' || storyError !== undefined;
  });
  assert.equal(await page.evaluate(() => document.documentElement.dataset.storyError), undefined);
}

export const button = (page, name) => page.getByRole('button', { name, exact: true });
/** Its name carries its count too. */
const section = (page, name) => page.getByRole('button', { name: new RegExp(`^${name}`) });

export async function assertOnTop(locator, what) {
  const state = await locator.evaluate((el) => {
    const box = el.getBoundingClientRect();
    const at = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
    return {
      drawn: box.width > 0 && box.height > 0,
      covered: !el.contains(at),
      inside:
        box.left >= 0 &&
        box.top >= 0 &&
        box.right <= window.innerWidth &&
        box.bottom <= window.innerHeight,
    };
  });
  assert.deepEqual(state, { drawn: true, covered: false, inside: true }, what);
}

/** The menu belongs to its button: right below it, and overlapping it sideways. */
export async function assertUnder(menu, trigger, what) {
  const [m, t] = [await menu.boundingBox(), await trigger.boundingBox()];
  const gap = m.y - (t.y + t.height);
  assert.ok(gap >= -1 && gap < 16, `${what}: ${gap}px below its button`);
  assert.ok(m.x <= t.x + t.width && m.x + m.width >= t.x, `${what}: beside its button`);
}

export const focused = (locator) => locator.evaluate((el) => el === document.activeElement);
const heading = (page) => page.locator('h1:visible').textContent();

async function headerMenus(page, origin) {
  await open(page, origin, `${frame}one-space`);
  for (const name of ['Filter', 'View', 'More']) {
    const trigger = button(page, name);
    await trigger.click();
    const menu = page.getByRole('menu');
    await menu.waitFor();
    await assertOnTop(menu, name);
    await assertUnder(menu, trigger, name);
    await page.keyboard.press('Escape');
    await menu.waitFor({ state: 'detached' });
    assert.ok(await focused(trigger), `${name}: Escape must return to its button`);
  }
}

async function sectionsKeepTheirState(page, origin) {
  await open(page, origin, `${frame}one-space`);
  await button(page, 'Search').click();
  await page.keyboard.type('pay');
  await section(page, 'Machines').click();
  await section(page, 'Agents').click();
  assert.equal(await page.getByRole('textbox').inputValue(), 'pay');
  const content = page.locator('.dash__content:visible');
  await content.hover();
  await page.mouse.wheel(0, 500);
  await page.waitForFunction(() =>
    [...document.querySelectorAll('.dash__content')].some((el) => el.scrollTop > 100),
  );
  const top = await content.evaluate((el) => el.scrollTop);
  await section(page, 'People').click();
  await section(page, 'Agents').click();
  assert.equal(await content.evaluate((el) => el.scrollTop), top);
}

async function narrowNavigation(page, origin) {
  await open(page, origin, `${frame}all-agents`, 1023);
  const sections = button(page, 'Sections');
  const nav = page.getByRole('navigation');
  await sections.click();
  await nav.waitFor();
  await assertOnTop(nav, 'narrow navigation');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await nav.waitFor({ state: 'detached' });
  assert.equal(await heading(page), 'shop');
  await sections.click();
  await nav.waitFor();
  await page.mouse.click(900, 600);
  await nav.waitFor({ state: 'detached' });
}

async function switchViews(page, origin) {
  await open(page, origin, `${dashboard}editor-signed-in`);
  await page.locator('.xterm-screen').first().waitFor();
  const sizes = () =>
    page.evaluate(() =>
      ['.workbench', '.xterm-screen'].map((selector) => {
        const { x, y, width, height } = document.querySelector(selector).getBoundingClientRect();
        return [x, y, width, height];
      }),
    );
  const before = await sizes();
  const toggles = page.locator('.right-rail [data-right-view]');
  // A press or a Tab can reach a toggle: it is what a pointer lands on, and nothing has it inert.
  const reachable = () =>
    toggles.evaluateAll(
      (all) =>
        all.filter((el) => {
          const { x, y, width, height } = el.getBoundingClientRect();
          return (
            !el.closest('[inert]') &&
            el.contains(document.elementFromPoint(x + width / 2, y + height / 2))
          );
        }).length,
    );
  assert.equal(await reachable(), 3, 'Editor has its panel toggles');
  await button(page, 'Dashboard').click();
  assert.equal(await reachable(), 0, 'they have nothing to toggle over Dashboard');
  assert.equal(await toggles.count(), 3, 'the rail stays with the Editor under Dashboard');
  await assertOnTop(page.locator('.dash'), 'Dashboard');
  assert.ok(await focused(button(page, 'Dashboard')), 'focus must stay on the switch');
  assert.deepEqual(await sizes(), before, 'Editor must keep its size under Dashboard');
  await section(page, 'Machines').click();
  await page.keyboard.press('Alt+ArrowLeft');
  await page.waitForFunction(
    () =>
      [...document.querySelectorAll('h1')].find((el) => el.checkVisibility())?.textContent ===
      'Agents',
  );
  await page.keyboard.press('Alt+ArrowLeft');
  await page.waitForFunction(() => document.querySelector('.dash')?.hidden);
}

async function pictureMenu(page, origin) {
  await open(page, origin, `${dashboard}editor-signed-in`);
  const picture = button(page, 'Alex');
  await picture.click();
  const menus = page.getByRole('menu');
  await menus.waitFor();
  await assertOnTop(menus, 'picture menu');
  await assertUnder(menus, picture, 'picture menu');
  await page.getByRole('menuitem', { name: 'Away' }).hover();
  const hour = page.getByRole('menuitem', { name: 'For 1 hour' });
  await hour.waitFor();
  await assertOnTop(menus.last(), 'Away menu');
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await menus.first().waitFor({ state: 'detached' });
  assert.ok(await focused(picture), 'Escape must return to the picture');
  await page.keyboard.press('Enter');
  await menus.waitFor();
  await page.getByRole('menuitem', { name: 'Settings' }).click();
  await page.getByRole('region', { name: 'Settings' }).waitFor();
}

async function bellOpensOverDashboard(page, origin) {
  await open(page, origin, `${dashboard}signed-in`);
  const list = page.getByRole('dialog', { name: 'Needs you' });
  // On a phone the bell is in the section's own header.
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 900 });
    const bell = page.getByRole('button', { name: /^Needs you/ });
    await bell.waitFor();
    assert.equal(await bell.count(), 1, `one bell at ${width}px`);
    assert.equal(await list.count(), 0, 'the list never opens by itself');
    await bell.click();
    await list.waitFor();
    await assertOnTop(list, `Needs you at ${width}px`);
    await assertUnder(list, bell, `Needs you at ${width}px`);
    await page.keyboard.press('Escape');
    await list.waitFor({ state: 'detached' });
    assert.ok(await focused(bell), 'Escape must return to the bell');
  }
}

async function locationSearches(page, origin) {
  await open(page, origin, `${dashboard}editor-signed-in`);
  const location = page.getByRole('button', { name: /Search sessions, agents, files$/ });
  await assertOnTop(location, 'location');
  await location.click();
  const search = page.locator('.palette input');
  await search.waitFor();
  await assertOnTop(search, 'search');
  assert.ok(await focused(search), 'search must take the keyboard');
}

async function signOutAsksFirst(page, origin) {
  await open(page, origin, `${dashboard}signed-in`);
  const picture = button(page, 'Alex');
  const dialog = page.getByRole('alertdialog', { name: 'Sign out?' });
  await picture.click();
  await page.getByRole('menuitem', { name: 'Sign out' }).click();
  await dialog.waitFor();
  await assertOnTop(dialog, 'Sign out');
  const box = await dialog.boundingBox();
  assert.ok(Math.abs(box.x + box.width / 2 - 720) < 2, 'the dialog is in the middle');
  await button(page, 'Cancel').click();
  await dialog.waitFor({ state: 'detached' });
  assert.ok(await focused(picture), 'Cancel must return to the picture');
  await page.keyboard.press('Enter');
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  await dialog.waitFor();
  const remove = dialog.getByRole('checkbox');
  if (await remove.count()) {
    assert.equal(await remove.isChecked(), false, 'removing the computer is never the default');
    for (let i = 0; i < 4 && !(await focused(remove)); i++) await page.keyboard.press('Tab');
    await page.keyboard.press('Space');
    assert.equal(await remove.isChecked(), true);
  }
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'detached' });
  assert.ok(await focused(picture), 'Escape must return to the picture');
}

async function backStaysUnderDialogs(page, origin) {
  await open(page, origin, `${dashboard}signed-in`);
  await section(page, 'Machines').click();
  await page.waitForFunction(
    () =>
      [...document.querySelectorAll('h1')].find((el) => el.checkVisibility())?.textContent ===
      'Machines',
  );
  await button(page, 'Alex').click();
  await page.getByRole('menuitem', { name: 'Sign out' }).click();
  const dialog = page.getByRole('alertdialog');
  await dialog.waitFor();
  await page.keyboard.press('Alt+ArrowLeft');
  assert.equal(await heading(page), 'Machines', 'Back must wait for the dialog');
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'detached' });
  await page.keyboard.press('Alt+ArrowLeft');
  await page.waitForFunction(
    () =>
      [...document.querySelectorAll('h1')].find((el) => el.checkVisibility())?.textContent ===
      'Agents',
  );
}

async function shareOpensFromAnAgent(page, origin) {
  await open(page, origin, `${dashboard}agents`);
  const row = page.locator('.dash [role="treeitem"]:visible').first();
  await row.click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Share' }).click();
  const dialog = page.getByRole('dialog', { name: /^Share/ });
  await dialog.waitFor();
  await assertOnTop(dialog, 'Share');
  const search = page.locator('.palette:visible');
  await page.keyboard.press('Control+p');
  await page.waitForTimeout(300);
  assert.equal(await search.count(), 0, 'shortcuts must wait for the dialog');
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'detached' });
  await page.keyboard.press('Control+p');
  await search.waitFor();
}

async function anAgentStillLoadingSaysSo(page, origin) {
  await open(page, origin, `${dashboard}agents`);
  const row = page.locator('.dash [role="treeitem"]:visible').first();
  await row.click();
  const notice = page.getByText(/is still loading$/);
  await notice.waitFor();
  await assertOnTop(notice, 'the notice');
}

async function aClickLeavesNoRing(page, origin) {
  await open(page, origin, `${dashboard}agents`);
  const space = page.locator('.dash__nav').getByRole('button', { name: /^shop/ });
  const ring = () =>
    page.evaluate(() => {
      const el = document.activeElement;
      const { boxShadow, outlineStyle } = getComputedStyle(el);
      return boxShadow !== 'none' || outlineStyle !== 'none';
    });
  await space.click();
  await page.keyboard.press('Shift');
  assert.ok(await focused(space), 'the space keeps the keyboard');
  assert.equal(await ring(), false, 'a clicked space has no ring, Shift or not');
  await page.keyboard.press('ArrowDown');
  assert.equal(await ring(), true, 'the arrow keys show where the keyboard went');
}

async function aSpaceHasItsMenu(page, origin) {
  await open(page, origin, `${frame}one-space`);
  const space = page.locator('.dash__nav').getByRole('button', { name: /^shop/ });
  const box = await space.boundingBox();
  const menu = page.getByRole('menu');
  await page.mouse.click(box.x + 30, box.y + 10, { button: 'right' });
  await menu.waitFor();
  await assertOnTop(menu, 'the menu of a space');
  const at = await menu.boundingBox();
  assert.ok(Math.abs(at.x - box.x - 30) < 4 && Math.abs(at.y - box.y - 10) < 4, 'at the pointer');
  await page.keyboard.press('Escape');
  await menu.waitFor({ state: 'detached' });
  await space.focus();
  await page.keyboard.press('Shift+F10');
  await menu.waitFor();
  await assertUnder(menu, space, 'the menu key');
  await page.keyboard.press('Enter');
  await menu.waitFor({ state: 'detached' });
  assert.ok(await focused(space), 'the keyboard is back on the space');

  // A finger that stays down, on a phone.
  await open(page, origin, `${frame}one-space`, 390);
  const place = page.locator('.dash__places').getByRole('button', { name: 'shop' });
  const spot = await place.boundingBox();
  const touch = await page.context().newCDPSession(page);
  const finger = { x: spot.x + spot.width / 2, y: spot.y + spot.height / 2 };
  await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [finger] });
  await menu.waitFor();
  await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await page.waitForTimeout(300);
  await assertOnTop(menu, 'the menu after a long press');
}

async function linksReplacedOpensByItself(page, origin) {
  await open(page, origin, 'pages-links-replaced-notice--invites-over-it');
  const dialogs = page.getByRole('dialog');
  await assertOnTop(dialogs.last(), 'Invite');
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => document.querySelectorAll('[role="dialog"]').length === 1);
  await assertOnTop(dialogs.first(), 'the replaced links');
  assert.ok(await focused(button(page, 'Invite Sam')), 'Invite must return to its button');
  await page.keyboard.press('Escape');
  await dialogs.waitFor({ state: 'detached' });
}

export const signedInChecks = [
  ['Dashboard header menus open under their buttons', headerMenus],
  ['a section keeps its filter and scroll', sectionsKeepTheirState],
  ['the narrow navigation opens over the section and closes', narrowNavigation],
  ['Dashboard covers Editor and Back returns to it', switchViews],
  ['the picture menu opens under the picture', pictureMenu],
  ['the bell opens its list over Dashboard, on a phone too', bellOpensOverDashboard],
  ['the location opens search', locationSearches],
  ['Sign out asks first, and Cancel returns to the picture', signOutAsksFirst],
  ['a place picked with the mouse grows no ring', aClickLeavesNoRing],
  ['a space has its menu under the mouse, the keyboard and a finger', aSpaceHasItsMenu],
  ['the replaced links open by themselves, with Invite over them', linksReplacedOpensByItself],
  ['Back waits for an open dialog', backStaysUnderDialogs],
  ['Share opens over Dashboard from an agent', shareOpensFromAnAgent],
  ['an agent this window does not hold yet says it is loading', anAgentStillLoadingSaysSo],
];
