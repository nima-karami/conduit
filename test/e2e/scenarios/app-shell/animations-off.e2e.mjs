/**
 * With Settings > Appearance > Animations off, no animation runs: not while a menu or a dialog
 * opens, a page changes or a spinner is up. Every frame is asked, so a short one is seen too.
 */
import { assert, openSession, runScenario, settingsGone, showRightView } from '../../harness.mjs';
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

await runScenario('animations-off', async ({ page }) => {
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
  assert(await row('Reduce motion').isDisabled(), 'there is nothing left to reduce');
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
  // Spinners are up only while something loads, so one of each is put up to be asked about.
  await page.evaluate(() => {
    for (const name of [
      'spinner',
      'session-bar__spin',
      'confirm loading-dialog loading-dialog--waiting',
      'bones__row',
    ]) {
      const element = document.createElement('div');
      element.className = name;
      document.body.append(element);
    }
  });
  await nothing('spinners');
});
