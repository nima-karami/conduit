/** An image larger than its pane opens whole and centred, whichever side is the long one. */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { assert, fixtureMkdtemp, openSession, runScenario, showRightView } from '../../harness.mjs';

const svg = (w, h) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><rect width="${w}" height="${h}" fill="teal"/></svg>`;

await runScenario('image-tall', async ({ page }) => {
  const root = fixtureMkdtemp('conduit-image-tall-');
  writeFileSync(join(root, 'tall.svg'), svg(1200, 5000));
  writeFileSync(join(root, 'wide.svg'), svg(5000, 1200));
  await openSession(page, { path: root });
  await showRightView(page, 'files');

  for (const name of ['tall.svg', 'wide.svg', 'tall.svg']) {
    await page.getByRole('treeitem', { name, exact: true }).first().click();
    const stage = page
      .locator('.imgstage__stage')
      .and(page.getByRole('img', { name, exact: true }));
    await stage.locator('.imgstage__img--ready').waitFor({ state: 'visible' });
    const box = await stage.evaluate((element) => {
      const rect = (node) => {
        const { left, top, right, bottom } = node.getBoundingClientRect();
        return { left, top, right, bottom };
      };
      const viewer = element.closest('.image-viewer');
      return {
        pane: rect(viewer),
        image: rect(element.querySelector('img')),
        caption: rect(viewer.querySelector('.imgstage__caption')),
      };
    });
    const { pane, image, caption } = box;
    const seen = JSON.stringify({ name, ...box });
    assert(
      image.top >= pane.top - 1 &&
        image.left >= pane.left - 1 &&
        image.right <= pane.right + 1 &&
        image.bottom <= caption.top + 1,
      `part of the image is out of view: ${seen}`,
    );
    assert(caption.bottom <= pane.bottom + 1, `the caption is out of view: ${seen}`);
    const above = image.top - pane.top;
    const below = caption.top - image.bottom;
    assert(Math.abs(above - below) <= 2, `the image is off centre: ${seen}`);
  }
});
