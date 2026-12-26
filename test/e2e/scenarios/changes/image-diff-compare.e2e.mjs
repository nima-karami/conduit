import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { rmSync, truncateSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  assert,
  captureHiddenWindow,
  fixtureMkdtemp,
  openHistory,
  openReview,
  openSession,
  pollUntil,
  runScenario,
  showRightView,
} from '../../harness.mjs';

const PATH = 'comparison.svg';
const RED = '#be473f';
const BLUE = '#286bab';
const fixture = (width, height, color, fillWidth = 1600) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect width="${fillWidth}" height="900" fill="${color}"/></svg>`;

function seed(root) {
  const git = (...args) =>
    execFileSync(
      'git',
      [
        '-c',
        'user.name=Fixture',
        '-c',
        'user.email=fixture@example.test',
        '-c',
        'commit.gpgsign=false',
        ...args,
      ],
      { cwd: root },
    );
  const image = join(root, PATH);
  git('init', '-qb', 'main');
  writeFileSync(image, fixture(4000, 3000, RED));
  const cap = join(root, 'z-cap.svg');
  const unreadable = join(root, 'z-unreadable.svg');
  writeFileSync(cap, fixture(30, 30, RED));
  writeFileSync(unreadable, fixture(35, 20, BLUE));
  writeFileSync(join(root, 'a-previous.svg'), fixture(300, 150, RED));
  writeFileSync(join(root, 'z-next.svg'), fixture(300, 150, RED));
  writeFileSync(join(root, 'z-removed.svg'), fixture(16, 16, BLUE));
  git('add', '.');
  git('commit', '-qm', 'Original image');
  git('tag', 'original');
  writeFileSync(image, fixture(4200, 2700, BLUE));
  truncateSync(cap, 25 * 1024 * 1024 + 1);
  const missingObject = fixture(35, 20, RED);
  const oid = createHash('sha256').update(missingObject).digest('hex');
  writeFileSync(
    unreadable,
    `version https://git-lfs.github.com/spec/v1\noid sha256:${oid}\nsize ${Buffer.byteLength(missingObject)}\n`,
  );
  git('commit', '-qam', 'Changed image');
  git('tag', 'changed');
  writeFileSync(image, fixture(4000, 3000, '#456f58', 800));
  writeFileSync(join(root, 'a-previous.svg'), fixture(300, 150, BLUE));
  writeFileSync(join(root, 'z-next.svg'), fixture(10, 8, BLUE));
  writeFileSync(join(root, 'added.svg'), fixture(12, 9, BLUE));
  rmSync(cap);
  rmSync(join(root, 'z-removed.svg'));
}

async function geometry(card) {
  return card.evaluate((el) => {
    const stage = el.querySelector('.imgdiff__stage, .imgstage__stage, .imgdiff__swipestage');
    const first = el.querySelector('.imgdiff img');
    const scroll = el.closest('.review__scroll');
    const img = first?.getBoundingClientRect();
    const viewport = scroll?.getBoundingClientRect();
    return {
      height: el.getBoundingClientRect().height,
      stage: stage?.getBoundingClientRect().height ?? 0,
      scrollTop: scroll?.scrollTop,
      visible: !!(
        img &&
        viewport &&
        img.height > 0 &&
        img.top >= viewport.top &&
        img.bottom <= viewport.bottom
      ),
    };
  });
}

