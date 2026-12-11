import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { assert, openSession, pollUntil, runScenario, showRightView } from './harness.mjs';

const RED = '0000ffff';
const GREEN = '00ff00ff';
const BLUE = 'ff0000ff';
const WHITE = 'ffffffff';
const PNG_PIXELS =
  (RED.repeat(48) + GREEN.repeat(48)).repeat(32) + (BLUE.repeat(48) + WHITE.repeat(48)).repeat(32);
const BMP =
  'Qk1GAAAAAAAAADYAAAAoAAAAAgAAAAIAAAABABgAAAAAABAAAAAAAAAAAAAAAAAAAAAAAAAA/wAA////AAAAAP8A/wAAAA==';
// 16 × 8 encoded pixels, with EXIF orientation 6 (90° clockwise).
const ORIENTED_JPEG =
  '/9j/4AAQSkZJRgABAQAAAQABAAD/4QAiRXhpZgAATU0AKgAAAAgAAQESAAMAAAABAAYAAAAAAAD/2wBDAAYEBQYFBAYGBQYHBwYIChAKCgkJChQODwwQFxQYGBcUFhYaHSUfGhsjHBYWICwgIyYnKSopGR8tMC0oMCUoKSj/2wBDAQcHBwoIChMKChMoGhYaKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCj/wAARCAAIABADASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAf/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFQEBAQAAAAAAAAAAAAAAAAAABgj/xAAUEQEAAAAAAAAAAAAAAAAAAAAA/9oADAMBAAIRAxEAPwCdABykX//Z';
const VIEWBOX_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 2 1"><rect width="2" height="1" fill="red"/></svg>';
const SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" width="3" height="2"><rect width="3" height="2" fill="red"/></svg>';

