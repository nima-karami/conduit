/**
 * Panels move when they open and close, and at rest nothing of that is left: the page paints itself
 * and looks the same with the motion on and off (plan 2026-12-25-final-design, Part B).
 *
 * The test machines draw without a GPU, where nothing moves. The page is told that there is one.
 */
import {
  assert,
  captureHiddenWindow,
  inMotion,
  motionAtRest,
  openSession,
  pollUntil,
  runScenario,
  showRightView,
} from '../../harness.mjs';
import { pretendGpu } from '../../helpers/motion-page.mjs';
import { sampleProject } from '../../helpers/sample-project.mjs';
import { systemMotion } from '../../helpers/still.mjs';

const project = sampleProject();

const files = (page) => page.locator('button[data-right-view="files"]');
/** Presses it and says whether a panel is moving two frames later. */
const pressAndLook = (button) =>
  button.evaluate(async (element) => {
    element.click();
    const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
    await frame();
    await frame();
    return document.querySelectorAll('canvas[data-motion]').length > 0;
  });

/** Does it and waits for the end. The motion must have drawn the panels of this layer. */
const moves = async (page, layer, what, act) => {
  await page.evaluate(() => window.__drawn.clear());
  await act();
  assert(
    await pollUntil(() => page.evaluate((name) => window.__drawn.has(name), layer), 8000),
    `${what}: it moves`,
  );
  await motionAtRest(page, what);
};
const stands = async (locator, what) => {
  const box = await locator.boundingBox();
  assert(box && box.width > 20 && box.height > 20, `${what}: it is there after the move`);
  const covered = await locator.evaluate((element) => {
    const { left, top, width, height } = element.getBoundingClientRect();
    const seen = document.elementFromPoint(left + width / 2, top + height / 2);
    const { opacity, maskImage } = getComputedStyle(element);
    return !element.contains(seen) || opacity !== '1' || maskImage !== 'none';
  });
  assert(!covered, `${what}: nothing covers it after the move`);
};

/** Out of 255: a rounded corner is drawn again after a move and rounds a step or two apart. */
const UNSEEN = 2;

/** The box two pictures differ in visibly, or null. */
const differs = (page, a, b) =>
  page.evaluate(
    async ({ pictures, unseen }) => {
      const [one, two] = await Promise.all(
        pictures.map(async (data) => {
          const image = new Image();
          image.src = `data:image/png;base64,${data}`;
          await image.decode();
          const { width, height } = image;
          const canvas = new OffscreenCanvas(width, height).getContext('2d');
          canvas.drawImage(image, 0, 0);
          return { width, height, data: canvas.getImageData(0, 0, width, height).data };
        }),
      );
      const xs = [];
      const ys = [];
      for (let i = 0; i < one.data.length; i += 4) {
        if ([0, 1, 2].every((c) => Math.abs(one.data[i + c] - two.data[i + c]) <= unseen)) continue;
        xs.push((i / 4) % one.width);
        ys.push(Math.floor(i / 4 / one.width));
      }
      if (one.width !== two.width || one.height !== two.height) return 'their size';
      if (!xs.length) return null;
      const span = (values) =>
        `${values.reduce((x, y) => Math.min(x, y), Infinity)}-${values.reduce((x, y) => Math.max(x, y), 0)}`;
      return `${xs.length} pixels, x ${span(xs)}, y ${span(ys)}`;
    },
    { pictures: [a, b], unseen: UNSEEN },
  );