async function checkReview(page) {
  await page.locator(`.rightpane .review__navrow[data-path="${PATH}"] .review__navbtn`).click();
  const card = page.locator(`.review .rcard[data-path="${PATH}"]`);
  await card.getByRole('button', { name: 'Side by side', exact: true }).click();
  await card.locator('.imgstage__img--ready').first().waitFor({ state: 'attached' });
  await card
    .locator('.imgdiff img')
    .evaluateAll((images) => Promise.all(images.map((i) => i.decode())));
  const baseline = await geometry(card);
  assert(
    baseline.visible,
    `Review must open with the fitted pixels in view: ${JSON.stringify(baseline)}`,
  );
  for (const mode of ['Swipe', 'Onion', 'A/B', 'Side by side']) {
    await card.getByRole('button', { name: mode, exact: true }).click();
    const current = await geometry(card);
    assert(current.stage > 0, `${mode} needs a visible stage`);
    assert(current.height === baseline.height, `${mode} changed card height`);
    assert(current.scrollTop === baseline.scrollTop, `${mode} changed list scroll position`);
  }
  return card;
}

async function zoomAndPan(page, diff) {
  const stage = diff.locator('.imgdiff__stage');
  await diff.locator('.imgstage__img--ready').first().waitFor();
  const original = diff.locator('[data-side="original"] img');
  const changed = diff.locator('[data-side="changed"] img');
  const zoom = diff.locator('.imgstage__zoom');
  const fit = await zoom.innerText();
  const before = await original.boundingBox();
  await stage.hover({ position: { x: 90, y: 90 } });
  await page.keyboard.down('Control');
  try {
    await page.mouse.wheel(0, -150);
  } finally {
    await page.keyboard.up('Control');
  }
  assert(
    await pollUntil(async () => (await original.boundingBox()).width > before.width, 3000),
    'Ctrl+wheel must zoom in Review',
  );
  for (let step = 0; step < 4; step++) await diff.getByRole('button', { name: 'Zoom in' }).click();
  const left = await original.boundingBox();
  const right = await changed.boundingBox();
  assert(Math.abs(left.width / 4200 - right.width / 4000) < 0.001, 'the scales must match');

  const box = await stage.boundingBox();
  const x = box.x + box.width / 4;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 30, y + 20, { steps: 4 });
  await page.mouse.up();
  const panLeft = await original.boundingBox();
  const panRight = await changed.boundingBox();
  assert(panLeft.x > left.x && panLeft.y > left.y, 'drag must pan the original');
  assert(
    Math.abs(panLeft.x - left.x - (panRight.x - right.x)) < 1 &&
      Math.abs(panLeft.y - left.y - (panRight.y - right.y)) < 1,
    'the changed image must pan by the same amount',
  );
  await stage.press('ArrowRight');
  assert((await original.boundingBox()).x < panLeft.x, 'ArrowRight must pan the viewport');
  for (const mode of ['Swipe', 'Onion']) {
    await diff.getByRole('button', { name: mode, exact: true }).click();
    assert(
      Math.abs((await original.boundingBox()).width - panLeft.width) < 1,
      'mode must keep zoom',
    );
  }
  await diff.getByRole('button', { name: 'Side by side', exact: true }).click();
  await stage.press('Control+0');
  assert((await zoom.innerText()) === fit, 'Ctrl+0 must restore the fitted zoom');
  await stage.press('Control+=');
  assert(
    (await original.boundingBox()).width > before.width,
    'Ctrl+= must zoom on the focused stage',
  );
  await stage.press('Control+0');
}

