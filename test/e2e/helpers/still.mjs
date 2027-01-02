/**
 * For scenarios with several windows. Without a GPU each spinner takes a core: a few of them starve
 * the test's own process, and the Cloud inside it, for seconds. Motion is not what they check.
 */
export const still = (page) => page.emulateMedia({ reducedMotion: 'reduce' });

/**
 * Changes the system motion preference and returns once an app following the system settles
 * (packages/client/motion/allowed.ts). The page hears of it with its next frame, after this call to
 * the browser has ended, so a test that reads at once would read the setting from before.
 */
export async function systemMotion(page, reducedMotion) {
  await page.emulateMedia({ reducedMotion });
  const level = reducedMotion === 'reduce' ? 'off' : 'full';
  await page.locator(`html[data-motion="${level}"]`).waitFor({ state: 'attached' });
}
