/**
 * The app bar under a real mouse and keyboard, signed out (network core §8, plan S1.1): the location
 * is the only thing that follows the picked agent and it opens search, the picture's menu holds Away
 * and Settings, and the update icon is there only while there is an update.
 *
 * Signed in: tools/storybook/checks/signed-in-app.mjs.
 */
import { assert, evaluateMain, openSession, runScenario } from '../../harness.mjs';
import { makeNavFixture, selectSession } from '../../helpers/nav-history-fixture.mjs';

const sendUpdate = (app, status) =>
  evaluateMain(
    app,
    ({ BrowserWindow }, message) => {
      for (const window of BrowserWindow.getAllWindows())
        window.webContents.send('to-webview', message);
    },
    { type: 'updateStatus', version: '9.9.9', ...status },
  );

/** Drawn, inside the window, and what a click in its middle would hit. */
const onTop = (locator) =>
  locator.evaluate((el) => {
    const box = el.getBoundingClientRect();
    const at = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
    return (
      box.width > 0 &&
      box.left >= 0 &&
      box.right <= window.innerWidth &&
      box.bottom <= window.innerHeight &&
      el.contains(at)
    );
  });
const focused = (locator) => locator.evaluate((el) => el === document.activeElement);

runScenario('app-bar', async ({ app, page }) => {
  const first = await openSession(page, { path: makeNavFixture() });
  const second = await openSession(page, { path: makeNavFixture() });
  const bar = page.locator('.topbar');
  const location = bar.locator('.location');
  const nameOf = (id) =>
    page.evaluate((sid) => window.__sessions.find((s) => s.id === sid).name, id);
  /** Everything in the bar but the location, and Back and Forward, which follow the history. */
  const rest = () =>
    bar.evaluate((el) => {
      const copy = el.cloneNode(true);
      for (const part of copy.querySelectorAll('.location, .topbar__nav')) part.remove();
      return copy.innerHTML;
    });

  await selectSession(page, first);
  await location.locator('.location__name', { hasText: await nameOf(first) }).waitFor();
  const before = await rest();
  await selectSession(page, second);
  await location.locator('.location__name', { hasText: await nameOf(second) }).waitFor();
  assert((await rest()) === before, 'picking another agent changes only the location');

  await location.click();
  const search = page.locator('.palette input');
  await search.waitFor();
  assert(await onTop(search), 'search opens on top');
  assert(await focused(search), 'search takes the keyboard');
  await page.keyboard.press('Escape');
  await search.waitFor({ state: 'detached' });

  const picture = bar.getByRole('button', { name: 'You', exact: true });
  const menus = page.getByRole('menu');
  await picture.click();
  await menus.waitFor();
  assert(await onTop(menus), 'the picture menu is on top');
  const [menuBox, pictureBox] = [await menus.boundingBox(), await picture.boundingBox()];
  assert(
    menuBox.y >= pictureBox.y + pictureBox.height - 1 &&
      menuBox.y < pictureBox.y + pictureBox.height + 16 &&
      menuBox.x < pictureBox.x + pictureBox.width &&
      menuBox.x + menuBox.width > pictureBox.x,
    `the picture menu is under the picture: ${JSON.stringify({ menuBox, pictureBox })}`,
  );
  await page.getByRole('menuitem', { name: 'Away' }).hover();
  const hour = page.getByRole('menuitem', { name: 'For 1 hour' });
  await hour.waitFor();
  assert(await onTop(menus.last()), 'the Away choices are on top');
  await hour.click();
  const away = bar.getByRole('button', { name: /^You, Away until / });
  await away.waitFor();
  assert(await away.locator('.account__moon').isVisible(), 'the picture shows a moon while away');

  await away.focus();
  await page.keyboard.press('Enter');
  await menus.waitFor();
  await page.waitForFunction(() => {
    const active = document.querySelector('[role="menu"]')?.getAttribute('aria-activedescendant');
    return active && document.getElementById(active)?.textContent === "I'm back";
  });
  await page.keyboard.press('Enter');
  await picture.waitFor();

  await picture.focus();
  await page.keyboard.press('Enter');
  await menus.waitFor();
  await page.getByRole('menuitem', { name: 'Settings' }).click();
  const settings = page.getByRole('region', { name: 'Settings' });
  await settings.waitFor();
  assert(await onTop(settings), 'Settings is on top');
  await page.keyboard.press('Escape');
  await settings.waitFor({ state: 'detached' });
  assert(await focused(picture), 'closing Settings returns to the picture');

  const update = bar.locator('[data-update]');
  assert((await update.count()) === 0, 'no update, no icon');
  await sendUpdate(app, { status: 'downloading', percent: 40 });
  await update.waitFor();
  assert((await update.textContent()) === '40%', 'the icon carries the progress');
  assert(await onTop(update), 'the update icon is on top');
  const card = page.locator('.update-card[data-update-toast]');
  await sendUpdate(app, { status: 'ready' });
  await card.waitFor();
  await card.getByRole('button', { name: 'Dismiss' }).click();
  await card.waitFor({ state: 'detached' });
  await bar.getByRole('button', { name: 'Update ready' }).click();
  await card.waitFor();
  assert(await onTop(card), 'the icon brings the update back on top');
});
