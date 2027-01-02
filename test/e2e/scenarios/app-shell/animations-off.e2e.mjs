/**
 * With Settings > Appearance > Animations off, no animation runs: not while a menu or a dialog
 * opens, a page changes or something loads. Every frame is asked, so a short one is seen too.
 */
import {
  assert,
  openHistory,
  openSession,
  runScenario,
  settingsGone,
  showRightView,
} from '../../harness.mjs';
import { holdReplies } from '../../helpers/hold-replies.mjs';
import { sampleProject } from '../../helpers/sample-project.mjs';
import { systemMotion } from '../../helpers/still.mjs';

const watch = () => {
  window.__ran = [];
  const frame = () => {
    for (const animation of document.getAnimations()) {
      if (animation.playState !== 'running') continue;
      if (!(animation.effect.getComputedTiming().activeDuration > 0)) continue;
      const target = animation.effect.target;
      window.__ran.push(
        `${animation.animationName ?? animation.transitionProperty ?? 'script'} on ${target?.tagName}.${target?.getAttribute('class')}`,
      );
    }
    requestAnimationFrame(frame);
  };
  frame();
};
/** Longer than any move of ours takes. */
const settled = (page) =>
  page.evaluate(async () => {
    for (let i = 0; i < 30; i++) await new Promise((resolve) => requestAnimationFrame(resolve));
  });

/** What a loading look draws, over half a second: script moves a canvas, which no animation tells. */
const drawn = (page) =>
  page.evaluate(async () => {
    const looks = new Set();
    for (const end = performance.now() + 500; performance.now() < end; ) {
      const canvas = document.querySelector('.still-water__under canvas');
      if (canvas) looks.add(`${canvas.style.opacity} ${canvas.toDataURL()}`);
      await new Promise((resolve) => requestAnimationFrame(resolve));
    }
    return [...looks];
  });

await runScenario('animations-off', async ({ app, page }) => {
  await systemMotion(page, 'no-preference');
  await openSession(page, { path: sampleProject() });
  const openSettings = async () => {
    await page.locator('.account').click();
    await page.getByRole('menuitem', { name: 'Settings' }).click();
  };
  const row = (name) =>
    page
      .locator('.set')
      .filter({ has: page.getByText(name, { exact: true }) })
      .getByRole('switch');

  await openSettings();
  await page.getByRole('button', { name: 'Appearance', exact: true }).click();
  await row('Animations').click();
  assert((await page.locator('html').getAttribute('data-motion')) === 'off', 'the level is off');
  const view = page.getByRole('button', { name: 'View background' });
  await view.click();
  await page.getByRole('dialog', { name: 'Background', exact: true }).waitFor();
  assert(
    await page.getByRole('button', { name: 'Close background' }).isVisible(),
    'the still view keeps its controls',
  );
  await page.keyboard.press('ArrowRight');
  assert(
    (await page.locator('html').getAttribute('data-opt-background')) === 'mist',
    'arrow selects the next background',
  );
  await page.keyboard.press('Escape');
  await view.waitFor();
  assert(
    await view.evaluate((element) => document.activeElement === element),
    'focus returns to View background',
  );
  await settled(page);
  await page.evaluate(watch);
  const nothing = async (what) => {
    await settled(page);
    const ran = await page.evaluate(() => window.__ran.splice(0));
    assert(ran.length === 0, `${what}: nothing runs, not ${[...new Set(ran)].join('; ')}`);
  };

  await page.locator('.settings-page__back').click();
  await settingsGone(page);
  await nothing('leaving Settings');
  await showRightView(page, 'files');
  await nothing('opening a panel');
  await page.locator('.account').click();
  await nothing('opening a menu');
  await page.keyboard.press('Escape');
  await nothing('closing a menu');
  await page.getByRole('button', { name: 'New agent', exact: true }).click();
  await nothing('opening a dialog');
  await page.keyboard.press('Escape');
  await nothing('closing a dialog');
  await openSettings();
  await nothing('changing pages');

  await page.locator('.settings-page__back').click();
  await settingsGone(page);
  const letGo = await holdReplies(app, 'git:historyResult');
  await openHistory(page);
  await page.waitForFunction(
    () => document.querySelector('.still-water__under canvas')?.style.opacity === '1',
  );
  const looks = await drawn(page);
  assert(looks.length === 1, `a loading look stands still, not ${looks.length} different frames`);
  await letGo();
  await page.locator('.gh__row').first().waitFor({ state: 'visible' });
  const left = await page.locator('.still-water__under, .still-water__content[style]').count();
  assert(left === 0, 'what was waited for is there at once');
  await nothing('loading');
  await openSettings();
  await page.getByRole('button', { name: 'Reset all', exact: true }).click();
  await page.getByRole('button', { name: 'Reset all settings?', exact: true }).click();
  await systemMotion(page, 'reduce');
  await page.getByRole('button', { name: 'Appearance', exact: true }).click();
  assert(
    (await row('Animations').getAttribute('aria-checked')) === 'false',
    'a default follows system motion',
  );
  await row('Animations').click();
  await page.locator('html[data-motion="full"]').waitFor({ state: 'attached' });
});
