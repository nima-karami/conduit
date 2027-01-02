/**
 * Picking a background in Settings: with the mouse and with the keyboard the ground behind the
 * panels changes, each background comes back in its own colour, and a restart keeps the choice.
 * A machine without a GPU shows the still picture, so the pixels are asked and not the scene.
 */
import {
  assert,
  captureHiddenWindow,
  closeApp,
  launchApp,
  openAccountSettings,
  pollUntil,
  runScenario,
  settingsGone,
} from '../../harness.mjs';
import { decodePng } from '../../png.mjs';

const choice = (page, name) => page.getByRole('radio', { name, exact: true });
const look = (page) =>
  page.evaluate(() => {
    const { optBackground, optColour } = document.documentElement.dataset;
    return `${optBackground}/${optColour}`;
  });

/** The mean colour of the strip between the window's edge and the panels: ground and nothing else. */
async function ground(app, page) {
  const { width, height } = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }));
  const png = await captureHiddenWindow(app, { x: 0, y: height - 10, width, height: 8 });
  assert(png, 'the hidden window draws');
  const { data } = decodePng(Buffer.from(png, 'base64'));
  const sum = [0, 0, 0];
  for (let at = 0; at < data.length; at += 4) for (let c = 0; c < 3; c++) sum[c] += data[at + c];
  return sum.map((value) => value / (data.length / 4));
}
const apart = (a, b) => Math.max(...a.map((value, i) => Math.abs(value - b[i])));

async function appearance(page) {
  await openAccountSettings(page);
  await page.getByRole('button', { name: 'Appearance', exact: true }).click();
}

await runScenario('background-picker', async ({ app, page, userDataDir, log }) => {
  await appearance(page);
  assert((await look(page)) === 'liquid-night/magenta', 'it starts as Liquid Night');
  let before = await ground(app, page);

  const picked = async (expected, act) => {
    await act();
    assert(
      await pollUntil(async () => (await look(page)) === expected, 5000),
      `expected ${expected}, got ${await look(page)}`,
    );
    let now = before;
    const changed = await pollUntil(async () => {
      now = await ground(app, page);
      return apart(now, before) > 1.5;
    }, 8000);
    assert(changed, `${expected}: the ground changes, was ${before} and is ${now}`);
    before = now;
    log(`${expected}: ${now.map(Math.round)}`);
  };

  await picked('mist/dusk', () => choice(page, 'Mist on the ridges').click());
  await picked('mist/pine', () => choice(page, 'Pine').click());
  await picked('dunes/rust', async () => {
    await page.keyboard.press('Shift+Tab');
    assert(
      await page
        .getByRole('button', { name: 'View background' })
        .evaluate((element) => document.activeElement === element),
      'the preview button follows the background choices',
    );
    await page.keyboard.press('Shift+Tab');
    assert(
      await choice(page, 'Mist on the ridges').evaluate(
        (element) => document.activeElement === element,
      ),
      'the selected background receives focus',
    );
    await page.keyboard.press('ArrowRight');
  });
  await picked('star-trails/indigo', () => page.keyboard.press('ArrowRight'));
  await picked('paper/coral', () => page.keyboard.press('ArrowRight'));
  await picked('mist/pine', () => choice(page, 'Mist on the ridges').click());

  const colours = await page
    .getByRole('radiogroup', { name: 'Color', exact: true })
    .getByRole('radio')
    .count();
  assert(colours === 4, `Mist offers its own four colours, not ${colours}`);
  await page.locator('.settings-page__back').click();
  await settingsGone(page);
  await closeApp(app, page);

  const again = await launchApp({ userDataDir });
  assert((await look(again.page)) === 'mist/pine', 'a restart keeps the background and its colour');
  await appearance(again.page);
  for (const name of ['Mist on the ridges', 'Pine'])
    assert((await choice(again.page, name).getAttribute('aria-checked')) === 'true', name);
  await closeApp(again.app, again.page);
});