async function checkReviewScroll(page, card) {
  const viewport = page.locator('.review__scroll');
  const stage = card.locator('.imgdiff__stage');
  const zoom = card.locator('.imgstage__zoom');
  const fit = await zoom.innerText();
  const readScroll = () => viewport.evaluate((el) => el.scrollTop);
  // Pressed while the list still glides from a key, the navigator has the last word.
  for (const key of ['PageUp', 'PageDown']) {
    await viewport.press(key);
    await page.locator(`.rightpane .review__navrow[data-path="${PATH}"] .review__navbtn`).click();
    const landed = await viewport.evaluate(async (list, path) => {
      const top = () =>
        list.querySelector(`.rcard[data-path="${path}"]`).getBoundingClientRect().top -
        list.getBoundingClientRect().top;
      const at = [top()];
      // Longer than a glide takes.
      const until = performance.now() + 500;
      while (performance.now() < until) {
        await new Promise((resolve) => requestAnimationFrame(resolve));
        at.push(top());
      }
      return { first: at[0], last: at.at(-1), height: list.clientHeight };
    }, PATH);
    assert(
      landed.last > -2 &&
        landed.last < landed.height / 4 &&
        Math.abs(landed.first - landed.last) < 1,
      `${key} then the navigator: the file is at the top and stays (${JSON.stringify(landed)})`,
    );
  }
  // The wheel must take over even while the navigator still owns the latest jump.
  await page.locator(`.rightpane .review__navrow[data-path="${PATH}"] .review__navbtn`).click();
  const bounds = await stage.boundingBox();
  assert(bounds, 'the navigator must reveal the stage before the wheel check');
  await page.mouse.move(bounds.x + 90, bounds.y + 90);
  const before = await readScroll();
  const end = await viewport.evaluate((el) => el.scrollHeight - el.clientHeight);
  const delta = end - before >= 125 ? 125 : -125;
  await page.mouse.wheel(0, delta);
  assert(
    await pollUntil(async () => Math.abs((await readScroll()) - before) > 1, 3000),
    `plain wheel must scroll Review (offset ${before} of ${end}, wheel ${delta})`,
  );
  assert((await zoom.innerText()) === fit, 'plain wheel must keep the zoom level in Review');
  const header = await card.locator('.rcard__head').boundingBox();
  const scroll = await viewport.boundingBox();
  assert(header.y >= scroll.y - 1, 'the Review header must stick inside the scroll viewport');
}

// The hidden Review can stop painting before DevTools gets a frame for a screenshot of the page.
async function captureWindow(app, what) {
  const png = await captureHiddenWindow(app);
  assert(png, `could not capture ${what}`);
  return png;
}

async function samplePixels(app, page, points, y) {
  const base64 = await captureWindow(app, 'the window for its pixels');
  return page.evaluate(
    async ({ base64, points, y }) => {
      const picture = new Image();
      picture.src = `data:image/png;base64,${base64}`;
      await picture.decode();
      const scale = picture.naturalWidth / innerWidth;
      const canvas = document.createElement('canvas');
      canvas.width = picture.naturalWidth;
      canvas.height = 1;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(picture, 0, -Math.floor(y * scale));
      return points.map((x) => [...ctx.getImageData(Math.floor(x * scale), 0, 1, 1).data]);
    },
    { base64, points, y },
  );
}

async function samplePixel(app, page, x, y) {
  const [pixel] = await samplePixels(app, page, [x], y);
  return pixel;
}

async function dragPointer(page, x, y, endX, endY) {
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(endX, endY, { steps: 4 });
  await page.mouse.up();
}

async function dragSwipeDivider(page, stage, divider, fraction) {
  const area = await stage.boundingBox();
  const hit = await divider.boundingBox();
  const y = hit.y + hit.height / 2;
  await dragPointer(page, hit.x + hit.width / 2, y, area.x + area.width * fraction, y);
}

