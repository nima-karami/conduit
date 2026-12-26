/**
 * For scenarios with several windows. Without a GPU each spinner takes a core: a few of them starve
 * the test's own process, and the Cloud inside it, for seconds. Motion is not what they check.
 */
export const still = (page) => page.emulateMedia({ reducedMotion: 'reduce' });
