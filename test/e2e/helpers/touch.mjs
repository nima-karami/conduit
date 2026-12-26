import { assert, pollUntil } from '../harness.mjs';

/**
 * A finger's tap. It waits until the target rests: while the page changes its layout a row still
 * moves, and the one found first can be hidden for good, so the target is looked up every time.
 */
export async function tap(page, locator, timeout = 15000) {
  let last = null;
  const box = await pollUntil(async () => {
    const seen = await locator.boundingBox({ timeout: 500 }).catch(() => null);
    const rests = seen !== null && JSON.stringify(seen) === JSON.stringify(last);
    last = seen;
    return rests && seen;
  }, timeout);
  assert(box, `Nothing at rest to tap: ${locator}`);
  const devtools = await page.context().newCDPSession(page);
  try {
    await devtools.send('Input.dispatchTouchEvent', {
      type: 'touchStart',
      touchPoints: [{ x: box.x + box.width / 2, y: box.y + box.height / 2 }],
    });
    await devtools.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  } finally {
    await devtools.detach();
  }
}

/** A finger held on the target until `shows` is on screen, then lifted. */
export async function longPress(page, locator, shows) {
  const box = await locator.boundingBox();
  assert(box, `Nothing to press: ${locator}`);
  const devtools = await page.context().newCDPSession(page);
  try {
    await devtools.send('Input.dispatchTouchEvent', {
      type: 'touchStart',
      touchPoints: [{ x: box.x + box.width / 2, y: box.y + box.height / 2 }],
    });
    await shows.waitFor({ state: 'visible', timeout: 8_000 });
    await devtools.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  } finally {
    await devtools.detach();
  }
}
