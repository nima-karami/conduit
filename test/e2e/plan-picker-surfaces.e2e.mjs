import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  assert,
  captureHiddenWindow,
  fixtureMkdtemp,
  openSession,
  runCommand,
  runScenario,
  showRightView,
} from './harness.mjs';

const themes = [
  ['aero-dark', 'Aero Dark'],
  ['aero', 'Aero'],
  ['neon', 'Neon'],
];
const paragraph = 'This temporary milestone will be removed.';
const comment = 'Please confirm this milestone.';
const fixture = readFileSync(new URL('./fixtures/plan/identity.md', import.meta.url), 'utf8');

runScenario(
  'plan-picker-surfaces',
  async ({ app, page, log }) => {
    const root = fixtureMkdtemp('conduit-plan-picker-');
    const plans = join(root, '.conduit', 'plans');
    const path = join(plans, 'identity.md');
    mkdirSync(plans, { recursive: true });

    writeFileSync(
      path,
      fixture.replace('# Identity service\n', `# Identity service\n\n${paragraph}\n`),
    );
    await openSession(page, { path: root });
    await showRightView(page, 'files');
    for (const name of ['.conduit', 'plans', 'identity.md']) {
      await page
        .locator('.filerow')
        .filter({ has: page.getByText(name, { exact: true }) })
        .click();
    }

    const anchor = page.locator('.plan__editor').getByText(paragraph, { exact: true });
    await anchor.hover();
    await page.locator('.plan__gutter').click();
    await page.locator('.plan__composer .rnote-composer__field').fill(comment);
    await page.keyboard.press('Control+Enter');

    const row = page.locator('.plancomment__row').filter({ hasText: comment });
    await row.waitFor({ state: 'visible', timeout: 10000 });
    await row.locator('.plancomment__anchor').filter({ hasText: paragraph }).waitFor();
    await anchor.click();
    await page.keyboard.press('Home');
    await page.keyboard.press('Shift+End');
    await page.keyboard.press('Backspace');
    const reattach = row.getByRole('button', { name: 'Re-attach to…', exact: true });
    await reattach.waitFor({ state: 'visible', timeout: 10000 });
    log('removed the anchor block and confirmed the comment detached');

    const results = [];
    const inspect = async (picker, name, theme) => {
      await picker.getByRole('option').first().waitFor({ state: 'visible', timeout: 10000 });
      const result = await picker.evaluate((element) => {
        const bounds = element.getBoundingClientRect();
        const context = document.createElement('canvas').getContext('2d');
        const style = getComputedStyle(element);
        context.fillStyle = style.backgroundColor;
        context.fillRect(0, 0, 1, 1);
        return {
          background: style.backgroundColor,
          alpha: context.getImageData(0, 0, 1, 1).data[3],
          inViewport:
            bounds.left >= 0 &&
            bounds.top >= 0 &&
            bounds.right <= innerWidth &&
            bounds.bottom <= innerHeight,
        };
      });
      results.push({ name, theme, ...result });
      if (process.env.CONDUIT_PLAN_PICKER_CAPTURES) {
        await page.evaluate(async () => {
          for (const animation of document.getAnimations()) {
            if (Number.isFinite(animation.effect?.getComputedTiming().endTime)) animation.finish();
          }
          await new Promise((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(resolve)),
          );
        });
        const image = await captureHiddenWindow(app);
        assert(image, 'expected a screenshot of the hidden Conduit window');
        writeFileSync(
          join(process.env.CONDUIT_PLAN_PICKER_CAPTURES, `${name}--${theme}.png`),
          Buffer.from(image, 'base64'),
        );
      }
      await page.keyboard.press('Escape');
      await picker.waitFor({ state: 'hidden' });
    };

    for (const [theme, label] of themes) {
      if (theme !== 'aero-dark') await runCommand(page, `Theme: ${label}`);
      await page.waitForFunction((id) => document.documentElement.dataset.theme === id, theme);

      await reattach.click();
      await inspect(page.getByRole('listbox', { name: 'Re-attach to…' }), 'reattach', theme);

      await page.locator('.react-flow__node[data-id="web"]').click({ button: 'right' });
      await page.locator('.ctxmenu__item').filter({ hasText: 'Connect to…' }).click();
      await inspect(page.getByRole('listbox', { name: 'Connect to…' }), 'connect', theme);
    }

    for (const { name, theme, background, alpha, inViewport } of results) {
      log(
        `${name} /${theme}: background ${background} (alpha ${alpha}), in viewport ${inViewport}`,
      );
    }
    assert(
      results.every(({ alpha }) => alpha === 255),
      'both pickers must have opaque backgrounds',
    );
    assert(
      results.every(({ inViewport }) => inViewport),
      'both pickers must fit in the viewport',
    );
  },
  // Over the default background, a picker on a translucent --surface* token shows through. Not
  // drawn at full rate, which over that background took 111 s on the runners' software GPU
  // (run 50684489294).
  { openFolder: false, defaultBackground: true, drawHidden: false },
);