async function checkSwipeDivider(page, diff, divider) {
  const stage = diff.locator('.imgdiff__stage');
  const original = diff.locator('[data-side="original"] img');
  const originalLayer = diff.locator('[data-side="original"]');
  const changedLayer = diff.locator('[data-side="changed"]');
  const position = async () => Number(await divider.getAttribute('aria-valuenow'));
  const clips = () =>
    Promise.all(
      [originalLayer, changedLayer].map((layer) => layer.evaluate((el) => el.style.clipPath)),
    );

  for (let step = 0; step < 3; step++) await diff.getByRole('button', { name: 'Zoom in' }).click();
  const before = await original.boundingBox();
  const beforeClips = await clips();
  await dragSwipeDivider(page, stage, divider, 0.35);
  const dragged = await position();
  const after = await original.boundingBox();
  assert(dragged >= 34 && dragged <= 36, `divider drag must reach 35%, got ${dragged}%`);
  const afterClips = await clips();
  assert(
    afterClips.every((clip, index) => clip !== beforeClips[index]),
    'both wipe clips must move',
  );
  assert(
    Math.abs(after.x - before.x) < 1 && Math.abs(after.y - before.y) < 1,
    'dragging the divider must not pan the image',
  );

  await divider.press('ArrowRight');
  assert((await position()) === dragged + 5, 'Right must move the divider by 5 points');
  await divider.press('Shift+ArrowLeft');
  assert((await position()) === dragged + 4, 'Shift+Left must move the divider by 1 point');
  const afterKeys = await original.boundingBox();
  assert(
    Math.abs(afterKeys.x - after.x) < 1 && Math.abs(afterKeys.y - after.y) < 1,
    'divider arrows must not pan the image',
  );

  const fixedDivider = await divider.boundingBox();
  const fixedClips = await clips();
  const box = await stage.boundingBox();
  const x = box.x + box.width * 0.7;
  const y = box.y + box.height / 2;
  await dragPointer(page, x, y, x + 30, y + 20);
  const panned = await original.boundingBox();
  assert(panned.y > afterKeys.y, 'dragging the stage away from the divider must pan');
  const afterPanDivider = await divider.boundingBox();
  const afterPanClips = await clips();
  assert(
    (await position()) === dragged + 4 &&
      Math.abs(afterPanDivider.x - fixedDivider.x) < 1 &&
      afterPanClips.every((clip, index) => clip === fixedClips[index]),
    'panning must keep the divider and wipe clips fixed',
  );

  await stage.press('Control+0');
}

async function saveWindow(app, name) {
  const png = await captureWindow(app, name);
  writeFileSync(join(process.env.E2E_ARTIFACT_DIR, name), Buffer.from(png, 'base64'));
}

