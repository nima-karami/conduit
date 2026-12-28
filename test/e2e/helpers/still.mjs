/**
 * For scenarios with several windows. Without a GPU each spinner takes a core: a few of them starve
 * the test's own process, and the Cloud inside it, for seconds. Motion is not what they check.
 */
export const still = (page) => page.emulateMedia({ reducedMotion: 'reduce' });

/**
 * Asks for less motion or for all of it as the system does, and returns once the app follows
 * (packages/client/motion/allowed.ts). The page hears of it with its next frame, after this call to
 * the browser has ended, so a test that reads at once would read the setting from before.
 */
export async function systemMotion(page, reducedMotion) {
  await page.emulateMedia({ reducedMotion });
  const level = reducedMotion === 'reduce' ? 'reduced' : 'full';
  await page.locator(`html[data-motion="${level}"]`).waitFor({ state: 'attached' });
}
