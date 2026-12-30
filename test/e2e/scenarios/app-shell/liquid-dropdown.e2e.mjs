/**
 * A list runs out of what opened it and is one shape with it: a field picker, a "…" menu, a row's
 * "…" menu and a right-click menu, with a real mouse and keyboard. In place, in sight, no gap, and one colour on
 * both sides of the join, at rest and on the way.
 */
import {
  assert,
  captureHiddenWindow,
  motionAtRest,
  openAccountSettings,
  openSession,
  pollUntil,
  runScenario,
  settingsGone,
} from '../../harness.mjs';
import { pretendGpu, stoppableClock } from '../../helpers/motion-page.mjs';
import { sampleProject } from '../../helpers/sample-project.mjs';

// A menu that has gone fades in a copy, which is the marked element itself when it stood in the body.
const MENU = '.popover:not([data-farewell], [data-farewell] *)';
const tick = (page, ms) => page.evaluate((time) => window.__tick(time), ms);

/** Colours of points of the window as it is painted. */
async function colours(app, page, points) {
  const picture = await captureHiddenWindow(app);
  assert(picture, 'the window can be captured');
  return page.evaluate(
    async ({ data, at }) => {
      const image = new Image();
      image.src = `data:image/png;base64,${data}`;
      await image.decode();
      const canvas = new OffscreenCanvas(image.width, image.height).getContext('2d');
      canvas.drawImage(image, 0, 0);
      const scale = image.width / window.innerWidth;
      return at.map(([x, y]) =>
        [...canvas.getImageData(Math.floor(x * scale), Math.floor(y * scale), 1, 1).data].slice(
          0,
          3,
        ),
      );
    },
    { data: picture, at: points },
  );
}
const isAlike = (a, b) => a.every((channel, i) => Math.abs(channel - b[i]) <= 2);

/** Every pixel across the join, under the pressed place, has the control's colour. */
async function assertOneColour(app, page, host, x, side, when) {
  const seam = side === 'below' ? host.y + host.height : host.y;
  const out = side === 'below' ? 1 : -1;
  const points = [-6, -2, -1, 0, 1, 2, 4].map((by) => [x, seam + by * out + 0.5]);
  const [own, ...others] = await colours(app, page, points);
  for (const [i, colour] of others.entries())
    assert(
      isAlike(own, colour),
      `${when}: ${JSON.stringify(points[i + 1])} is ${colour}, the control is ${own}`,
    );
}

async function assertJoined(page, host, side, what) {
  const menu = await page.locator(MENU).boundingBox();
  assert(menu, `${what}: the list is there`);
  const gap = side === 'below' ? menu.y - (host.y + host.height) : host.y - (menu.y + menu.height);
  assert(Math.abs(gap) < 1, `${what}: no gap to its control (${gap}px)`);
  assert(
    Math.abs(menu.x - host.x) < 1 || Math.abs(menu.x + menu.width - host.x - host.width) < 1,
    `${what}: one side is in line with the control`,
  );
  const size = page.viewportSize() ?? (await page.evaluate(() => ({ height: innerHeight })));
  assert(menu.y >= 0 && menu.y + menu.height <= size.height, `${what}: all of it is in the window`);
  return menu;
}

const isPouring = (page) =>
  page.evaluate(() => document.querySelector('canvas[data-motion="pour"]') !== null);

/** Opens it with the clock stopped, looks at it on its way, and lets it come to rest. */
async function openSlowly({ app, page }, act, { host, x, side }, what) {
  await page.evaluate(() => window.__hold());
  await act();
  // The clock stands still, and the motion begins with the next layout.
  assert(await pollUntil(() => isPouring(page), 5000), `${what}: it moves`);
  await tick(page, 160);
  if (host) await assertOneColour(app, page, host, x, side, `${what}, on its way`);
  await page.evaluate(() => window.__free());
  await motionAtRest(page, what);
  if (host) await assertOneColour(app, page, host, x, side, `${what}, at rest`);
}
const gone = (page, what) =>
  pollUntil(async () => (await page.locator(MENU).count()) === 0, 5000).then((isGone) =>
    assert(isGone, `${what}: it is closed`),
  );
const lit = (page) => page.locator(`${MENU} .ctxmenu__item--active`).textContent();