async function checkFlip(app, page, diff) {
  const stage = diff.locator('.imgdiff__stage');
  const original = diff.locator('[data-side="original"] img');
  const changed = diff.locator('[data-side="changed"] img');
  await diff.getByRole('button', { name: 'A/B', exact: true }).click();
  await diff.getByRole('button', { name: 'Original', exact: true }).click();
  const a = await original.boundingBox();
  assert(a && !(await changed.isVisible()), 'Original must hide the Changed layer');
  const stageBox = await stage.boundingBox();
  const expectedScale = Math.min(1, stageBox.width / 4200, stageBox.height / 3000);
  assert(
    Math.abs(a.width / 4200 - expectedScale) < 0.001,
    'A/B must fit the full viewport, including when entered from Side by side',
  );
  const x = a.x + (1200 / 4200) * a.width;
  const y = a.y + (450 / 2700) * a.height;
  const before = await samplePixel(app, page, x, y);
  assert(
    before[0] === 0x28 && before[1] === 0x6b && before[2] === 0xab,
    'expected the original opaque pixel',
  );
  await stage.press('Space');
  const b = await changed.boundingBox();
  assert(b && !(await original.isVisible()), 'stage Space must show only Changed');
  assert(Math.abs(a.x - b.x) < 1 && Math.abs(a.y - b.y) < 1, 'source origins must line up');
  assert(Math.abs(a.width / 4200 - b.width / 4000) < 0.001, 'A/B must keep scale');
  assert(
    (await diff
      .getByRole('button', { name: 'Changed', exact: true })
      .getAttribute('aria-pressed')) === 'true',
    'Changed must be announced as selected',
  );
  const transparent = await samplePixel(app, page, x, y);
  assert(
    transparent.join() !== before.join(),
    'transparent Changed pixels must not reveal Original',
  );
  for (const mode of ['Swipe', 'Onion']) {
    await diff.getByRole('button', { name: mode, exact: true }).click();
    const slider = diff.getByRole('slider', {
      name: mode === 'Swipe' ? 'Swipe divider position' : 'Blend original and changed',
    });
    if (mode === 'Swipe') {
      assert(
        (await stage.getByRole('slider', { name: 'Swipe divider position' }).count()) === 1,
        'Swipe must expose its slider on the stage divider',
      );
      assert(
        (await diff.locator('input[type="range"]').count()) === 0,
        'Swipe must have no footer range',
      );
      await dragSwipeDivider(page, stage, slider, 0.25);
      const value = Number(await slider.getAttribute('aria-valuenow'));
      assert(
        (await slider.getAttribute('aria-valuetext')) === `${value}%: Original left, Changed right`,
        'the Swipe value must name the regions in physical order',
      );
      const divider = await slider.boundingBox();
      const image = await original.boundingBox();
      const y = image.y + (450 / 2700) * image.height;
      const [left, right] = [200, 700].map((x) => image.x + (x / 4200) * image.width);
      const line = divider.x + divider.width / 2;
      assert(left < line && right > line, 'test pixels must straddle the Swipe divider');
      await page.evaluate(
        () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
      );
      const [originalPixel, changedPixel] = await samplePixels(app, page, [left, right], y);
      if ((originalPixel[0] !== 0x28 || changedPixel[0] !== 0x45) && process.env.E2E_ARTIFACT_DIR) {
        await saveWindow(app, 'swipe-pixel-failure.png');
      }
      assert(
        originalPixel[0] === 0x28,
        `Swipe left of the divider must show Original, got ${originalPixel}`,
      );
      assert(
        changedPixel[0] === 0x45,
        `Swipe right of the divider must show a Changed-only color, got ${changedPixel}`,
      );
      await checkSwipeDivider(page, diff, slider);
    }
    const endpoints =
      mode === 'Swipe'
        ? [
            ['Home', 'changed'],
            ['End', 'original'],
          ]
        : [
            ['Home', 'original'],
            ['End', 'changed'],
          ];
    for (const [key, expected] of endpoints) {
      await slider.press(key);
      // Focusing the slider scrolls Review, which can leave the sampled pixel under the file header.
      await stage.evaluate((el) => el.scrollIntoView({ block: 'center' }));
      const box = await diff.locator(`[data-side="${expected}"] img`).boundingBox();
      const pixel = await samplePixel(app, page, box.x + box.width * 0.1, box.y + box.height * 0.1);
      assert(
        pixel[0] === (expected === 'original' ? 0x28 : 0x45),
        `${mode} ${key} must show ${expected}`,
      );
    }
    await slider.press('Space');
    assert(await slider.isVisible(), 'Space on a slider must not enter A/B view');
  }
}

async function compareRange(page) {
  await page.locator('.review__source').click();
  await page.locator('.commit-picker__row', { hasText: 'Compare refs…' }).click();
  for (const [nth, ref] of [
    [1, 'original'],
    [3, 'changed'],
  ]) {
    const input = page.locator(
      `.compare-dialog__slots .cmp-field:nth-child(${nth}) .cmp-combo__input`,
    );
    await input.fill(ref);
    await page
      .locator('.cmp-combo__row')
      .filter({ has: page.getByText(ref, { exact: true }) })
      .click();
  }
  await page.locator('.compare-dialog__actions .btn--primary').click();
  await page.locator('.review__source[title="Comparing original to changed"]').waitFor();
}

