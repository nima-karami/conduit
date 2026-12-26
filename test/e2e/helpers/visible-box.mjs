import assert from 'node:assert/strict';
import { pollUntil } from '../harness.mjs';

const WAIT_MS = 15_000;

/** A terminal opens at its machine's size and takes this window's a moment later, so it may need a while to fit. */
export async function visibleBox(page, locator, name) {
  await locator.waitFor({ state: 'visible', timeout: WAIT_MS });
  let box = null;
  const fits = await pollUntil(async () => {
    const [seen, viewport] = await Promise.all([
      locator.boundingBox(),
      page.evaluate(() => ({ width: innerWidth, height: innerHeight })),
    ]);
    box = seen;
    return (
      box !== null &&
      box.width > 0 &&
      box.height > 0 &&
      box.x >= 0 &&
      box.y >= 0 &&
      box.x + box.width <= viewport.width + 1 &&
      box.y + box.height <= viewport.height + 1
    );
  }, WAIT_MS);
  assert(fits, `off-screen ${name}: ${JSON.stringify(box)}`);
  return box;
}
