const LINUX_STANDARD_SCENES = new Set([
  'background-mist',
  'background-dunes',
  'background-star-trails',
  'background-paper',
  'dropdowns',
  'sidebar-session-tree',
  'terminal-unsent',
  'search-signs',
  'search-text',
  'search-terminals',
  'image-diff',
  'md-edit-page',
  'md-edit-page-mid',
  'md-edit-page-end',
  'settings-library',
  'settings-library-preview',
  'settings-library-warning',
  'settings-mcp-roles-library',
]);

export const MAC_APP_SCENES = [
  'mac-topbar-windowed',
  'mac-topbar-full-screen',
  'mac-settings-general-menu-bar',
  'mac-shortcuts',
  'update-about-unsupported',
  'update-about-refused',
  'update-about-error',
  'update-about-stable',
  'update-about-preview',
  'update-about-preview-not-ready',
  'update-about-back-to-stable',
  'update-card-ready',
  'update-card-refused',
  'update-card-install-failed',
];

/** What waits and how the app starts. They run on every platform, and only when named. */
export const LOADING_SCENES = [
  'loading-code',
  'loading-text',
  'loading-picture',
  'loading-page',
  'loading-review',
  'loading-history',
  'loading-changes',
  'loading-folders',
  'loading-settings',
  'loading-terminal',
  'loading-rows',
  'start-waiting',
  'start-panels',
  'start-done',
];

/**
 * The Mac app scenes to run. A Mac's default is all of them; elsewhere they run only when named,
 * and a named mac-* scene is refused, so no other platform's picture can pass for a Mac's.
 */
export function selectMacAppScenes(wanted, platform) {
  const scenes =
    platform === 'darwin' && !wanted.length
      ? MAC_APP_SCENES
      : wanted.filter((name) => MAC_APP_SCENES.includes(name));
  const refused = platform === 'darwin' ? [] : scenes.filter((name) => name.startsWith('mac-'));
  return { scenes, refused };
}

export function selectScenes(wanted, platform, standardScenes) {
  const scenes = wanted.length ? wanted : standardScenes;
  const explicitLinuxScenes =
    platform === 'linux' &&
    wanted.length > 0 &&
    wanted.every((name) => LINUX_STANDARD_SCENES.has(name));
  if (platform !== 'win32' && !explicitLinuxScenes) {
    throw new Error(
      'Select Linux scenes explicitly for headless captures, e.g. npm run shots -- md-edit-page',
    );
  }
  for (const scene of scenes) {
    if (!standardScenes.includes(scene)) throw new Error(`Unknown scene: ${scene}`);
  }
  if (!scenes.length) throw new Error('No scenes selected');
  return scenes;
}