await runScenario('panel-motion', async ({ app, page }) => {
  await page.addInitScript(pretendGpu);
  await page.reload();
  const session = await openSession(page, { path: project });
  await showRightView(page, 'files');
  await page.locator('#right-pane').waitFor();

  // The motion's code comes when the page is idle.
  const ready = await pollUntil(async () => {
    const moved = await pressAndLook(files(page));
    await motionAtRest(page, 'a panel');
    return moved;
  }, 20000);
  assert(ready, 'a panel that opens or closes moves');

  if (await page.locator('#right-pane').isVisible()) {
    await files(page).click();
    await motionAtRest(page, 'closing');
  }
  await page.evaluate((id) => {
    window.__resizes = 0;
    window.__terms[id].onResize(() => window.__resizes++);
  }, session);

  assert(await pressAndLook(files(page)), 'the right panel moves as it opens');
  await page.getByRole('button', { name: 'More for Files', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Search in files', exact: true }).click();
  const search = page.getByPlaceholder('Search in files');
  const lit = () =>
    page.evaluate(() => {
      const box = document.activeElement.closest('.searchbox');
      return box ? getComputedStyle(box).boxShadow !== 'none' : null;
    });
  assert((await lit()) === false, 'a search field the mouse opened has the caret and no ring');
  await search.click();
  await page.keyboard.type('abc');
  assert((await search.inputValue()) === 'abc', 'a field takes text while its panel arrives');
  await motionAtRest(page, 'opening');
  assert(
    await search.evaluate((field) => field === document.activeElement),
    'the focus stays when the move ends',
  );
  await search.fill('');
  // The terminal is fitted a moment after the panels rest. A second fit would show in the count
  // taken after Settings.
  await pollUntil(() => page.evaluate(() => window.__resizes > 0), 5000);

  const view = (name) => page.getByRole('button', { name, exact: true });
  const terminal = page.locator('.termpane').filter({ visible: true }).first();
  await page.locator('.account').click();
  await motionAtRest(page, 'the menu that leads to Settings');
  await moves(page, 'page', 'Editor to Settings', () =>
    page.getByRole('menuitem', { name: 'Settings' }).click(),
  );
  await stands(page.locator('.settings-page'), 'Settings');
  await moves(page, 'page', 'Settings to Editor', () =>
    page.locator('.settings-page__back').click(),
  );
  await stands(terminal, 'the terminal');
  const resizes = await page.evaluate(() => window.__resizes);
  assert(
    resizes === 1,
    `the terminal is resized once for the panel's move and never for a change of page, not ${resizes} times`,
  );

  // Each change comes while the one before is still moving.
  await moves(page, 'page', 'to Settings, back and there again', async () => {
    for (let i = 0; i < 2; i++) {
      await page.keyboard.press('Control+,');
      await page.locator('.settings-page__back').click();
    }
  });
  await stands(terminal, 'the terminal after changes that were interrupted');
  assert(
    (await page.evaluate(() => window.__resizes)) === resizes,
    'interrupted changes resize no terminal',
  );

  const barField = await page.locator('.location').boundingBox();
  await moves(page, 'bar', 'search', () => page.locator('.location').click());
  await stands(page.locator('.palette__drop'), 'search');
  const openField = await page.locator('.palette__field').boundingBox();
  assert(
    Math.abs(openField.y - barField.y) < 1 && Math.abs(openField.height - barField.height) < 1,
    `the open search field is the bar's own, at its height: ${JSON.stringify([barField, openField])}`,
  );
  await moves(page, 'bar', 'closing search', () => page.keyboard.press('Escape'));
  await moves(page, 'bar', 'Needs you', () => page.locator('.needs-bell').click());
  await moves(page, 'bar', 'closing Needs you', () => page.keyboard.press('Escape'));

  const ring = () => page.evaluate(() => document.activeElement.matches(':focus-visible'));
  assert(await ring(), 'Escape gives the bell the ring of the keyboard');
  await page.locator('.needs-bell').click();
  const needs = page.getByRole('dialog', { name: 'Needs you' });
  await needs.waitFor();
  assert(
    await needs.evaluate((panel) => panel.contains(document.activeElement)),
    'the focus is in Needs you',
  );
  assert(!(await ring()), 'pressed with the mouse the bell hands no ring on to what it opens');
  await page.keyboard.press('Escape');
  await page.keyboard.press('Enter');
  await needs.waitFor();
  assert(await ring(), 'opened with the keyboard Needs you takes the ring along');
  await page.keyboard.press('Escape');
  await motionAtRest(page, 'Needs you by mouse and keyboard');

  const row = page.locator('.session').first();
  await moves(page, 'pour', 'a right-click menu', () => row.click({ button: 'right' }));
  await stands(page.getByRole('menu').first(), 'the menu');
  await moves(page, 'pour', 'closing the menu', () => page.keyboard.press('Escape'));

  const dialog = page.getByRole('dialog').first();
  await moves(page, 'dialog', 'a dialog', () => view('New agent').click());
  await stands(dialog, 'the dialog');
  await moves(page, 'dialog', 'closing the dialog', () => page.keyboard.press('Escape'));
  assert((await page.getByRole('dialog').count()) === 0, 'the dialog has gone');
  assert(
    await view('New agent').evaluate((button) => button === document.activeElement),
    'the focus is back on the button that opened the dialog',
  );
  assert(
    (await page.locator('[data-motion-veil]').count()) === 0,
    'the dimming behind it has gone too',
  );

  const scrolled = await page.evaluate(() => {
    const shell = document.querySelector('.shell');
    const outside = document.createElement('i');
    outside.style.cssText = 'position: absolute; left: 200vw; width: 10px; height: 10px';
    shell.append(outside);
    outside.scrollIntoView();
    const { scrollLeft } = shell;
    outside.remove();
    return scrollLeft;
  });
  assert(scrolled === 0, `what stands outside while it moves scrolls no window, not ${scrolled}px`);

  const account = page.locator('.account');
  const picture = async () => {
    await page.evaluate(() => document.activeElement?.blur());
    await page.mouse.move(2, 2);
    const bar = await page.locator('.topbar').boundingBox();
    // Not page.screenshot: on a still page of a window never shown it can wait for a frame that never comes.
    const taken = await captureHiddenWindow(app, {
      x: Math.round(bar.x),
      y: Math.round(bar.y),
      width: Math.round(bar.width),
      height: Math.round(bar.height) + 260,
    });
    assert(taken, 'the window gives a picture');
    return taken;
  };
  // The agents' icons and ages live by a clock of their own.
  await page.addStyleTag({
    content:
      '[data-scene], .termpane, .live-mark, .session__age { visibility: hidden; } * { transition: none; }',
  });
  await account.click();
  const items = page.getByRole('menuitem');
  await items.first().waitFor();
  await motionAtRest(page, 'the account menu');
  const joined = await page.evaluate(() => {
    const menu = document.querySelector('.ctxmenu--hung').getBoundingClientRect();
    const bar = document.querySelector('.topbar').getBoundingClientRect();
    return { gap: menu.top - bar.bottom, inset: bar.right - menu.right };
  });
  assert(Math.abs(joined.gap) < 1, `the menu hangs from the bar, ${joined.gap}px under it`);
  assert(joined.inset > 0, 'the menu is inside the end of the bar');
  const moving = await picture();
  await page.keyboard.press('Escape');
  await motionAtRest(page, 'the closed account menu');
  assert((await differs(page, moving, await picture())) !== null, 'the picture shows the menu');

  await systemMotion(page, 'reduce');
  await account.click();
  await items.first().waitFor();
  assert((await inMotion(page)) === 0, 'with motion reduced the menu is simply there');
  const still = await picture();
  const difference = await differs(page, moving, still);
  assert(
    difference === null,
    `at rest the picture is the same with motion on and off, not different in ${difference}`,
  );
  await page.keyboard.press('Escape');
  assert(!(await pressAndLook(files(page))), 'with motion reduced a panel does not move');

  await systemMotion(page, 'no-preference');
  assert(
    await pollUntil(() => pressAndLook(files(page)), 10000),
    'motion comes back with the setting',
  );
  await page.evaluate(() => {
    for (const context of window.__contexts)
      if (context.canvas instanceof HTMLCanvasElement && !context.canvas.isConnected)
        context.getExtension('WEBGL_lose_context')?.loseContext();
  });
  await motionAtRest(page, 'a lost context');
  await files(page).click();
  assert((await inMotion(page)) === 0, 'after a lost context the change is instant');
});