await runScenario(
  'image-diff-compare',
  async ({ app, page, log }) => {
    page.setDefaultTimeout(12000);
    // Removed by the harness once the app, whose processes hold it, has gone.
    const root = fixtureMkdtemp('conduit-image-compare-');
    seed(root);
    await openSession(page, { path: root });
    await openReview(page);
    const card = await checkReview(page);
    const initial = await geometry(card);
    await zoomAndPan(page, card.locator('.imgdiff'));
    const after = await geometry(card);
    assert(after.height === initial.height, 'zoom and pan must not resize the card');
    assert(after.scrollTop === initial.scrollTop, 'zoom and pan must not scroll the list');
    await checkFlip(app, page, card.locator('.imgdiff'));
    await checkReviewScroll(page, card);
    log(
      'working Review: fitted pixels, stable card and scroll, linked zoom and pan, A/B and slider pixels',
    );

    await openHistory(page);
    await page.locator('.gh__row', { hasText: 'Changed image' }).first().click();
    await page.locator('.gh__detail .commitview .gh__file', { hasText: PATH }).click();
    await page.locator('.commit-diffhost .imgstage__img--ready').first().waitFor();
    await openHistory(page);
    await page.locator('.gh__row', { hasText: 'Changed image' }).first().click();
    await page
      .locator('.gh__detail .commitview .gh__file', { hasText: 'z-unreadable.svg' })
      .click();
    await page
      .locator('.commit-diffhost')
      .getByText('Could not read image — no preview.')
      .waitFor();
    await openHistory(page);
    await page.locator('.gh__row', { hasText: 'Changed image' }).first().click();
    await page.locator('.gh__review-commit').click();
    await page.locator('.review__source[title^="Reviewing commit"]').waitFor();
    await checkReview(page);
    const capped = page.locator('.review .rcard[data-path="z-cap.svg"]');
    await page.locator('.rightpane .review__navrow[data-path="z-cap.svg"] .review__navbtn').click();
    await capped.getByText('Image is larger than 25 MB — no preview.').waitFor();
    assert(
      !(await capped.getByText('Deleted', { exact: true }).count()),
      'over cap must not show Deleted',
    );

    await page
      .locator('.rightpane .review__navrow[data-path="z-unreadable.svg"] .review__navbtn')
      .click();
    await page
      .locator('.review .rcard[data-path="z-unreadable.svg"]')
      .getByText('Could not read image — no preview.')
      .waitFor();
    if (process.env.E2E_ARTIFACT_DIR) {
      await saveWindow(app, 'image-diff-notices.png');
    }

    await compareRange(page);
    await checkReview(page);
    await page.locator('.rightpane .review__navrow[data-path="z-cap.svg"] .review__navbtn').click();
    await capped.getByText('Image is larger than 25 MB — no preview.').waitFor();
    log('History, commit Review, and range Review: image diff and cap notice render');

    await page.locator('button[data-tabid="__terminal__"]').click();
    await showRightView(page, 'changes');
    for (const [name, dimensions, side] of [
      ['added.svg', '12 × 9 px', 'changed'],
      ['z-removed.svg', '16 × 16 px', 'original'],
    ]) {
      await page.locator('.rightpane').getByText(name, { exact: true }).click();
      const diff = page.locator('.imgdiff');
      await diff.getByText(dimensions, { exact: false }).waitFor();
      await diff.locator('.imgstage__img--ready').waitFor();
      assert((await diff.locator('img').count()) === 1, `${name} needs a single image`);
      assert(
        (await diff.locator(`[data-side="${side}"] img`).boundingBox()).width ===
          Number(dimensions.split(' ')[0]),
        'small single-sided images must open at natural scale',
      );
      assert(
        !(await diff.getByRole('group', { name: 'Image diff mode' }).count()),
        'single-sided diff needs no compare controls',
      );
    }
    await page.locator('.rightpane').getByText(PATH, { exact: true }).click();
    const diff = page.locator('.imgdiff');
    const stage = diff.locator('.imgdiff__stage');
    await diff.locator('.imgstage__img--ready').first().waitFor();
    const before = await diff.locator('.imgstage__zoom').innerText();
    await stage.hover();
    await page.mouse.wheel(0, -125);
    assert(
      await pollUntil(
        async () => (await diff.locator('.imgstage__zoom').innerText()) !== before,
        3000,
      ),
      'plain wheel must zoom a standalone diff',
    );
    log(
      'Changes: single-sided small images open at natural size and wheel zooms the standalone comparison',
    );
  },
  { openFolder: false },
);