await runScenario(
  'image-copy',
  async ({ app, page, log }) => {
    const root = mkdtempSync(join(tmpdir(), 'conduit-image-copy-'));
    try {
      const png = await app.evaluate(
        ({ nativeImage }, colors) =>
          nativeImage
            .createFromBitmap(Buffer.from(colors, 'hex'), { width: 96, height: 64 })
            .toPNG()
            .toString('base64'),
        PNG_PIXELS,
      );
      writeFileSync(join(root, 'colors.png'), Buffer.from(png, 'base64'));
      writeFileSync(join(root, 'colors.bmp'), Buffer.from(BMP, 'base64'));
      writeFileSync(join(root, 'red.svg'), SVG);
      writeFileSync(join(root, 'oriented.jpg'), Buffer.from(ORIENTED_JPEG, 'base64'));
      writeFileSync(join(root, 'viewbox.svg'), VIEWBOX_SVG);
      writeFileSync(join(root, 'broken.png'), 'not an image');
      await openSession(page, { path: root });
      await showRightView(page, 'files');
      const stage = page.locator('.image-viewer .imgstage__stage');
      const image = stage.locator('.imgstage__img--ready');
      const menu = page.getByRole('menu');
      const copy = menu.getByRole('menuitem', { name: 'Copy image', exact: true });

      const open = async (name) => {
        const row = page.getByRole('treeitem', { name, exact: true }).first();
        await row.click();
        await stage.and(page.getByRole('img', { name, exact: true })).waitFor({ state: 'visible' });
        await image.waitFor({ state: 'visible' });
      };
      const clearImage = () => app.evaluate(({ clipboard }) => clipboard.clear());
      const expectImage = async (width, height, expected) => {
        const read = () =>
          app.evaluate(({ clipboard }) => {
            const bitmap = clipboard.readImage();
            return { ...bitmap.getSize(), pixels: bitmap.toBitmap().toString('hex') };
          });
        const result = await pollUntil(
          async () => {
            const { pixels } = await read();
            return expected === undefined ? pixels.length > 0 : pixels === expected;
          },
          5000,
          50,
        );
        const bitmap = await read();
        assert(
          result,
          `clipboard pixels differ from the fixture (${bitmap.pixels.length / 2} bytes read)`,
        );
        assert(
          bitmap.width === width && bitmap.height === height,
          `clipboard dimensions: ${bitmap.width} × ${bitmap.height}`,
        );
      };

      await open('colors.png');
      assert(
        (await stage.getAttribute('aria-keyshortcuts')) === 'Shift+F10 ContextMenu',
        'the decoded image should expose its menu shortcuts',
      );
      const bounds = await image.boundingBox();
      assert(bounds, 'the PNG must render on screen');
      const point = {
        x: Math.round(bounds.x + bounds.width / 2),
        y: Math.round(bounds.y + bounds.height / 2),
      };
      await clearImage();
      await page.mouse.click(point.x, point.y, { button: 'right' });
      assert(await pollUntil(() => copy.isVisible(), 3000, 50), 'right-click must show Copy image');
      const box = await menu.boundingBox();
      assert(
        box && Math.abs(box.x - point.x) <= 2 && Math.abs(box.y - point.y) <= 2,
        `menu should open at the image click ${JSON.stringify(point)}, got ${JSON.stringify(box)}`,
      );
      const shot = process.env.CONDUIT_IMAGE_COPY_SHOT;
      if (shot) await page.screenshot({ path: shot });
      await copy.click();
      await expectImage(96, 64, PNG_PIXELS);
      await page.getByText('Image copied', { exact: true }).first().waitFor({ state: 'visible' });
      log('PNG pointer menu placement, bitmap and confirmation verified');

      await open('red.svg');
      await stage.click();
      await page.keyboard.press('r');
      await page.keyboard.press('Shift+F10');
      assert(
        await pollUntil(() => copy.isVisible(), 3000, 50),
        'Shift+F10 must open the same menu',
      );
      await page.keyboard.press('Escape');
      await menu.waitFor({ state: 'hidden' });
      assert(
        await stage.evaluate((node) => node === document.activeElement),
        'Escape should restore stage focus',
      );
      await clearImage();
      await page.keyboard.press('Shift+F10');
      await copy.waitFor({ state: 'visible' });
      await page.keyboard.press('Enter');
      await expectImage(3, 2, RED.repeat(6));
      log('Rotated SVG keyboard invocation and bitmap verified');

      await open('colors.bmp');
      await stage.click();
      await clearImage();
      await page.keyboard.press('ContextMenu');
      await copy.waitFor({ state: 'visible' });
      // Windows can deliver this follow-up DOM event after the hardware Context Menu key.
      const handled = await stage.evaluate(
        (node) =>
          !node.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })),
      );
      assert(
        handled && (await copy.isVisible()),
        'the Windows follow-up must stay in the image stage',
      );
      await page.keyboard.press('Enter');
      await expectImage(2, 2, RED + GREEN + BLUE + WHITE);
      log('BMP Context Menu key and bitmap verified');

      await open('oriented.jpg');
      await image.click({ button: 'right' });
      await clearImage();
      await copy.click();
      await expectImage(8, 16);
      log('JPEG clipboard dimensions honor EXIF orientation');

      await open('viewbox.svg');
      await clearImage();
      await image.click({ button: 'right' });
      await copy.click();
      await expectImage(300, 150, RED.repeat(300 * 150));
      log('viewBox-only SVG copies at its intrinsic fallback size');

      await page.getByRole('treeitem', { name: 'broken.png', exact: true }).first().click();
      await page
        .getByText('Could not render image.', { exact: true })
        .waitFor({ state: 'visible' });
      assert(
        (await stage.getAttribute('aria-keyshortcuts')) === null,
        'broken images have no menu shortcut',
      );
      await stage.click({ button: 'right' });
      await page.keyboard.press('Shift+F10');
      assert((await menu.count()) === 0, 'a broken image must not open a pointer or keyboard menu');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
  { openFolder: false },
);
