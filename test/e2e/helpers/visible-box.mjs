import assert from 'node:assert/strict';

const WAIT_MS = 15_000;

export async function visibleBox(page, locator, name) {
  await locator.waitFor({ state: 'visible', timeout: WAIT_MS });
  const [box, viewport] = await Promise.all([
    locator.boundingBox(),
    page.evaluate(() => ({ width: innerWidth, height: innerHeight })),
  ]);
  assert(
    box &&
      box.width > 0 &&
      box.height > 0 &&
      box.x >= 0 &&
      box.y >= 0 &&
      box.x + box.width <= viewport.width + 1 &&
      box.y + box.height <= viewport.height + 1,
    `off-screen ${name}: ${JSON.stringify(box)}`,
  );
  return box;
}