await runScenario('liquid-dropdown', async ({ app, page }) => {
  await page.addInitScript(pretendGpu);
  await page.addInitScript(stoppableClock);
  await page.reload();
  await openSession(page, { path: sampleProject() });
  await openAccountSettings(page);
  const field = page.locator('.settings__pane .selectfield').first();
  const host = await field.boundingBox();
  const press = { x: host.x + 40, y: host.y + host.height / 2 };

  // The motion's code comes when the page is idle.
  const ready = await pollUntil(async () => {
    await page.evaluate(() => window.__drawn.clear());
    await page.mouse.click(press.x, press.y);
    await page.locator(MENU).waitFor();
    await page.keyboard.press('Escape');
    await gone(page, 'the first list');
    await motionAtRest(page, 'the first list');
    return page.evaluate(() => window.__drawn.has('pour'));
  }, 20000);
  assert(ready, 'a list that opens moves');

  const down = { host, x: press.x, side: 'below' };
  await openSlowly({ app, page }, () => page.mouse.click(press.x, press.y), down, 'a field');
  const list = await assertJoined(page, host, 'below', 'a field');
  assert(Math.abs(list.width - host.width) < 1, 'the list has the straight sides of its field');
  assert((await field.getAttribute('aria-expanded')) === 'true', 'the field says it is open');
  assert(
    (await page.locator(`${MENU} .ctxmenu__item[aria-current] > .ctxmenu__check`).count()) === 1,
    'the present value has the check',
  );
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowDown');
  const second = await page.locator(`${MENU} .ctxmenu__item`).nth(1).textContent();
  assert((await lit(page)) === second, 'the arrow keys go through the rows');
  await page.mouse.click(press.x, press.y);
  await gone(page, 'pressing the field again');
  await motionAtRest(page, 'pressing the field again');
  assert(await field.evaluate((element) => !element.style.background), 'the field is itself again');

  // A row is pressed while the list is still on its way.
  await page.evaluate(() => window.__hold());
  await page.mouse.click(press.x, press.y);
  assert(await pollUntil(() => isPouring(page), 5000), 'the list is on its way');
  await tick(page, 60);
  const row = await page.locator(`${MENU} .ctxmenu__item`).nth(1).boundingBox();
  await page.mouse.click(row.x + 30, row.y + row.height / 2);
  await page.evaluate(() => window.__free());
  await gone(page, 'a pick');
  assert(
    (await field.locator('.selectfield__value').textContent()) === second,
    'a press while the list opens counts',
  );
  await motionAtRest(page, 'a pick');

  // At the lower end of the window it opens upward.
  await field.evaluate((element) => {
    // Out of its row it would start at the end of the column, partly outside the window.
    element.style.left = `${element.getBoundingClientRect().left}px`;
    element.style.position = 'fixed';
    element.style.bottom = '20px';
  });
  const low = await field.boundingBox();
  const up = { host: low, x: low.x + 40, side: 'above' };
  await openSlowly(
    { app, page },
    () => page.mouse.click(low.x + 40, low.y + low.height / 2),
    up,
    'a field at the end',
  );
  await assertJoined(page, low, 'above', 'a field at the end');
  await page.keyboard.press('Escape');
  await gone(page, 'Escape');
  await field.evaluate((element) => element.removeAttribute('style'));
  await motionAtRest(page, 'Escape');
  await page.keyboard.press('Escape');
  await settingsGone(page);
  await motionAtRest(page, 'the workbench');

  const more = page.locator('.viewmenu__trigger:visible').first();
  const button = await more.boundingBox();
  const centre = [button.x + button.width / 2, button.y + button.height / 2];
  const hung = { host: button, x: centre[0], side: 'below' };
  await openSlowly({ app, page }, () => page.mouse.click(...centre), hung, 'a "…" menu');
  await assertJoined(page, button, 'below', 'a "…" menu');
  await page.mouse.click(700, 500);
  await gone(page, 'a press outside');
  await motionAtRest(page, 'a press outside');
  await more.focus();
  await page.keyboard.press('Enter');
  await page.locator(MENU).waitFor();
  assert(
    await page.evaluate((menu) => !!document.activeElement?.closest(menu), MENU),
    'the keyboard opens it with the focus inside',
  );
  await page.keyboard.press('Escape');
  await gone(page, 'Escape in the menu');
  assert(await more.evaluate((element) => element === document.activeElement), 'focus is back');
  await motionAtRest(page, 'Escape in the menu');

  // A row's "…" and its row stay as they are while the menu is open.
  const bar = page.locator('.files__bar').first();
  const kebab = bar.locator('.files__bar-more');
  const corner = await kebab.boundingBox();
  const on = [corner.x + corner.width / 2, corner.y + corner.height / 2];
  const rowMenu = { host: corner, x: on[0], side: 'below' };
  await openSlowly({ app, page }, () => page.mouse.click(...on), rowMenu, 'a row "…" menu');
  await assertJoined(page, corner, 'below', 'a row "…" menu');
  await page.mouse.move(700, 500);
  assert((await kebab.getAttribute('aria-expanded')) === 'true', 'the row "…" says it is open');
  assert(
    (await kebab.evaluate((element) => getComputedStyle(element).opacity)) === '1',
    'the row "…" stays in sight',
  );
  await page.mouse.click(...on);
  await gone(page, 'a second press on the row "…"');
  assert(await kebab.evaluate((element) => element === document.activeElement), 'focus is on it');
  await motionAtRest(page, 'a second press on the row "…"');

  const agent = await page.locator('.session').first().boundingBox();
  const point = [agent.x + 60, agent.y + agent.height / 2];
  await openSlowly(
    { app, page },
    () => page.mouse.click(...point, { button: 'right' }),
    {},
    'a right-click menu',
  );
  const free = await page.locator(MENU).boundingBox();
  // A tall one is moved up until all of it is in the window.
  const start = Math.min(point[1], (await page.evaluate(() => innerHeight)) - 8 - free.height);
  assert(
    Math.abs(free.x - point[0]) < 2 && Math.abs(free.y - start) < 2,
    `a right-click menu stands at the pointer (${JSON.stringify(free)}, ${point})`,
  );
  assert(
    (await page.locator(MENU).getAttribute('data-joined')) === null,
    'a right-click menu is joined to nothing',
  );
  await page.keyboard.press('ArrowDown');
  assert(await lit(page), 'the arrow keys work in it');
  const parent = page.locator(`${MENU} .ctxmenu__item[aria-haspopup="menu"]`).first();
  await parent.hover();
  assert(
    await pollUntil(async () => (await page.locator(MENU).count()) === 2, 5000),
    'a submenu opens under the pointer',
  );
  await motionAtRest(page, 'a submenu');
  const sub = await page.locator(MENU).nth(1).boundingBox();
  assert(Math.abs(sub.x - (free.x + free.width)) < 1, 'a submenu stands at the side of its menu');
  const [own, theirs] = await colours(app, page, [
    [free.x + free.width - 4, sub.y + 12],
    [sub.x + 4, sub.y + 12],
  ]);
  assert(isAlike(own, theirs), `a submenu has its menu's colour (${own}, ${theirs})`);
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await gone(page, 'Escape at last');
  await motionAtRest(page, 'the end');
});
